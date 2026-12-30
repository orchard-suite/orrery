import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ChangeSetResponse, ChangeSetSummary } from '../shared/api.ts'
import type { ActionRun } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
const as = (email: string, groups = 'User') => (path: string, init?: RequestInit): Promise<Response> => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const admin = as('admin@example.org', 'Admin')
const ada = as('ada@example.org')
const lead = as('lead@example.org')
const json = async <T>(r: Response | Promise<Response>): Promise<T> => (await (await r).json()) as T
const put = (v: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(v) })
const SETTING = { blueprint: 'work_item', key: 'default/{name}', state: 'state', url: 'url', partOf: ['epic', 'parent'], decidedIn: ['decisions'] }
const page = (key: string) => `https://work.example.org/${key}`
const ask = (who: typeof ada, about: Record<string, unknown> = {}, action = 'change_it') => json<ActionRun>(who(`/v1/actions/${action}/run`, post({ inputs: {}, ...about })))
const read = (who: typeof ada, id: string) => json<ActionRun>(who(`/v1/action-runs/${id}`))

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.org' }), 'test', { reset: true })
  const save = async (id: string, spec: Record<string, unknown>) => { const r = await admin(`/v1/blueprints/${id}`, put({ id, ...spec })); expect([r.status, r.status < 300 ? '' : await r.text()]).toEqual([r.status, '']) }
  await save('person', { title: 'Person', fields: {}, relations: {} })
  await save('decision', { title: 'Decision', fields: { url: { type: 'url' } }, relations: {} })
  await save('work_item', { title: 'Work item', fields: { state: { type: 'string' }, url: { type: 'url' } }, relations: { epic: { target: 'work_item' }, parent: { target: 'work_item' }, decisions: { target: 'decision', many: true } } })
  await save('approval', { title: 'Approval', fields: { decision: { type: 'enum', values: ['pending', 'approved', 'declined', 'expired'] }, reason: { type: 'string' } }, relations: { approvers: { target: 'person', many: true } } })
  const add = async (blueprint: string, key: string, title: string, fields: Record<string, unknown>, relations: Record<string, unknown> = {}) => expect((await admin('/v1/entities', post({ blueprint, key, title, fields, relations }))).status).toBe(201)
  await add('decision', 'd1', 'SHOP-2001 Prices come from one cache', { url: page('SHOP-2001') })
  await add('work_item', 'default/SHOP-9', 'SHOP-9 Checkout is quick', { state: 'building', url: page('SHOP-9') })
  await add('work_item', 'default/SHOP-12', 'SHOP-12 Prices load at once', { state: 'not-started', url: page('SHOP-12') }, { parent: 'default/SHOP-9', decisions: ['d1'] })
  await admin('/v1/access/person', put({ blueprint: 'person' }))
  for (const email of ['ada@example.org', 'lead@example.org']) await admin('/v1/entities', post({ blueprint: 'person', key: email, title: email }))
  for (const who of [ada, lead]) await who('/v1/whoami')
  const local = { admin: true, permissions: [] as never[], kind: 'user' as const, name: 'local', roles: [] }
  await hub.access.saveRole('lead', { title: 'Lead', permissions: ['actions.approve'] }, local)
  expect((await admin('/v1/users/lead@example.org/roles', put({ roles: ['lead'] }))).status).toBe(200)
  await admin('/v1/access/approvals', put({ blueprint: 'approval' }))
  const backend = { type: 'caller' }
  expect((await admin('/v1/actions/change_it', put({ title: 'Change it', inputs: {}, approval: true, access: { everyone: true }, backend }))).status).toBe(200)
  expect((await admin('/v1/actions/line_it', put({ title: 'Line it', inputs: { on: { type: 'string', required: true } }, serial: ['on'], approval: true, access: { everyone: true }, backend }))).status).toBe(200)
})

