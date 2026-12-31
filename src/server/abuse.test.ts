// What the hub refuses to someone who tries to misuse it: each door it keeps
// shut, by what must not happen. A person here holds one permission at most.

import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { Action, ActionRun } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import type { AppEnv } from './auth.ts'
import { createLogger } from './log.ts'
import { NoticeForwarder } from './notices.ts'
import { VISITOR_DOORS, doorkeeper } from './doors.ts'
import { ABUSE_LIMITS } from './watch.ts'

const DATABASE_URL = (process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery') + '_abuse'

let hub: Hub
let ingest = ''
/** What reached the made-up backend, and the one beside it nobody named. */
let got: { path: string; headers: IncomingMessage['headers'] }[] = []
let stray: typeof got = []
let here = ''
let elsewhere = ''
const servers: Server[] = []

const as = (email: string, groups = 'User') => (path: string, init?: RequestInit) =>
  hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' })
const machine = (token: string) => (path: string, init?: RequestInit) =>
  hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...init?.headers } }, { surface: 'machine' })
const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown = {}) => ({ method: 'POST', body: JSON.stringify(v) })

const admin = as('admin@example.com', 'Admin')
const second = as('second@example.com', 'Admin')
const actionsManager = as('actions@example.com')
const sourcesManager = as('sources@example.com')
const plain = as('plain@example.com')

