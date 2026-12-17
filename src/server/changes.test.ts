import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { QueryAnswer, QueryResult, QuerySpec } from '../shared/api.ts'
import { inOrder, linkChanges, valueChanges } from './changes.ts'
import { loadConfig } from './config.ts'
import { loadFixtureCatalog } from './fixtures/load.ts'
import { createHub, type Hub } from './hub.ts'
import type { LinkPoint, ValuePoint } from './value-history.ts'

// What changed in a kind between two moments (ORY-3013).

const at = (s: number) => new Date(Date.UTC(2026, 2, 1, 0, 0, s))
const value = (key: string, field: string, layer: string, s: number, entry: unknown, before = false): ValuePoint => ({ key, field, layer, at: at(s), entry, before })
const link = (key: string, relation: string, layer: string, target: string, s: number, present: boolean, before = false): LinkPoint => ({ key, relation, layer, source: layer === 'pushed' ? 'pusher' : 'hand', target: { blueprint: 'team', key: target }, at: at(s), present, before })
const winning = (layers: string[]) => (['inherited', 'rule', 'pushed', 'ui', 'git'] as const).filter((l) => layers.includes(l)).at(-1) ?? layers[0]!

describe('a change worked out from the history', () => {
  it('names a value only where the winner moved, from the layers before the span', () => {
    const points = [
      value('a', 'enabled', 'pushed', 0, { value: true, source: 'ad' }, true),
      value('a', 'enabled', 'pushed', 10, { value: false, source: 'ad' }),
      value('a', 'enabled', 'pushed', 20, { value: true, source: 'ad' }),
      // A value the source moves under a person's override does not move what shows.
      value('b', 'enabled', 'override', 0, { value: true, basis: true, by: 'someone@example.org' }, true),
      value('b', 'enabled', 'pushed', 0, { value: true, source: 'ad' }, true),
      value('b', 'enabled', 'ui', 5, { value: true, by: 'someone@example.org' }),
    ]
    expect(inOrder(valueChanges(points, () => ({ type: 'boolean' })))).toEqual([
      { key: 'a', at: at(10), kind: 'value', field: 'enabled', from: true, to: false, by: 'ad' },
      { key: 'a', at: at(20), kind: 'value', field: 'enabled', from: false, to: true, by: 'ad' },
    ])
  })

  it('names a state as it moves, and a value that came with none before it', () => {
    const points = [value('a', '', 'state', 3, 'active'), value('a', 'enabled', 'pushed', 3, { value: true, source: 'ad' }), value('a', '', 'state', 9, 'deleted')]
    expect(inOrder(valueChanges(points, () => ({ type: 'boolean' })))).toEqual([
      { key: 'a', at: at(3), kind: 'state', field: '$state', from: null, to: 'active', by: null },
      { key: 'a', at: at(3), kind: 'value', field: 'enabled', from: null, to: true, by: 'ad' },
      { key: 'a', at: at(9), kind: 'state', field: '$state', from: 'active', to: 'deleted', by: null },
    ])
  })

  it('passes over a field it is told not to read', () => {
    expect(valueChanges([value('a', 'gone', 'pushed', 3, { value: 1, source: 'ad' })], () => null)).toEqual([])
  })

  it('names a relation by the targets of its winning layer, once a moment', () => {
    const points = [
      link('a', 'team', 'pushed', 'red', 0, true, true),
      // A move is one change: the old target goes and the new comes in one write.
      link('a', 'team', 'pushed', 'red', 10, false),
      link('a', 'team', 'pushed', 'blue', 10, true),
      // A hand link wins over what the source says, so the source's next move shows nothing.
      link('a', 'team', 'ui', 'green', 20, true),
      link('a', 'team', 'pushed', 'blue', 30, false),
    ]
    expect(linkChanges(points, winning).map(({ at: when, from, to, by }) => ({ s: when.getUTCSeconds(), from, to, by }))).toEqual([
      { s: 10, from: ['team:red'], to: ['team:blue'], by: 'pusher' },
      { s: 20, from: ['team:blue'], to: ['team:green'], by: 'hand' },
    ])
  })
})

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let pusher = ''

