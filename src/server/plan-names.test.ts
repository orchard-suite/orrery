import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ChangeSetResponse } from '../shared/api.ts'
import type { ActionRun } from '../shared/model.ts'
import type { Planned } from '../shared/planned.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { createLogger } from './log.ts'
import { NoticeForwarder, type NoticeEvent } from './notices.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

const BY_KEY = '11111111-1111-1111-1111-111111111111'
const BY_FIELD = 'aaaaaaaa-2222-2222-2222-222222222222'
const TWICE = '33333333-3333-3333-3333-333333333333'
const APART = '44444444-4444-4444-4444-444444444444'
const UNMARKED = '55555555-5555-5555-5555-555555555555'

let hub: Hub
const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const as = (email: string, groups = 'User') => (path: string, init?: RequestInit) =>
  Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const admin = as('admin@example.com', 'Admin')
const ada = as('ada@example.org')

const lets = (id: string) => ({ act: 'add', name: `grant.${id}`, access: { who: { title: id, id, about: 'principal', unnamed: 'Name not found' }, can: 'read', on: { title: 'reports', about: 'container' } } })
const plan = (...ids: string[]) => ({ items: ids.map(lets) }) as Planned
const ask = async (who: typeof admin, planned: Planned) => json<ActionRun>(await who('/v1/actions/apply/run', { method: 'POST', ...body({ inputs: { planned } }) }))
const read = async (who: typeof admin, id: string) => json<ActionRun>(await who(`/v1/action-runs/${id}`))

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.com' }), '9.9.9', { reset: true })
  const blueprint = async (id: string, spec: Record<string, unknown>) => expect((await admin(`/v1/blueprints/${id}`, { method: 'PUT', ...body({ relations: {}, fields: {}, ...spec }) })).status).toBeLessThan(300)
  await blueprint('identity', { title: 'Managed identity', icon: 'azure_managed_identities' })
  await blueprint('app', { title: 'App registration', fields: { directory_id: { type: 'string', identifies: true }, seen_id: { type: 'string' } } })
  await blueprint('install', { title: 'App install', fields: { object_id: { type: 'string', identifies: true } } })
  expect((await admin('/v1/sources/directory', { method: 'PUT', ...body({ title: 'Directory', class: 'pusher', blueprints: ['identity', 'app', 'install'] }) })).status).toBe(200)
  const { token } = await hub.sources.issueToken('source', 'directory', { source: 'directory' })
  const put = async (at: string, title: string, fields: Record<string, unknown> = {}) =>
    expect((await hub.app.request(`/v1/ingest/entities/${at}`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...body({ title, fields }) }, { surface: 'machine' })).status).toBe(201)
  await put(`identity/${BY_KEY}`, 'job-starter')
  await put('app/reader', 'reader-app', { directory_id: BY_FIELD.toUpperCase(), seen_id: UNMARKED })
  await put('app/shop', 'shop', { directory_id: TWICE })
  await put('install/shop', 'shop', { object_id: TWICE })
  await put('app/web', 'web', { directory_id: APART })
  await put('install/portal', 'portal', { object_id: APART })
  expect((await admin('/v1/actions/apply', { method: 'PUT', ...body({ title: 'Apply', backend: { type: 'caller' }, approval: true, access: { grants: [{ values: ['admin@example.com', 'ada@example.org'] }] }, inputs: { planned: { type: 'planned', title: 'Planned' } } }) })).status).toBe(200)
})

afterAll(async () => {
  await hub.close()
})