describe('what a run is for (ORC-1032)', () => {
  it('keeps the words as they were sent, and shows no found work until an admin names the blueprint', async () => {
    const run = await ask(ada, { work: [' SHOP-12 ', 'SHOP-12', ''], why: 'The cache\nmust exist first.' })
    expect(run).toMatchObject({ state: 'awaiting', work: ['SHOP-12'], why: 'The cache must exist first.' })
    expect(await read(lead, run.id)).not.toHaveProperty('workFound')
  })

  it('is set by an admin alone, and only to what the blueprint holds', async () => {
    expect((await ada('/v1/access/work', put(SETTING))).status).toBe(403)
    expect((await admin('/v1/access/work', put({ ...SETTING, state: 'nope' }))).status).toBe(400)
    expect((await admin('/v1/access/work', put({ ...SETTING, partOf: ['nope'] }))).status).toBe(400)
    expect((await admin('/v1/access/work', put({ ...SETTING, key: 'default' }))).status).toBe(400)
    expect(await json(admin('/v1/access/work', put(SETTING)))).toEqual({ work: SETTING })
    expect(await json(admin('/v1/access/work'))).toEqual({ work: SETTING })
  })

  it('finds the work by its short name, key, id, or address, with what it is part of and what decided it', async () => {
    const found = {
      items: [{
        blueprint: 'work_item', key: 'default/SHOP-12', title: 'SHOP-12 Prices load at once', state: 'not-started', url: page('SHOP-12'),
        partOf: [{ blueprint: 'work_item', key: 'default/SHOP-9', title: 'SHOP-9 Checkout is quick', url: page('SHOP-9') }],
        decidedIn: [{ blueprint: 'decision', key: 'd1', title: 'SHOP-2001 Prices come from one cache', url: page('SHOP-2001') }],
      }],
      unknown: [],
    }
    for (const name of ['SHOP-12', 'default/SHOP-12', 'work_item:default/SHOP-12', page('SHOP-12'), `${page('SHOP-12')}/?tab=notes#top`]) {
      expect((await read(lead, (await ask(ada, { work: [name] })).id)).workFound).toEqual(found)
    }
    expect((await read(lead, (await ask(ada, { work: ['UTF-8', 'SHOP-12'] })).id)).workFound).toEqual({ ...found, unknown: ['UTF-8'] })
    expect((await read(lead, (await ask(ada)).id)).workFound).toEqual({ items: [], unknown: [] })
  })

  it('never refuses a run over them, and cuts what is longer than a card holds', async () => {
    const run = await ask(ada, { work: Array.from({ length: 60 }, (_, i) => `SHOP-${i}`), why: 'x'.repeat(4000) })
    expect(run.work).toHaveLength(20)
    expect(run.why).toHaveLength(500)
  })

  it('goes on to the next round of the same ask, and to a run of a line that stands', async () => {
    const first = await ask(ada, { work: ['SHOP-12'], why: 'First.' })
    expect(await ask(ada, { revises: first.id })).toMatchObject({ work: ['SHOP-12'], why: 'First.' })
    const line = (about: Record<string, unknown>) => ask(ada, { inputs: { on: 'a' }, ...about }, 'line_it')
    const stands = await line({})
    expect(stands).not.toHaveProperty('work')
    expect(await line({ work: ['SHOP-12'] })).toMatchObject({ id: stands.id, work: ['SHOP-12'] })
    expect(await line({ why: 'Later.' })).toMatchObject({ id: stands.id, work: ['SHOP-12'], why: 'Later.' })
  })

  it('is kept on each run of a change set, and read back on the set', async () => {
    const made = await json<ChangeSetSummary>(ada('/v1/change-sets', post({ title: 'Both', items: [{ action: 'change_it', inputs: {} }, { action: 'line_it', inputs: { on: 'b' } }], work: ['SHOP-12'], why: 'Together.' })))
    const set = await json<ChangeSetResponse>(lead(`/v1/change-sets/${made.id}`))
    expect(set).toMatchObject({ work: ['SHOP-12'], why: 'Together.', workFound: { items: [{ key: 'default/SHOP-12' }], unknown: [] } })
    for (const item of set.items) expect(await read(lead, item.run)).toMatchObject({ work: ['SHOP-12'], why: 'Together.' })
    await hub.approvals.pass()
    expect((await hub.reader.get({ blueprint: 'approval', key: `orrery/set/${made.id}` }))?.fields.reason).toMatch(/^Why: Together\.\nWork: SHOP-12 \(Prices load at once\)\n/)
  })

  it('opens the reason of the approval record, by title only while everyone who decides it sees the work', async () => {
    const reason = async (id: string) => { await hub.approvals.pass(); return (await hub.reader.get({ blueprint: 'approval', key: `orrery/run/${id}` }))?.fields.reason }
    const open = await ask(ada, { work: ['SHOP-12'], why: 'The cache must exist first.' })
    expect(await reason(open.id)).toBe('Why: The cache must exist first.\nWork: SHOP-12 (Prices load at once)')
    const bp = await json<{ blueprints: { id: string }[] }>(admin('/v1/blueprints'))
    const spec = bp.blueprints.find((b) => b.id === 'work_item')!
    expect((await admin('/v1/blueprints/work_item', put({ ...spec, access: { grants: [{ values: ['admin@example.org'] }] } }))).status).toBe(200)
    const kept = await ask(ada, { work: ['SHOP-12'] })
    expect(await reason(kept.id)).toBe('Work: SHOP-12')
    // The page tells its reader nothing of work kept from them, and shows it to who may see it.
    expect((await read(lead, kept.id)).workFound).toEqual({ items: [], unknown: ['SHOP-12'] })
    expect((await read(admin, kept.id)).workFound?.items).toHaveLength(1)
  })
})