const listen = async (into: () => typeof got): Promise<string> => {
  const server = createServer((req, res) => {
    into().push({ path: req.url ?? '', headers: req.headers })
    res.end('ok')
  })
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const everyone = { everyone: true }
const hook = (backend: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ title: 'Ring', inputs: { label: { type: 'string' } }, backend: { type: 'webhook', url: `${here}/ring`, finish: 'answer', ...backend }, ...more })
const ended = async (id: string): Promise<ActionRun> => {
  for (let i = 0; i < 100; i++) {
    const run = await json<ActionRun>(await admin(`/v1/action-runs/${id}`))
    if (['succeeded', 'failed', 'cancelled', 'unknown'].includes(run.state)) return run
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error('the run never ended')
}
const ran = async (action: string, inputs: Record<string, unknown> = {}, who = admin): Promise<ActionRun> => {
  const res = await who(`/v1/actions/${action}/run`, post({ inputs }))
  expect(res.status, await res.clone().text()).toBe(201)
  return ended((await json<ActionRun>(res)).id)
}

beforeAll(async () => {
  const name = DATABASE_URL.split('/').pop()
  const pg = await import('pg').then(({ default: m }) => new m.Client({ connectionString: DATABASE_URL.replace(/\/[^/]+$/, '/postgres') }))
  await pg.connect()
  await pg.query(`DROP DATABASE IF EXISTS ${name}`)
  await pg.query(`CREATE DATABASE ${name}`)
  await pg.end()
  here = await listen(() => got)
  elsewhere = await listen(() => stray)
  // A server on the hub's own machine port, so a call the hub makes to itself is seen.
  ingest = await listen(() => stray)
  hub = await createHub(
    loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', INGEST_PORT: new URL(ingest).port, PUBLIC_URL: 'https://orrery.example.org', VANTAGE_URL: 'https://vantage.example.org', CLIENT_ADDRESS_HEADER: 'x-real-ip' }),
    'test',
    { reset: true },
  )
  const ok = async (res: Response) => expect(res.status, await res.clone().text()).toBeLessThan(300)
  await ok(await admin('/v1/blueprints/user', put({ id: 'user', title: 'Person', fields: {}, relations: {} })))
  await ok(await admin('/v1/access/person', put({ blueprint: 'user' })))
  await ok(await admin('/v1/blueprints/gizmo', put({ id: 'gizmo', title: 'Gizmo', fields: { probe: { type: 'healthcheck' }, size: { type: 'number' } }, relations: {} })))
  await ok(await admin('/v1/blueprints/vault', put({ id: 'vault', title: 'Vault', fields: { level: { type: 'string', adminEdit: true } }, relations: {} })))
  for (const [who, permission] of [['actions', 'actions.manage'], ['sources', 'sources.manage']] as const) {
    await ok(await as(`${who}@example.com`)('/v1/whoami'))
    await ok(await admin(`/v1/roles/${who}`, put({ title: who, permissions: [permission, ...(who === 'sources' ? ['tokens.manage'] : [])] })))
    await ok(await admin(`/v1/users/${who}%40example.com/roles`, put({ roles: [who] })))
  }
  await ok(await plain('/v1/whoami'))
  await ok(await second('/v1/whoami'))
  for (const who of ['admin', 'second', 'plain', 'actions']) await ok(await admin('/v1/entities', post({ blueprint: 'user', key: `${who}@example.com`, title: who })))
  await ok(await admin('/v1/secrets/ring_key', put({ value: 's3cret', origins: [here] })))
  await ok(await admin('/v1/sources/pusher', put({ title: 'Pusher', class: 'pusher', blueprints: ['gizmo'] })))
  await ok(await admin('/v1/sources/other', put({ title: 'Other', class: 'pusher', blueprints: ['gizmo'] })))
  await ok(await admin('/v1/sources/lan', put({ title: 'Lan', class: 'runner', blueprints: [] })))
})
afterAll(async () => {
  await hub?.close()
  for (const s of servers) s.close()
})
beforeEach(() => {
  got = []
  stray = []
})

describe('a stored secret', () => {
  it('goes to the place an admin named for it', async () => {
    expect((await admin('/v1/actions/ring', put(hook({ secretRef: 'ring_key' })))).status).toBe(200)
    expect((await ran('ring')).state).toBe('succeeded')
    expect(got[0]?.headers.authorization).toBe('Bearer s3cret')
  })
  it('is refused to an action that would send it anywhere else', async () => {
    const res = await actionsManager('/v1/actions/ring_away', put(hook({ url: `${elsewhere}/ring`, secretRef: 'ring_key' })))
    expect(res.status).toBe(403)
    expect(await res.text()).toContain('ring_key')
  })
  it('never leaves for another place, even where the action was saved before', async () => {
    await admin('/v1/secrets/moved', put({ value: 's3cret', origins: [elsewhere] }))
    expect((await admin('/v1/actions/ring_moved', put(hook({ url: `${elsewhere}/ring`, secretRef: 'moved' })))).status).toBe(200)
    await admin('/v1/secrets/moved', put({ origins: [here] }))
    expect((await ran('ring_moved')).state).toBe('failed')
    expect(stray).toEqual([])
  })
  it('is not handed to a health check that points elsewhere', async () => {
    const probe = { url: `${elsewhere}/up`, auth: { type: 'bearer', secretRef: 'ring_key' }, runners: ['hub'] }
    await admin('/v1/entities', post({ blueprint: 'gizmo', key: 'probed', title: 'Probed', fields: { probe } }))
    await hub.checks.runHub()
    expect(stray.some((r) => r.headers.authorization)).toBe(false)
    const lan = (await hub.checks.all(true)).find((c) => c.entity.key === 'probed')
    expect(lan?.secret).toBeUndefined()
  })
  it('names where it may go, never what it is', async () => {
    const { secrets } = await json<{ secrets: { name: string; origins: string[] }[] }>(await admin('/v1/secrets'))
    expect(secrets.find((s) => s.name === 'ring_key')).toMatchObject({ origins: [here] })
    expect(JSON.stringify(secrets)).not.toContain('s3cret')
    expect((await admin('/v1/secrets/new_one', put({ value: 'x' }))).status).toBe(200)
    expect((await json<{ secrets: { name: string; origins: string[] }[] }>(await admin('/v1/secrets'))).secrets.find((s) => s.name === 'new_one')?.origins).toEqual([])
  })
})

describe('a secret stored before the hub kept where it may go', () => {
  it('is named the places it is sent to today, once, and one nothing uses goes nowhere', async () => {
    await admin('/v1/secrets/older', put({ value: 'x', origins: [here] }))
    await admin('/v1/secrets/idle', put({ value: 'x', origins: [here] }))
    await hub.db.query(`UPDATE secrets SET origins = NULL WHERE name IN ('older', 'idle')`)
    await hub.checks.nameOrigins([{ secret: 'older', url: `${elsewhere}/ring?x=1` }])
    await hub.checks.nameOrigins([{ secret: 'older', url: `${here}/ring` }])
    expect(await hub.checks.secretOrigins('older')).toEqual([elsewhere])
    expect(await hub.checks.secretOrigins('idle')).toEqual([])
  })
})

describe('a source that decides what others may do', () => {
  it('is registered and changed by an admin alone', async () => {
    const git = { title: 'Files', class: 'git', blueprints: ['gizmo'], git: { url: 'https://git.example.org/files.git' } }
    expect((await sourcesManager('/v1/sources/files', put(git))).status).toBe(403)
    expect((await sourcesManager('/v1/sources/hands', put({ title: 'Hands', class: 'runner', blueprints: [] }))).status).toBe(403)
    expect((await sourcesManager('/v1/sources/lan', put({ title: 'Lan', class: 'pusher', blueprints: [] }))).status).toBe(403)
    expect((await sourcesManager('/v1/sources/lan', put({ title: 'Lan, renamed', class: 'runner', blueprints: [] }))).status).toBe(200)
    expect((await sourcesManager('/v1/sources/keys', put({ title: 'Keys', class: 'pusher', blueprints: ['vault'] }))).status).toBe(403)
    expect((await sourcesManager('/v1/sources/all', put({ title: 'All', class: 'pusher', blueprints: ['*'] }))).status).toBe(403)
    expect((await sourcesManager('/v1/sources/lan', { method: 'DELETE' })).status).toBe(403)
    expect(hub.sources.get('files')).toBeUndefined()
  })
  it('gives its key to nobody but an admin', async () => {
    expect((await sourcesManager('/v1/tokens', post({ kind: 'source', name: 'lan-key', source: 'lan' }))).status).toBe(403)
    expect((await sourcesManager('/v1/tokens', post({ kind: 'source', name: 'pusher-key', source: 'pusher' }))).status).toBe(201)
  })
  it('leaves an ordinary pusher to whoever manages sources', async () => {
    expect((await sourcesManager('/v1/sources/plain', put({ title: 'Plain', class: 'pusher', blueprints: ['gizmo'] }))).status).toBe(200)
  })
  it('reads only a repository, over a protocol that reads one', async () => {
    for (const git of [{ url: 'ext::sh -c id' }, { url: '--upload-pack=id' }, { url: 'https://git.example.org/a.git', branch: '--upload-pack=id' }]) {
      const res = await admin('/v1/sources/odd', put({ title: 'Odd', class: 'git', git }))
      expect(res.status, JSON.stringify(git)).toBe(400)
    }
  })
})

describe('an approval', () => {
  const held = (path: string) => hook({ url: `${here}${path}` }, { approval: true, selfApproval: false, access: everyone })
  it('is for what was asked, and a changed action asks again', async () => {
    expect((await admin('/v1/actions/held', put(held('/first')))).status).toBe(200)
    const run = await json<ActionRun>(await plain('/v1/actions/held/run', post({ inputs: {} })))
    expect(run.state).toBe('awaiting')
    expect((await admin('/v1/actions/held', put(held('/second')))).status).toBe(200)
    const res = await admin(`/v1/action-runs/${run.id}/approve`, post())
    expect(res.status).toBe(409)
    expect((await ended(run.id)).state).toBe('cancelled')
    expect(got).toEqual([])
  })
  it('stands where nothing it was given for moved', async () => {
    const run = await json<ActionRun>(await plain('/v1/actions/held/run', post({ inputs: {} })))
    expect((await admin('/v1/actions/held', put({ ...held('/second'), title: 'Ring, renamed' }))).status).toBe(200)
    expect((await admin(`/v1/action-runs/${run.id}/approve`, post())).status).toBe(200)
    expect((await ended(run.id)).state).toBe('succeeded')
  })
  it('is taken off an action by an admin alone', async () => {
    const res = await actionsManager('/v1/actions/held', put({ ...held('/second'), access: undefined, approval: undefined }))
    expect(res.status).toBe(403)
    expect((await actionsManager('/v1/actions/held', put({ ...held('/second'), access: undefined, selfApproval: true }))).status).toBe(403)
    expect((await json<Action>(await admin('/v1/actions/held'))).approval).toBe(true)
  })
})

describe('where an action calls', () => {
  it('is never chosen by what someone typed', async () => {
    await admin('/v1/actions/named', put(hook({ url: `${here}/things/{{ inputs.label }}/ring` })))
    expect((await ran('named', { label: 'a b/../../admin?x=1#y' })).state).toBe('succeeded')
    expect(got[0]?.path).toBe('/things/a%20b%2F..%2F..%2Fadmin%3Fx%3D1%23y/ring')
    expect((await ran('named', { label: '..' })).state).toBe('failed')
    expect((await ran('named', {})).state).toBe('failed')
    expect(got).toHaveLength(1)
  })
  it('is never the hub itself, or the cloud under it', async () => {
    for (const [id, url] of [['selfish', `${ingest}/v1/x`], ['cloudy', 'http://169.254.169.254/latest/meta-data']] as const) {
      await admin(`/v1/actions/${id}`, put(hook({ url })))
      const run = await ran(id)
      expect(run.state, id).toBe('failed')
      expect(run.log.map((l) => l.message).join('\n'), id).toContain('may not call')
    }
    expect(stray).toEqual([])
  })
  it('is never told who is asking by a header the login proxy owns', async () => {
    const res = await admin('/v1/actions/posing', put(hook({ headers: { 'X-Forwarded-Email': 'admin@example.com' } })))
    expect(res.status).toBe(400)
  })
  it('runs no typed words as a shell script', async () => {
    const res = await admin('/v1/actions/shelled', put({ title: 'Shelled', inputs: { label: { type: 'string' } }, backend: { type: 'runner', runner: 'lan', command: ['/bin/sh', '-c', 'echo {{ inputs.label }}'] } }))
    expect(res.status).toBe(400)
  })
  it('is not told to someone who only runs it', async () => {
    await admin('/v1/actions/quiet', put(hook({ url: `${here}/hidden-key-in-the-path`, headers: { 'x-team': 'desk' }, secretRef: 'ring_key' }, { access: everyone })))
    for (const path of ['/v1/actions', '/v1/actions/quiet']) {
      const text = await (await plain(path)).text()
      expect(text, path).toContain('quiet')
      expect(text, path).not.toContain('hidden-key-in-the-path')
      expect(text, path).not.toContain('ring_key')
    }
    expect(await (await admin('/v1/actions/quiet')).text()).toContain('hidden-key-in-the-path')
  })
  it('is told whole where a stored key proves the call, so a caller can check the action against its own copy', async () => {
    const backend = { type: 'webhook', url: `${here}/pipeline`, secretRef: 'ring_key', body: { ref: 'main', run: '{{ run.id }}' } }
    await admin('/v1/actions/checked', put({ title: 'Checked', inputs: {}, backend, access: everyone }))
    expect((await (await plain('/v1/actions/checked')).json()).backend).toEqual(backend)
    for (const typed of [{ secretRef: undefined }, { url: `${here}/pipeline?sig=typed` }, { query: { sig: 'typed' } }, { headers: { 'x-key': 'typed' } }]) {
      expect((await admin('/v1/actions/checked', put({ title: 'Checked', inputs: {}, backend: { ...backend, ...typed }, access: everyone }))).status).toBe(200)
      expect((await (await plain('/v1/actions/checked')).json()).backend, JSON.stringify(typed)).toEqual({ type: 'webhook', url: '' })
    }
  })
})

describe('what one caller learns of another', () => {
  it('keeps a runner to its own checks', async () => {
    const token = (await hub.sources.issueToken('source', 'lan', { source: 'lan' })).token
    await admin('/v1/entities', post({ blueprint: 'gizmo', key: 'hubs-own', title: 'Hubs own', fields: { probe: { url: `${here}/up`, runners: ['hub'] } } }))
    await machine(token)('/v1/ingest/runner/results', post({ results: [{ blueprint: 'gizmo', key: 'hubs-own', field: 'probe', ok: false, error: 'made up' }] }))
    const rows = await hub.db.query(`SELECT 1 FROM check_results WHERE key = 'hubs-own' AND runner = 'lan'`)
    expect(rows.rowCount).toBe(0)
  })
  it('keeps a source to its own runs', async () => {
    const mine = (await hub.sources.issueToken('source', 'pusher', { source: 'pusher' })).token
    const theirs = (await hub.sources.issueToken('source', 'other', { source: 'other' })).token
    const run = await json<{ id: string }>(await machine(mine)('/v1/ingest/runs', post({ mode: 'incremental', scope: 'all' })))
    expect((await machine(mine)(`/v1/ingest/runs/${run.id}`)).status).toBe(200)
    expect((await machine(theirs)(`/v1/ingest/runs/${run.id}`)).status).toBe(404)
  })
  it('tells what a source is, and not how it reads, to someone who runs none', async () => {
    await admin('/v1/blueprints/shut', put({ id: 'shut', title: 'Shut', fields: {}, relations: {}, access: { grants: [{ values: ['second@example.com'] }] } }))
    await admin('/v1/sources/mixed', put({ title: 'Mixed', class: 'pusher', blueprints: ['gizmo', 'shut'] }))
    const token = (await hub.sources.issueToken('source', 'mixed', { source: 'mixed' })).token
    const run = await json<{ id: string }>(await machine(token)('/v1/ingest/runs', post({ mode: 'incremental', scope: 'all' })))
    await machine(token)(`/v1/ingest/runs/${run.id}/entities`, put({ entities: [{ blueprint: 'shut', key: 'hush-hush', title: 'Hush', fields: { nope: 1 } }] }))
    for (const path of ['/v1/sources', '/v1/sources/mixed', '/v1/runs']) {
      const text = await (await plain(path)).text()
      expect(text, path).toContain('mixed')
      expect(text, path).not.toContain('hush-hush')
      expect(text, path).not.toContain('"shut"')
    }
    expect(await (await admin('/v1/sources/mixed')).text()).toContain('hush-hush')
    expect(await (await sourcesManager('/v1/sources/mixed')).text()).toContain('"shut"')
  })
  it('gives no inner words of a failure to someone who is no admin', async () => {
    const broken = vi.spyOn(hub.actions, 'listFor').mockRejectedValue(new Error('relation "inner_table" does not exist'))
    try {
      const told = await plain('/v1/actions')
      expect(told.status).toBe(500)
      expect(await told.text()).not.toContain('inner_table')
      expect(await (await admin('/v1/actions')).text()).toContain('inner_table')
    } finally {
      broken.mockRestore()
    }
  })
})

describe('the doors', () => {
  it('are all shut to a visitor but the ones on the list', async () => {
    const open: string[] = []
    for (const surface of ['session', 'machine'] as const) {
      for (const route of hub.app.routes.filter((r) => r.method !== 'ALL')) {
        const path = route.path.replace(/:[^/]+/g, 'x').replace('*', 'x')
        const res = await hub.app.request(path, { method: route.method }, { surface })
        if (res.status !== 401) open.push(`${route.method} ${route.path}`)
      }
    }
    const listed = VISITOR_DOORS.map((d) => `${d.method} ${d.path}`)
    expect([...new Set(open)].filter((o) => !listed.includes(o))).toEqual([])
    expect(VISITOR_DOORS.every((d) => d.why.length > 10)).toBe(true)
  })
  it('refuse a route nobody put on the list', async () => {
    const app = new Hono<AppEnv>()
    app.use('*', doorkeeper(async (c) => c.json({ error: 'Not signed in' }, 401), () => true))
    app.get('/healthz', (c) => c.text('open'))
    app.get('/new', (c) => c.text('open'))
    app.all('/newer', (c) => c.text('open'))
    app.get('/files/*', (c) => c.text('open'))
    app.get('*', (c) => c.text('the page'))
    const status = async (path: string) => (await app.request(path, {}, { surface: 'session' })).status
    expect(await Promise.all(['/healthz', '/a/page', '/new', '/newer', '/files/x'].map(status))).toEqual([200, 200, 401, 401, 401])
  })
  it('take no change another site sends in a signed-in browser', async () => {
    const pin = (headers: Record<string, string>) => plain('/v1/mine/preferences/timeZone', { ...put({ value: 'UTC' }), headers })
    expect((await pin({ 'sec-fetch-site': 'same-site' })).status).toBe(403)
    expect((await pin({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await pin({ origin: 'https://else.example.org' })).status).toBe(403)
    expect((await pin({ 'sec-fetch-site': 'same-origin' })).status).toBeLessThan(400)
    expect((await pin({ origin: 'https://orrery.example.org' })).status).toBeLessThan(400)
    expect((await pin({})).status).toBeLessThan(400)
  })
  it('let only this estate frame the page', async () => {
    const h = (await plain('/v1/whoami')).headers
    expect(h.get('content-security-policy')).toContain("frame-ancestors 'self' https://vantage.example.org")
    expect(h.get('x-content-type-options')).toBe('nosniff')
    expect(h.get('referrer-policy')).toBeTruthy()
  })
  it('take no more than a sign-in needs from someone who has not signed in', async () => {
    const res = await hub.app.request('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'x'.repeat(200_000), redirect_uris: ['https://app.example.org/cb'] }) }, { surface: 'machine' })
    expect(res.status).toBe(413)
  })
})

describe('someone who keeps trying', () => {
  const suspected = async (kind: string) => (await hub.db.query<{ detail: { kind: string; address?: string } }>(`SELECT detail FROM changes WHERE kind = 'abuse.suspected' AND detail->>'kind' = $1`, [kind])).rows
  it('is told to the admins once, whoever they are', async () => {
    const from = { 'x-real-ip': '203.0.113.7' }
    for (let i = 0; i < ABUSE_LIMITS.keys.tries + 5; i++) expect((await machine(`orr_made_up_${i}`)('/v1/whoami', { headers: from })).status).toBe(401)
    await hub.watch.settled()
    const rows = await suspected('keys')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.detail.address).toBe('203.0.113.7')
  })
  it('is not someone with one old key that keeps calling', async () => {
    for (let i = 0; i < ABUSE_LIMITS.keys.tries * 3; i++) await machine('orr_one_old_key')('/v1/whoami', { headers: { 'x-real-ip': '203.0.113.8' } })
    await hub.watch.settled()
    expect(await suspected('keys')).toHaveLength(1)
  })
  it('is noticed when they walk the shut doors', async () => {
    for (let i = 0; i < ABUSE_LIMITS.doors.tries + 2; i++) await plain(`/v1/users/person-${i}%40example.com/roles`, put({ roles: ['admin'] }))
    await hub.watch.settled()
    expect(await suspected('doors')).toHaveLength(1)
  })
  it('is noticed when they use a key that was taken away', async () => {
    const issued = await hub.sources.issueToken('source', 'gone', { source: 'pusher' })
    await hub.sources.revokeToken(issued.id)
    expect((await machine(issued.token)('/v1/ingest/runs', post({ mode: 'incremental', scope: 'all' }))).status).toBe(401)
    await hub.watch.settled()
    expect(await suspected('revoked')).toHaveLength(1)
  })
})

describe('what the admins are told of it', () => {
  it('names who and from where, once in six hours, and goes to admins alone', async () => {
    const row = { id: '1', kind: 'abuse.suspected', at: new Date('2030-01-01T00:00:00Z'), actor: null, detail: { kind: 'keys', address: '203.0.113.7' } }
    const notices = new NoticeForwarder({ ...hub, sets: hub.changeSets, log: createLogger('test') }, { url: 'https://desk.example.org', token: 't', publicUrl: 'https://orrery.example.org', remindHours: 0 })
    const event = await notices.eventOf(row)
    expect(event).toMatchObject({ kind: 'abuse.suspected', weight: 'notify', facts: [{ name: 'From', value: '203.0.113.7' }] })
    expect(event!.to!.map((t) => ('person' in t ? t.person : '')).sort()).toEqual(['admin@example.com', 'second@example.com'])
    expect((await notices.eventOf({ ...row, id: '2', at: new Date('2030-01-01T05:00:00Z') }))!.key).toBe(event!.key)
  })
})

describe('a catalog file', () => {
  it('is read from the repository alone', async () => {
    const { readCatalog } = await import('./catalog.ts')
    const outside = mkdtempSync(join(tmpdir(), 'orrery-outside-'))
    writeFileSync(join(outside, 'secret.yaml'), 'blueprints: []\n')
    const inside = mkdtempSync(join(tmpdir(), 'orrery-inside-'))
    const { symlinkSync } = await import('node:fs')
    symlinkSync(join(outside, 'secret.yaml'), join(inside, 'link.yaml'))
    const read = await readCatalog(inside, '**/*.yaml')
    expect(read.files).toEqual([])
    expect((await readCatalog(inside, `../${outside.split('/').pop()}/*.yaml`)).files).toEqual([])
  })
})