const admin = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'ops@example.org', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const push = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}`, ...init?.headers } }, { surface: 'machine' }))
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const tick = () => new Promise((r) => setTimeout(r, 15))
const moment = async () => {
  await tick()
  const now = new Date()
  await tick()
  return now
}
const put = async (bp: string, key: string, v: unknown) => expect((await push(`/v1/ingest/entities/${bp}/${encodeURIComponent(key)}`, { method: 'PUT', ...body(v) })).status).toBeLessThan(300)
const query = async (spec: QuerySpec) => {
  const res = await admin('/v1/query', { method: 'POST', ...body(spec) })
  expect(res.status, await res.clone().text()).toBe(200)
  return (await res.json()) as QueryResult
}
const changes = (from: Date, to: Date, fields?: string[], columns: QuerySpec['columns'] = ['key', 'change:field', 'change:from', 'change:to', 'change:by']): QuerySpec => ({ sources: [{ blueprint: 'k8s_node', clauses: [], changes: fields ? { fields } : {} }], columns, range: { from: from.toISOString(), to: to.toISOString() } })

let t0: Date
let t1: Date
let t2: Date
let t3: Date

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  expect((await loadFixtureCatalog(hub)).errors).toEqual([])
  await hub.sources.save('k8s@home', { title: 'k8s home', class: 'pusher', blueprints: ['*'], deleteGrant: ['k8s_node'], cadence: '3m' })
  pusher = (await hub.sources.issueToken('source', 'home pusher', { source: 'k8s@home' })).token
  t0 = await moment()
  for (const c of ['home', 'lab']) await put('k8s_cluster', c, { title: c })
  await put('k8s_node', 'home/n1', { title: 'n1', fields: { cpu: 4 }, relations: { cluster: 'home' } })
  await put('k8s_node', 'home/n2', { title: 'n2', fields: { cpu: 16 }, relations: { cluster: 'home' } })
  t1 = await moment()
  await put('k8s_node', 'home/n1', { title: 'n1', fields: { cpu: 8 }, relations: { cluster: 'lab' } })
  // The same again moves nothing.
  await put('k8s_node', 'home/n1', { title: 'n1', fields: { cpu: 8 }, relations: { cluster: 'lab' } })
  t2 = await moment()
  expect((await push('/v1/ingest/entities/k8s_node/home%2Fn2', { method: 'DELETE' })).status).toBe(200)
  t3 = await moment()
  await hub.deriver.backfill()
})

afterAll(async () => {
  await hub.close()
})

describe('a source read as its changes', () => {
  it('lists each value, link, and state that moved inside the span, by when', async () => {
    const r = await query(changes(t1, t3))
    expect(r.columns.map((c) => c.id)).toEqual(['key', 'change:field', 'change:from', 'change:to', 'change:by'])
    // One write's value and link are stamped by the hub's clock and the database's, so either may come first.
    const rows = r.rows.map((row) => row.values)
    expect(rows.slice(0, 2)).toEqual(expect.arrayContaining([
      ['home/n1', 'Cluster', ['home'], ['lab'], 'k8s@home'],
      ['home/n1', 'CPU cores', 4, 8, 'k8s@home'],
    ]))
    expect(rows.slice(2)).toEqual([['home/n2', 'State', 'active', 'deleted', null]])
    expect(r.spans?.k8s_node).toMatchObject({ from: t1.toISOString(), to: t3.toISOString() })
  })

  it('reads a relation named as a condition names it', async () => {
    const r = await query(changes(t1, t3, ['r:cluster']))
    expect(r.rows.map((row) => row.values)).toEqual([['home/n1', 'Cluster', ['home'], ['lab'], 'k8s@home']])
  })

  it('reads only the span: what came before it, and what moved after it, are not changes in it', async () => {
    const r = await query(changes(t1, t2, ['cpu']))
    expect(r.rows.map((row) => row.values)).toEqual([['home/n1', 'CPU cores', 4, 8, 'k8s@home']])
    const came = await query(changes(t0, t1, ['$state']))
    expect(came.rows.map((row) => [row.key, row.values[3]])).toEqual([
      ['home/n1', 'active'],
      ['home/n2', 'active'],
    ])
  })

  it("narrows by the source's conditions, read on the entity as it stands now", async () => {
    const spec = changes(t0, t3, ['cpu'])
    spec.sources[0]!.clauses = [{ field: 'cpu', op: 'eq', value: '16' }]
    expect((await query(spec)).rows.map((row) => [row.key, row.values[3]])).toEqual([['home/n2', 16]])
  })

  it('judges a condition that reads what a deleted entity links to', async () => {
    const spec = changes(t0, t3, ['$state'])
    spec.sources[0]!.clauses = [{ field: 'r:cluster', op: 'exists', value: '', where: [{ field: 'title', op: 'eq', value: 'home' }] }]
    expect((await query(spec)).rows.map((row) => [row.key, row.values[3]])).toEqual([
      ['home/n2', 'active'],
      ['home/n2', 'deleted'],
    ])
  })

  it('lists a deleted entity a plain query asks for, though the hub keeps no worked-out row of it', async () => {
    const r = await query({ sources: [{ blueprint: 'k8s_node', clauses: [], states: ['deleted'] }], columns: ['key', 'cpu'] })
    expect(r.rows.map((row) => row.values)).toEqual([['home/n2', 16]])
  })

  it('shows the change columns beside the entity columns a query asks for, and fills them for no other source', async () => {
    const r = await query({ sources: [{ blueprint: 'k8s_node', clauses: [], changes: { fields: ['cpu'] } }, { blueprint: 'k8s_cluster', clauses: [] }], columns: ['title', 'change:to'], range: { from: t1.toISOString(), to: t3.toISOString() } })
    expect(r.columns.find((c) => c.id === 'change:to')?.from).toEqual({ k8s_node: 'change:to' })
    expect(r.rows.map((row) => [row.blueprint, ...row.values])).toEqual([
      ['k8s_node', 'n1', 8],
      ['k8s_cluster', 'home', null],
      ['k8s_cluster', 'lab', null],
    ])
  })

  it('reads a change column as its kind, so a view orders and narrows by when', async () => {
    const res = await admin('/v1/query?shaped=true', { method: 'POST', ...body({ ...changes(t0, t3, ['cpu'], ['key', 'change:at', 'change:to']), view: { sort: [{ column: 'change:at', desc: true }], where: [{ field: 'change:at', op: 'gte', value: t1.toISOString() }] } }) })
    expect(res.status).toBe(200)
    const a = (await res.json()) as QueryAnswer
    expect(a.columns.find((c) => c.id === 'change:at')?.kind).toBe('datetime')
    expect(a.rows.map((row) => row.values[2])).toEqual([8])
  })

  it('refuses a field the hub works out, and a name the blueprint does not have, saying why', async () => {
    const derived = await admin('/v1/query', { method: 'POST', ...body({ sources: [{ blueprint: 'k8s_cluster', clauses: [], changes: { fields: ['nodes'] } }], columns: [] }) })
    const unknown = await admin('/v1/query', { method: 'POST', ...body(changes(t0, t3, ['nothing'])) })
    expect(unknown.status).toBe(400)
    expect(((await unknown.json()) as { error: string }).error).toContain('no field or relation')
    expect(derived.status).toBe(400)
    expect(((await derived.json()) as { error: string }).error).toContain('worked out by the hub')
  })

  it('refuses a span that ends before it starts', async () => {
    expect((await admin('/v1/query', { method: 'POST', ...body(changes(t3, t1)) })).status).toBe(400)
  })
})
