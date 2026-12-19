import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import type { FindingsResponse } from '../shared/api.ts'
import type { QueryResult, QuerySpec } from '../shared/api.ts'
import type { Entity, EntityDetail } from '../shared/model.ts'

// Source precedence: a blueprint ranks the sources that write it, and each
// field shows the highest-ranked source's value that is not empty.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
const tokens: Record<string, string> = {}
const SOURCES = ['field-crew', 'ledger', 'helpdesk', 'mailer', 'scraper'] as const

const admin = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'ops@example.org', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const as = (source: string, path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[source]}`, ...init?.headers } }, { surface: 'machine' }))
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const json = async <T>(answer: Response | Promise<Response>): Promise<T> => {
  const res = await answer
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  return (await res.json()) as T
}
const patch = (source: string, key: string, v: unknown) => json(as(source, `/v1/ingest/entities/shop/${key}`, { method: 'PATCH', ...body(v) }))
const get = (key: string) => json<EntityDetail>(admin(`/v1/entities/shop/${key}?provenance=true`))
const state = async (key: string) => (await hub.db.query<{ state: string }>('SELECT state FROM entities WHERE blueprint = $1 AND key = $2', ['shop', key])).rows[0]?.state
const conflicts = async () => (await json<FindingsResponse>(admin('/v1/findings'))).findings.filter((f) => f.kind === 'field_conflict')
const snapshot = async (source: string, scope: string, entities: unknown[]) => {
  const run = await json<{ id: string }>(as(source, '/v1/ingest/runs', { method: 'POST', ...body({ mode: 'snapshot', scope }) }))
  await json(as(source, `/v1/ingest/runs/${run.id}/entities`, { method: 'PUT', ...body({ entities }) }))
  return json<{ counts: { missing: number; released?: number } }>(as(source, `/v1/ingest/runs/${run.id}/commit`, { method: 'POST' }))
}
const tick = () => new Promise((r) => setTimeout(r, 15))

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  for (const id of SOURCES) {
    await hub.sources.save(id, { title: id, class: 'pusher', blueprints: ['shop', 'kiosk'], deleteGrant: [], cadence: null })
    tokens[id] = (await hub.sources.issueToken('source', id, { source: id })).token
  }
  const res = await admin('/v1/blueprints/shop', {
    method: 'PUT',
    ...body({ title: 'Shop', sources: ['field-crew', 'ledger', 'helpdesk'], fields: { city: { type: 'string' }, phone: { type: 'string', sources: ['helpdesk', 'ledger'] }, note: { type: 'string' } }, relations: {} }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
})

afterAll(async () => {
  await hub.close()
})

describe('a blueprint that ranks its sources', () => {
  it('keeps the order in its definition, and an offer never sets one', async () => {
    const def = await json<{ sources?: string[]; fields: Record<string, { sources?: string[] }> }>(admin('/v1/blueprints/shop'))
    expect(def.sources).toEqual(['field-crew', 'ledger', 'helpdesk'])
    expect(def.fields.phone?.sources).toEqual(['helpdesk', 'ledger'])
    const offer = await json<{ created: string[] }>(as('ledger', '/v1/ingest/blueprints', { method: 'PUT', ...body({ blueprints: [{ id: 'kiosk', title: 'Kiosk', sources: ['ledger'], fields: { till: { type: 'string', sources: ['ledger'] } } }] }) }))
    expect(offer.created).toEqual(['kiosk'])
    expect(hub.blueprints.get('kiosk')?.sources).toBeUndefined()
    expect(hub.blueprints.get('kiosk')?.fields.till?.sources).toBeUndefined()
  })

  it('refuses an order that names a source twice, or one on a field the hub works out', async () => {
    expect((await admin('/v1/blueprints/kiosk', { method: 'PATCH', ...body({ sources: ['ledger', 'ledger'] }) })).status).toBe(400)
    expect((await admin('/v1/blueprints/kiosk', { method: 'PATCH', ...body({ fields: { len: { type: 'number', calculation: 'len(title)', sources: ['ledger'] } } }) })).status).toBe(400)
  })

  it('shows the highest source that says something, whoever wrote last', async () => {
    await patch('helpdesk', 'north', { title: 'North (tickets)', fields: { city: 'Northam', phone: '555-0100' } })
    await patch('ledger', 'north', { title: 'North Ltd', fields: { city: 'Northam Upon Tyne', phone: '555-0200' } })
    let e = await get('north')
    expect(e.title).toBe('North Ltd')
    expect(e.fields.city).toBe('Northam Upon Tyne')
    // The field's own order puts the help desk first for the phone.
    expect(e.fields.phone).toBe('555-0100')
    const changed = await hub.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM changes WHERE kind = 'entity.updated' AND key = 'north'`)
    // A lower source writing under a higher one is no change.
    await patch('helpdesk', 'north', { title: 'North (tickets, again)', fields: { city: 'Northam Town' } })
    e = await get('north')
    expect(e.title).toBe('North Ltd')
    expect(e.fields.city).toBe('Northam Upon Tyne')
    expect((await hub.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM changes WHERE kind = 'entity.updated' AND key = 'north'`)).rows[0]!.n).toBe(changed.rows[0]!.n)
    expect(await conflicts()).toEqual([])
    // The top source speaks, and its word shows.
    await patch('field-crew', 'north', { fields: { city: 'Northam Market Square' } })
    expect((await get('north')).fields.city).toBe('Northam Market Square')
    // It goes quiet on the field, and the next one shows again.
    await patch('field-crew', 'north', { fields: { city: null } })
    e = await get('north')
    expect(e.fields.city).toBe('Northam Upon Tyne')
    expect(e.provenance.city).toMatchObject({ layer: 'pushed', source: 'ledger' })
  })

  it('names the winning source, and what each source holds', async () => {
    const e = await get('north')
    expect(e.provenance.city?.sources).toEqual([
      expect.objectContaining({ source: 'field-crew', value: null, rank: 1, shown: false }),
      expect.objectContaining({ source: 'ledger', value: 'Northam Upon Tyne', rank: 2, shown: true }),
      expect.objectContaining({ source: 'helpdesk', value: 'Northam Town', rank: 3, shown: false }),
    ])
    expect(e.provenance.phone?.sources?.map((s) => [s.source, s.rank, s.shown])).toEqual([
      ['helpdesk', 1, true],
      ['ledger', 2, false],
    ])
    const list = await json<{ entities: Entity[] }>(admin('/v1/entities?blueprint=shop&layers=true'))
    const north = list.entities.find((x) => x.key === 'north')!
    expect(north.layers?.city).toBe('pushed')
    expect(north.layerSources).toMatchObject({ city: 'ledger', phone: 'helpdesk', title: 'ledger' })
  })

  it("keeps a person's change over every source", async () => {
    // A person's change over a source's value stands while what shows under it stands.
    expect((await admin('/v1/entities/shop/north', { method: 'PATCH', ...body({ fields: { city: 'Northam (by hand)' } }) })).status).toBe(200)
    await patch('helpdesk', 'north', { fields: { city: 'Northam Again' } })
    const e = await get('north')
    expect(e.fields.city).toBe('Northam (by hand)')
    expect(e.provenance.city?.layer).toBe('override')
  })

  it('lets sources it does not name write below every one it names, the last of them winning, said out loud', async () => {
    await patch('mailer', 'south', { title: 'South', fields: { city: 'Southby' } })
    await tick()
    await patch('scraper', 'south', { fields: { city: 'Southby-on-Sea' } })
    expect((await get('south')).fields.city).toBe('Southby-on-Sea')
    const said = await hub.db.query<{ source: string; detail: { overwrote?: Record<string, string> } }>(`SELECT source, detail FROM changes WHERE kind = 'entity.updated' AND key = 'south' AND detail ? 'overwrote'`)
    expect(said.rows.map((r) => [r.source, r.detail.overwrote])).toEqual([['scraper', { city: 'mailer' }]])
    await patch('helpdesk', 'south', { fields: { city: 'South Town' } })
    expect((await get('south')).fields.city).toBe('South Town')
    await patch('scraper', 'south', { fields: { city: 'Southby Bay' } })
    expect((await get('south')).fields.city).toBe('South Town')
  })

  it('follows a new order at once', async () => {
    expect((await admin('/v1/blueprints/shop', { method: 'PATCH', ...body({ sources: ['helpdesk', 'ledger', 'field-crew'] }) })).status).toBe(200)
    const e = await get('north')
    expect(e.title).toBe('North (tickets, again)')
    expect(e.provenance.title).toMatchObject({ source: 'helpdesk' })
    expect((await admin('/v1/blueprints/shop', { method: 'PATCH', ...body({ sources: ['field-crew', 'ledger', 'helpdesk'] }) })).status).toBe(200)
    expect((await get('north')).title).toBe('North Ltd')
  })

  it('reads its changes as the value that shows, never one moving under it', async () => {
    const from = new Date()
    await tick()
    await patch('helpdesk', 'east', { title: 'East', fields: { city: 'Eastwick' } })
    await patch('ledger', 'east', { fields: { city: 'Eastwick Green' } })
    await patch('helpdesk', 'east', { fields: { city: 'Eastwick Hollow' } })
    await patch('helpdesk', 'east', { fields: { city: 'Eastwick Vale' } })
    await tick()
    const spec: QuerySpec = { sources: [{ blueprint: 'shop', clauses: [{ field: 'key', op: 'eq', value: 'east' }], changes: { fields: ['city'] } }], columns: ['key', 'change:from', 'change:to', 'change:by'], range: { from: from.toISOString(), to: new Date().toISOString() } }
    const res = await json<QueryResult>(admin('/v1/query', { method: 'POST', ...body(spec) }))
    expect(res.rows.map((r) => r.values)).toEqual([
      ['east', null, 'Eastwick', 'helpdesk'],
      ['east', 'Eastwick', 'Eastwick Green', 'ledger'],
    ])
  })
})

describe('the life of an entity several sources send', () => {
  it('stays while any source still sends it, and the next source shows when one stops', async () => {
    await snapshot('helpdesk', 'tickets', [{ blueprint: 'shop', key: 'west', title: 'West (tickets)', fields: { city: 'Westford' } }])
    await snapshot('ledger', 'books', [{ blueprint: 'shop', key: 'west', title: 'West Ltd', fields: { phone: '555-0300' } }])
    expect((await get('west')).title).toBe('West Ltd')
    // The help desk created it and stops seeing it: the ledger still sends it, so it stays, and the help desk's word leaves.
    const first = await snapshot('helpdesk', 'tickets', [])
    expect(first.counts).toMatchObject({ missing: 0, released: 1 })
    expect(await state('west')).toBe('active')
    let e = await get('west')
    expect(e.fields.city ?? null).toBeNull()
    expect(e.provenance.city).toBeUndefined()
    expect(e.title).toBe('West Ltd')
    // The ledger sends it again: still there, and the help desk's next snapshot lets go of nothing more.
    await snapshot('ledger', 'books', [{ blueprint: 'shop', key: 'west', title: 'West Ltd', fields: { phone: '555-0300' } }])
    expect(await state('west')).toBe('active')
    // The ledger stops too: nobody sends it, so it goes missing.
    const last = await snapshot('ledger', 'books', [])
    expect(last.counts.missing).toBe(1)
    expect(await state('west')).toBe('missing')
    // Any source that sends it again brings it back.
    await snapshot('ledger', 'books', [{ blueprint: 'shop', key: 'west', title: 'West Ltd', fields: { phone: '555-0300' } }])
    expect(await state('west')).toBe('active')
    e = await get('west')
    expect(e.title).toBe('West Ltd')
  })

  it('goes missing as before where only its owner sends it', async () => {
    await snapshot('helpdesk', 'solo', [{ blueprint: 'shop', key: 'lone', title: 'Lone' }])
    const res = await snapshot('helpdesk', 'solo', [])
    expect(res.counts.missing).toBe(1)
    expect(await state('lone')).toBe('missing')
  })
})