describe('what a plan gives only an id for', () => {
  it('is named by its key, else by a marked field, and by neither when two things of one id differ', async () => {
    const planned = plan(BY_KEY, BY_FIELD, TWICE, APART, UNMARKED)
    const r = await read(admin, (await ask(admin, planned)).id)
    expect(r.plannedNames).toEqual({
      [BY_KEY]: { title: 'job-starter', icon: 'azure_managed_identities', about: 'managed identity', entity: `identity:${BY_KEY}` },
      [BY_FIELD]: expect.objectContaining({ title: 'reader-app', about: 'app registration', entity: 'app:reader' }),
      [TWICE]: expect.objectContaining({ title: 'shop' }),
    })
    // What the backend sent is kept as it came.
    expect(r.inputs.planned).toEqual(planned)
  })

  it('is named in a list, a change set, and a notice', async () => {
    const r = await ask(admin, plan(BY_KEY))
    const said = 'job-starter gets 1 permission on reports.'
    const { runs } = await json<{ runs: ActionRun[] }>(await admin('/v1/action-runs?action=apply'))
    expect(runs.find((x) => x.id === r.id)!.inputs.planned).toBe(said)
    const set = await json<{ id: string }>(await admin('/v1/change-sets', { method: 'POST', ...body({ title: 'Two', items: [{ action: 'apply', inputs: { planned: plan(BY_KEY) } }, { action: 'apply', inputs: { planned: plan(BY_FIELD) } }] }) }))
    expect((await json<ChangeSetResponse>(await admin(`/v1/change-sets/${set.id}`))).items.map((i) => i.inputs.planned)).toEqual([said, 'reader-app gets 1 permission on reports.'])
    const sent: NoticeEvent[] = []
    await new NoticeForwarder({ db: hub.db, actions: hub.actions, batches: hub.batches, sets: hub.changeSets, schedules: hub.schedules, people: () => hub.people(), reader: hub.reader, blueprints: hub.blueprints, log: createLogger('notices-test') }, { url: 'http://dispatch.test', token: 'tok', publicUrl: 'https://hub.example.com', remindHours: 0 }, async (url, init) => {
      if (String(url).endsWith('/v1/events')) sent.push(JSON.parse(String(init?.body)) as NoticeEvent)
      return new Response('{}', { status: 202 })
    }).pass()
    const told = sent.find((e) => e.kind === 'action.awaiting_approval' && e.links[0]?.url.endsWith(r.id))!
    expect(told.brief?.headline).toBe(said)
    expect(told.facts).toContainEqual({ name: 'Planned', value: said })
    expect(JSON.stringify(told)).not.toContain('Name not found')
  })

  it('stays an id for a reader who may not see the thing, or the field that holds the id', async () => {
    const access = { grants: [{ values: ['admin@example.com'] }] }
    // Their first request lets the hub know them; a role lets them in.
    await ada('/v1/whoami')
    await hub.access.saveRole('reader', { title: 'Reader', permissions: ['catalog.read'] }, { admin: true, permissions: [] })
    await hub.access.setRoles('ada@example.org', ['reader'], { admin: true, permissions: [] })
    const asked = await ask(ada, plan(BY_KEY, BY_FIELD))
    expect(asked.state, JSON.stringify(asked)).toBe('awaiting')
    const { id } = asked
    expect(Object.keys((await read(ada, id)).plannedNames ?? {})).toEqual([BY_KEY, BY_FIELD])
    expect((await admin('/v1/blueprints/identity', { method: 'PATCH', ...body({ access }) })).status).toBe(200)
    expect((await admin('/v1/blueprints/app', { method: 'PATCH', ...body({ fields: { directory_id: { access } } }) })).status).toBe(200)
    const seen = await read(ada, id)
    expect(seen.id).toBe(id)
    expect(seen.plannedNames).toBeUndefined()
    expect(JSON.stringify(seen)).not.toMatch(/job-starter|reader-app/)
    expect(Object.keys((await read(admin, id)).plannedNames ?? {})).toEqual([BY_KEY, BY_FIELD])
    // What is told of a run says only what whoever asked may see.
    expect(JSON.stringify(await hub.actions.toldInputs((await hub.actions.getRun(id))!))).not.toMatch(/job-starter|reader-app/)
  })

  it('is looked up only in a string', async () => {
    const r = await admin('/v1/blueprints/install', { method: 'PATCH', ...body({ fields: { count: { type: 'number', identifies: true } } }) })
    expect(r.status).toBe(400)
    expect((await json<{ error: string }>(r)).error).toContain('only a string holds an id')
  })
})
