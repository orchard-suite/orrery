import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { EntityDetail } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

// A blueprint access is decided from keeps its entities to the source that
// made them, unless an admin names another writer in its order of sources.

// Its own database: it sets who a signed-in person is, which every other test would then read.
const DATABASE_URL = (process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery') + '_ranked_guard'

let hub: Hub
const tokens: Record<string, string> = {}
const SOURCES = ['roster', 'payroll', 'badges'] as const
const SHAPER = 'shaper@example.org'

const person = (email: string, groups: string) => (path: string, init?: RequestInit) =>
  Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const admin = person('ops@example.org', 'Admin')
const shaper = person(SHAPER, 'User')
const as = (source: string, path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[source]}`, ...init?.headers } }, { surface: 'machine' }))
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const json = async <T>(answer: Response | Promise<Response>): Promise<T> => {
  const res = await answer
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  return (await res.json()) as T
}
const write = (source: string, blueprint: string, key: string, v: unknown) => as(source, `/v1/ingest/entities/${blueprint}/${encodeURIComponent(key)}`, { method: 'PATCH', ...body(v) })
const reason = async (answer: Response | Promise<Response>) => {
  const res = await answer
  expect(res.status, await res.clone().text()).toBe(422)
  return (await res.json() as { errors: { reason: string }[] }).errors[0]!.reason
}
const get = (blueprint: string, key: string) => json<EntityDetail>(admin(`/v1/entities/${blueprint}/${encodeURIComponent(key)}?provenance=true`))
const snapshot = async (source: string, scope: string, entities: unknown[]) => {
  const run = await json<{ id: string }>(as(source, '/v1/ingest/runs', { method: 'POST', ...body({ mode: 'snapshot', scope }) }))
  const put = await json<{ rejected: { reason: string }[] }>(as(source, `/v1/ingest/runs/${run.id}/entities`, { method: 'PUT', ...body({ entities }) }))
  await json(as(source, `/v1/ingest/runs/${run.id}/commit`, { method: 'POST' }))
  return put
}
const state = async (blueprint: string, key: string) => (await hub.db.query<{ state: string }>('SELECT state FROM entities WHERE blueprint = $1 AND key = $2', [blueprint, key])).rows[0]?.state

beforeAll(async () => {
  const pg = await import('pg').then(({ default: m }) => new m.Client({ connectionString: DATABASE_URL.replace(/\/[^/]+$/, '/postgres') }))
  await pg.connect()
  await pg.query(`DROP DATABASE IF EXISTS ${DATABASE_URL.split('/').pop()}`)
  await pg.query(`CREATE DATABASE ${DATABASE_URL.split('/').pop()}`)
  await pg.end()
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  const save = async (id: string, spec: Record<string, unknown>) => expect((await admin(`/v1/blueprints/${id}`, { method: 'PUT', ...body({ id, ...spec }) })).status).toBe(200)
  // The person blueprint is what access is decided from, whole.
  await save('member', { title: 'Member', fields: { email: { type: 'string' }, desk: { type: 'string' } }, relations: {} })
  // A dealer is not, but who may approve a dealer's orders is.
  await save('dealer', { title: 'Dealer', fields: { region: { type: 'string' }, approvers: { type: 'array', adminEdit: true } }, relations: {} })
  expect((await admin('/v1/access/person', { method: 'PUT', ...body({ blueprint: 'member' }) })).status).toBe(200)
  for (const id of SOURCES) {
    await hub.sources.save(id, { title: id, class: 'pusher', blueprints: ['member', 'dealer'], deleteGrant: [], cadence: null })
    tokens[id] = (await hub.sources.issueToken('source', id, { source: id })).token
  }
  await shaper('/v1/whoami')
  expect((await admin(`/v1/users/${SHAPER}/roles`, { method: 'PUT', ...body({ roles: ['architect'] }) })).status).toBe(200)
  // The roster makes every member and dealer.
  expect((await write('roster', 'member', 'ana@example.org', { title: 'Ana', fields: { email: 'ana@example.org' } })).status).toBe(201)
  expect((await write('roster', 'dealer', 'north', { title: 'North Motors', fields: { region: 'north', approvers: ['ana@example.org'] } })).status).toBe(201)
})

afterAll(async () => {
  await hub.close()
})

describe('a blueprint access is decided from, with no order of sources', () => {
  it('refuses every write from a source that does not own the entity, and says how an admin lets one in', async () => {
    expect(await reason(write('payroll', 'member', 'ana@example.org', { fields: { desk: 'D-12' } }))).toBe(
      "access to the hub is decided from member, so only the source that owns this entity, a source an admin names in the blueprint's sources, or an admin changes it",
    )
    expect(await reason(write('payroll', 'dealer', 'north', { fields: { approvers: ['bo@example.org'] } }))).toMatch(/access is decided from "approvers".*a source an admin names in the order of sources for "approvers"/)
    // What decides nothing is still open to any source registered for it.
    expect((await write('payroll', 'dealer', 'north', { fields: { region: 'north-east' } })).status).toBe(200)
  })
})

describe('a blueprint access is decided from, with an order of sources', () => {
  it('only an admin sets that order: an offer never does, and a person who shapes the model may not', async () => {
    const offer = await as('badges', '/v1/ingest/blueprints', { method: 'PUT', ...body({ blueprints: [{ id: 'member', title: 'Member', sources: ['badges'], fields: { email: { type: 'string', sources: ['badges'] } } }] }) })
    expect(offer.status, await offer.clone().text()).toBeLessThan(300)
    expect(hub.blueprints.get('member')?.sources).toBeUndefined()
    expect(hub.blueprints.get('member')?.fields.email?.sources).toBeUndefined()
    expect(await reason(write('badges', 'member', 'ana@example.org', { fields: { desk: 'B-1' } }))).toMatch(/blueprint's sources/)
    // The architect may change the dealer, but not who writes who approves its orders.
    expect((await shaper('/v1/blueprints/dealer', { method: 'PATCH', ...body({ fields: { approvers: { sources: ['payroll'] } } }) })).status).toBe(403)
    expect((await shaper('/v1/blueprints/dealer', { method: 'PATCH', ...body({ sources: ['payroll'] }) })).status).toBe(403)
    expect(hub.blueprints.get('dealer')?.sources).toBeUndefined()
    // A change that leaves the order alone is still theirs.
    expect((await shaper('/v1/blueprints/dealer', { method: 'PATCH', ...body({ description: 'A dealer we sell through.' }) })).status).toBe(200)
  })

  it('lets a source the admin named write an entity another source made, ranked', async () => {
    expect((await admin('/v1/blueprints/member', { method: 'PATCH', ...body({ sources: ['roster', 'payroll'] }) })).status).toBe(200)
    expect((await write('payroll', 'member', 'ana@example.org', { title: 'Ana P.', fields: { email: 'ana.p@example.org', desk: 'D-12' } })).status).toBe(200)
    const ana = await get('member', 'ana@example.org')
    // The roster ranks first: its title and email show; the desk only payroll says.
    expect(ana.title).toBe('Ana')
    expect(ana.fields).toMatchObject({ email: 'ana@example.org', desk: 'D-12' })
    expect(ana.provenance.desk).toMatchObject({ layer: 'pushed', source: 'payroll' })
    expect(ana.owner).toBe('roster')
    // A source the order leaves out is refused as before.
    expect(await reason(write('badges', 'member', 'ana@example.org', { fields: { desk: 'B-1' } }))).toMatch(/blueprint's sources/)
  })

  it("ranks a field access is decided from by the same order, with a person's change first", async () => {
    expect((await admin('/v1/blueprints/dealer', { method: 'PATCH', ...body({ fields: { approvers: { sources: ['roster', 'payroll'] } } }) })).status).toBe(200)
    expect((await write('payroll', 'dealer', 'north', { fields: { approvers: ['bo@example.org'] } })).status).toBe(200)
    expect((await get('dealer', 'north')).fields.approvers).toEqual(['ana@example.org'])
    // The roster empties it: the next source's value shows.
    expect((await write('roster', 'dealer', 'north', { fields: { approvers: [] } })).status).toBe(200)
    expect((await get('dealer', 'north')).fields.approvers).toEqual(['bo@example.org'])
    // A person's change stands over every source while what shows under it stands, as on any ranked field.
    expect((await write('roster', 'dealer', 'north', { fields: { approvers: ['ana@example.org'] } })).status).toBe(200)
    expect((await admin('/v1/entities/dealer/north', { method: 'PATCH', ...body({ fields: { approvers: ['cy@example.org'] } }) })).status).toBe(200)
    expect((await write('payroll', 'dealer', 'north', { fields: { approvers: ['bo@example.org', 'di@example.org'] } })).status).toBe(200)
    expect((await get('dealer', 'north')).fields.approvers).toEqual(['cy@example.org'])
    // The badge reader is in no order for it, and is refused.
    expect(await reason(write('badges', 'dealer', 'north', { fields: { approvers: ['eve@example.org'] } }))).toMatch(/access is decided from "approvers"/)
  })

  it('keeps the entity alive while any source the order names still sends it', async () => {
    const both = { blueprint: 'member', key: 'bo@example.org', title: 'Bo', fields: { email: 'bo@example.org' } }
    expect((await snapshot('roster', 'all', [both])).rejected).toEqual([])
    expect((await snapshot('payroll', 'all', [{ ...both, fields: { desk: 'D-7' } }])).rejected).toEqual([])
    expect((await snapshot('badges', 'all', [{ ...both, fields: { desk: 'B-9' } }])).rejected).toEqual([expect.objectContaining({ reason: expect.stringMatching(/blueprint's sources/) })])
    // The roster stops seeing Bo; payroll still sends Bo, so Bo stays, with payroll's values.
    await snapshot('roster', 'all', [])
    expect(await state('member', 'bo@example.org')).toBe('active')
    expect((await get('member', 'bo@example.org')).fields.desk).toBe('D-7')
    await snapshot('payroll', 'all', [])
    expect(await state('member', 'bo@example.org')).not.toBe('active')
  })
})
