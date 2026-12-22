import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { BackfillResponse, QueryAnswer, QueryResult, QuerySpec } from '../shared/api.ts'
import { loadConfig } from './config.ts'
import { loadFixtureCatalog } from './fixtures/load.ts'
import { createHub, type Hub } from './hub.ts'
import { createLogger } from './log.ts'
import type { Logger } from './log.ts'
import { keysNamed, loosened, Past, PastBusy, PastGone, PastTooLarge } from './past.ts'
import { carriedMarks } from './queries.ts'
import { monthsBefore } from './value-history.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let pusher = ''
let other = ''

const admin = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'ops@example.org', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const machine = (token: () => string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token()}`, ...init?.headers } }, { surface: 'machine' }))
const push = machine(() => pusher)
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T
const tick = () => new Promise((r) => setTimeout(r, 15))
/** A moment between two writes: each side of it is a different moment for the database too. */
const moment = async () => {
  await tick()
  const at = new Date()
  await tick()
  return at
}

const put = async (bp: string, key: string, v: unknown) => expect((await push(`/v1/ingest/entities/${bp}/${encodeURIComponent(key)}`, { method: 'PUT', ...body(v) })).status).toBeLessThan(300)
const nodes: QuerySpec = { sources: [{ blueprint: 'k8s_node', clauses: [] }], columns: ['key', 'cpu', 'r:cluster'] }
const clusters: QuerySpec = { sources: [{ blueprint: 'k8s_cluster', clauses: [] }], columns: ['key', 'nodes'] }
/** A query's answer, as of a moment when one is given; `carry: false` reads only what the history kept (ORY-3005). */
const query = async (spec: QuerySpec, at?: Date, carry = true) => {
  const res = await admin(`/v1/query${at ? `?asOf=${at.toISOString()}${carry ? '' : '&carry=false'}` : ''}`, { method: 'POST', ...body(spec) })
  expect(res.status).toBe(200)
  return json<QueryResult>(res)
}
const byKey = (r: QueryResult) => Object.fromEntries(r.rows.map((row) => [row.key, row.values.slice(1)]))

let t0: Date
let t1: Date
let t2: Date
let t3: Date

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  expect((await loadFixtureCatalog(hub)).errors).toEqual([])
  await hub.sources.save('k8s@home', { title: 'k8s home', class: 'pusher', blueprints: ['*'], deleteGrant: ['k8s_node'], cadence: '3m' })
  await hub.sources.save('k8s@lab', { title: 'k8s lab', class: 'pusher', blueprints: ['k8s_node'], deleteGrant: [], cadence: '3m' })
  pusher = (await hub.sources.issueToken('source', 'home pusher', { source: 'k8s@home' })).token
  other = (await hub.sources.issueToken('source', 'lab pusher', { source: 'k8s@lab' })).token
  t0 = await moment()
  for (const c of ['home', 'lab']) await put('k8s_cluster', c, { title: c })
  await put('k8s_node', 'home/n1', { title: 'n1', fields: { cpu: 4 }, relations: { cluster: 'home' } })
  await put('k8s_node', 'home/n2', { title: 'n2', fields: { cpu: 16 }, relations: { cluster: 'home' } })
  t1 = await moment()
  await put('k8s_node', 'home/n1', { title: 'n1', fields: { cpu: 8 }, relations: { cluster: 'lab' } })
  t2 = await moment()
  expect((await push('/v1/ingest/entities/k8s_node/home%2Fn2', { method: 'DELETE' })).status).toBe(200)
  t3 = await moment()
  await hub.deriver.backfill()
})

afterAll(async () => {
  await hub.close()
})

describe('the catalog as of a moment', () => {
  it('reads each value, link, and entity as it stood then', async () => {
    expect(byKey(await query(nodes, t1))).toEqual({ 'home/n1': [4, ['home']], 'home/n2': [16, ['home']] })
    expect(byKey(await query(nodes, t2))).toEqual({ 'home/n1': [8, ['lab']], 'home/n2': [16, ['home']] })
    expect(byKey(await query(nodes, t3))).toEqual({ 'home/n1': [8, ['lab']] })
    expect(byKey(await query(nodes))).toEqual({ 'home/n1': [8, ['lab']] })
    expect((await query(nodes, t0)).rows).toEqual([])
  })

  it('works out an aggregation from what stood then', async () => {
    expect(byKey(await query(clusters, t1))).toEqual({ home: [2], lab: [0] })
    expect(byKey(await query(clusters, t2))).toEqual({ home: [1], lab: [1] })
    expect(byKey(await query(clusters, t3))).toEqual({ home: [0], lab: [1] })
  })

  it('filters on what was true then, and says when it read', async () => {
    const spec: QuerySpec = { sources: [{ blueprint: 'k8s_node', clauses: [{ field: 'cpu', op: 'gt', value: '10' }] }], columns: ['key', 'cpu'] }
    const then = await query(spec, t1)
    expect(then.rows.map((r) => r.key)).toEqual(['home/n2'])
    expect(then.asOf?.at).toBe(t1.toISOString())
    expect(then.asOf?.partial).toBe(false)
    const shaped = await json<QueryAnswer>(await admin(`/v1/query?shaped=true&asOf=${t1.toISOString()}`, { method: 'POST', ...body(spec) }))
    expect(shaped.asOf?.at).toBe(t1.toISOString())
    expect((await query(spec)).asOf).toBeUndefined()
  })

  it('refuses a moment that is not a time or is still to come', async () => {
    expect((await admin('/v1/query?asOf=soon', { method: 'POST', ...body(nodes) })).status).toBe(400)
    expect((await admin(`/v1/query?asOf=${new Date(Date.now() + 86_400_000).toISOString()}`, { method: 'POST', ...body(nodes) })).status).toBe(400)
  })

  it('builds only the entities a read reaches, not every kind a relation joins', async () => {
    const reads: Record<string, unknown>[] = []
    const log: Logger = { ...createLogger('past'), info: (msg, fields) => void (msg === 'past read' && reads.push(fields ?? {})) }
    const past = new Past({ db: hub.db, blueprints: hub.blueprints, sources: hub.sources, icons: hub.icons, history: hub.values, model: hub.reader, most: 1000, atOnce: 1, waiting: 0, log })
    const one = { blueprint: 'k8s_node', filter: { field: '$key', op: 'eq' as const, value: 'home/n1' } }
    // One node by its key: the node, and the cluster it links to for its title.
    await past.read(t2, [one], ['key', 'r:cluster'], async () => null)
    expect(reads.at(-1)).toMatchObject({ entities: 2, derived: 1 })
    // Every node: both, and their clusters; a cluster counts its nodes, so a read of clusters reaches them too.
    await past.read(t2, [{ blueprint: 'k8s_node' }], ['key'], async () => null)
    expect(reads.at(-1)).toMatchObject({ entities: 4, derived: 2 })
    // Two reads of one moment share what the first built.
    await past.at(t2, async (m) => {
      await m.read([one], ['key'], async () => null)
      await m.read([{ blueprint: 'k8s_node' }], ['key'], async () => null)
    })
    expect(reads.at(-1)).toMatchObject({ entities: 2, derived: 1 })
  })

  it('names the keys a filter can only match, and loosens what reads worked-out values', () => {
    const node = hub.blueprints.get('k8s_node')
    expect(keysNamed({ field: '$key', op: 'eq', value: 'a' }, node)).toEqual(new Set(['a']))
    expect(keysNamed({ and: [{ field: '$key', op: 'in', value: ['a', 'b'] }, { field: 'cpu', op: 'gt', value: 1 }] }, node)).toEqual(new Set(['a', 'b']))
    expect(keysNamed({ or: [{ field: '$key', op: 'eq', value: 'a' }, { field: 'cpu', op: 'gt', value: 1 }] }, node)).toBeNull()
    expect(keysNamed({ not: { field: '$key', op: 'eq', value: 'a' } }, node)).toBeNull()
    const cluster = hub.blueprints.get('k8s_cluster')
    // `nodes` is worked out: a stored row cannot judge it, so it holds where it keeps a row, and fails where a `not` turns it round.
    expect(loosened({ field: 'nodes', op: 'gt', value: 1 }, cluster)).toEqual({ and: [] })
    expect(loosened({ not: { field: 'nodes', op: 'gt', value: 1 } }, cluster)).toEqual({ not: { or: [] } })
    expect(loosened({ field: 'title', op: 'eq', value: 'home' }, cluster)).toEqual({ field: 'title', op: 'eq', value: 'home' })
  })

  it('reads a worked-out condition, and a condition on what a relation reaches, as it stood', async () => {
    const big: QuerySpec = { sources: [{ blueprint: 'k8s_cluster', clauses: [{ field: 'nodes', op: 'gt', value: '1' }] }], columns: ['key', 'nodes'] }
    expect(byKey(await query(big, t1))).toEqual({ home: [2] })
    expect(byKey(await query(big, t2))).toEqual({})
    const onBig: QuerySpec = { sources: [{ blueprint: 'k8s_node', clauses: [{ field: 'r:cluster', op: 'exists', value: '', where: [{ field: 'nodes', op: 'gt', value: '1' }] }] }], columns: ['key'] }
    expect(Object.keys(byKey(await query(onBig, t1))).sort()).toEqual(['home/n1', 'home/n2'])
    expect(byKey(await query(onBig, t2))).toEqual({})
  })

  it('waits its turn, refuses past the line, and stops when its caller goes', async () => {
    const past = new Past({ db: hub.db, blueprints: hub.blueprints, sources: hub.sources, icons: hub.icons, history: hub.values, model: hub.reader, most: 1000, atOnce: 1, waiting: 1, log: createLogger('past') })
    // The line is the order of the calls, however long the database takes to start each: the first and the held one here start slowly.
    const wholeFrom = hub.values.wholeFrom.bind(hub.values)
    let asked = 0
    const slow = vi.spyOn(hub.values, 'wholeFrom').mockImplementation(async (now) => {
      if (asked++ % 2 === 0) await new Promise((r) => setTimeout(r, 200))
      return wholeFrom(now)
    })
    onTestFinished(() => slow.mockRestore())
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    onTestFinished(() => release())
    const first = past.at(t2, () => held)
    await tick()
    const order: string[] = []
    const second = past.at(t2, async () => void order.push('second'))
    await tick()
    await expect(past.at(t2, async () => null)).rejects.toBeInstanceOf(PastBusy)
    const gone = new AbortController()
    release()
    await first
    await second
    expect(order).toEqual(['second'])
    gone.abort()
    await expect(past.read(t2, [{ blueprint: 'k8s_node' }], ['key'], async () => null, { signal: gone.signal })).rejects.toBeInstanceOf(PastGone)
    // A caller that goes while it waits leaves the line, and the next takes its turn.
    let free = () => {}
    const kept = new Promise<void>((r) => (free = r))
    const busy = past.at(t2, () => kept)
    onTestFinished(() => free())
    await tick()
    const leaving = new AbortController()
    const waiting = past.at(t2, async () => 'never', { signal: leaving.signal })
    leaving.abort()
    await expect(waiting).rejects.toBeInstanceOf(PastGone)
    free()
    await busy
    expect(await past.at(t2, async () => 'read')).toBe('read')
  })

  it('refuses a past larger than one read builds, before any of it is read into the hub', async () => {
    const small = new Past({ db: hub.db, blueprints: hub.blueprints, sources: hub.sources, icons: hub.icons, history: hub.values, model: hub.reader, most: 1, atOnce: 1, waiting: 0, log: createLogger('past') })
    await expect(small.read(t2, [{ blueprint: 'k8s_node' }], ['key'], async () => 'read')).rejects.toBeInstanceOf(PastTooLarge)
    // The hub's own bound is far above this estate.
    expect((await admin(`/v1/query?asOf=${t2.toISOString()}`, { method: 'POST', ...body(nodes) })).status).toBe(200)
  })
})

describe('carrying the past back', () => {
  it('marks a cell by what it rests on: a carried field, a carried first link, or a worked-out value that reads something carried', () => {
    const result: QueryResult = {
      columns: ['$key', 'title', 'cpu', 'size', 'r:cluster', 'r:cluster.zone@name', 'r:<-pod:node', 'nodes', '$state'].map((id) => ({ id, title: id, from: { k8s_node: id } })),
      rows: [
        { blueprint: 'k8s_node', key: 'whole', values: [] },
        { blueprint: 'k8s_node', key: 'cpu', values: [] },
        { blueprint: 'k8s_node', key: 'link', values: [] },
        { blueprint: 'k8s_node', key: 'reads', values: [] },
        { blueprint: 'k8s_node', key: 'none', values: [] },
      ],
      counts: { k8s_node: 5 },
      truncated: false,
    }
    const carried = new Map([
      ['k8s_node:whole', { parts: new Set(['state']), reads: false }],
      ['k8s_node:cpu', { parts: new Set(['cpu']), reads: false }],
      ['k8s_node:link', { parts: new Set(['r:cluster']), reads: false }],
      ['k8s_node:reads', { parts: new Set<string>(), reads: true }],
    ])
    const marked = carriedMarks(result, carried, (_bp, field) => field === 'nodes')
    const of = (key: string) => marked.rows.find((r) => r.key === key)!.estimated
    expect(of('whole')).toEqual(['title', 'cpu', 'size', 'r:cluster', 'r:cluster.zone@name', 'r:<-pod:node', 'nodes', '$state'])
    expect(of('cpu')).toEqual(['cpu', 'nodes'])
    expect(of('link')).toEqual(['r:cluster', 'r:cluster.zone@name', 'nodes'])
    expect(of('reads')).toEqual(['r:cluster', 'r:cluster.zone@name', 'r:<-pod:node', 'nodes'])
    expect(of('none')).toBeUndefined()
    expect(marked.columns.filter((c) => c.estimated).map((c) => c.id)).not.toContain('$key')
    expect(carriedMarks(result, new Map(), () => false)).toBe(result)
  })

  const daysBefore = async (n: number) => new Date((await hub.values.since()).getTime() - n * 86_400_000)

  it('reads each entity as the hub first knew it, before the history began, marked estimated', async () => {
    const march = await daysBefore(10)
    const then = await query(nodes, march)
    // Each node's earliest value and its earliest whole set of links: n1 linked to home before it moved to lab, and n2 exists though it is gone now.
    expect(byKey(then)).toEqual({ 'home/n1': [4, ['home']], 'home/n2': [16, ['home']] })
    expect(then.asOf).toMatchObject({ partial: true, carried: true })
    for (const row of then.rows) expect(row.estimated).toEqual(['cpu', 'r:cluster'])
    expect(then.columns.filter((c) => c.estimated).map((c) => c.id)).toEqual(['cpu', 'r:cluster'])
    // An aggregation reads the links carried back.
    const counted = await query(clusters, march)
    expect(byKey(counted)).toEqual({ home: [2], lab: [0] })
    expect(counted.rows.every((r) => r.estimated?.includes('nodes'))).toBe(true)
  })

  it('reads only what the history kept when asked not to carry, and never carries once the history is whole', async () => {
    const off = await query(nodes, await daysBefore(10), false)
    expect(off.rows).toEqual([])
    expect(off.asOf).toMatchObject({ partial: true, carried: false })
    const whole = await query(nodes, t1)
    expect(whole.asOf).toMatchObject({ partial: false, carried: false })
    expect(whole.rows.some((r) => r.estimated)).toBe(false)
    expect((await admin(`/v1/query?asOf=${t1.toISOString()}&carry=perhaps`, { method: 'POST', ...body(nodes) })).status).toBe(400)
  })

  it('takes a backfill as a known beginning: an entity of a period is absent before its own period, and a backfilled value wins', async () => {
    expect((await admin('/v1/blueprints/spend', { method: 'PUT', ...body({ title: 'Spend', fields: { amount: { type: 'number' }, note: { type: 'string' } } }) })).status).toBe(200)
    const [early, late, between, before] = [await daysBefore(40), await daysBefore(20), await daysBefore(30), await daysBefore(50)]
    // What the hub sees today: each month's spend, and one it never was told the beginning of.
    await put('spend', 'm1', { title: 'm1', fields: { amount: 70, note: 'seen' } })
    await put('spend', 'm2', { title: 'm2', fields: { amount: 80 } })
    await put('spend', 'open', { title: 'open', fields: { amount: 9 } })
    // Its source knows each month's spend at its own month.
    const res = await push('/v1/ingest/history', { method: 'POST', ...body({ observations: [
      { blueprint: 'spend', key: 'm1', at: early.toISOString(), title: 'm1', fields: { amount: 5 } },
      { blueprint: 'spend', key: 'm2', at: late.toISOString(), title: 'm2', fields: { amount: 6 } },
    ] }) })
    expect((await json<BackfillResponse>(res)).errors).toEqual([])
    const spend: QuerySpec = { sources: [{ blueprint: 'spend', clauses: [] }], columns: ['key', 'amount', 'note'] }
    // Between the two months: m1 stands with its backfilled amount, a measure, and its note, never backfilled, carried back; m2 has not begun.
    const mid = await query(spend, between)
    expect(byKey(mid)).toEqual({ m1: [5, 'seen'], open: [9, null] })
    expect(mid.rows.find((r) => r.key === 'm1')!.estimated).toEqual(['note'])
    expect(mid.rows.find((r) => r.key === 'open')!.estimated).toEqual(['amount', 'note'])
    // Before either began, neither exists; only what nothing dates is carried.
    expect(Object.keys(byKey(await query(spend, before)))).toEqual(['open'])
  })
})

describe('a backfill', () => {
  it('fills a moment before the history began, marked backfilled, and changes no current value', async () => {
    const since = await hub.values.since()
    const before = new Date(since.getTime() - 40 * 86_400_000)
    const spec: QuerySpec = { sources: [{ blueprint: 'k8s_node', clauses: [] }], columns: ['key', 'cpu', 'version'] }
    // Before the history began, the history alone knows nothing: the node did not exist as far as it can tell.
    expect((await query(spec, before, false)).rows).toEqual([])
    const res = await push('/v1/ingest/history', { method: 'POST', ...body({ observations: [{ blueprint: 'k8s_node', key: 'home/n1', at: before.toISOString(), title: 'n1', fields: { cpu: 2 } }] }) })
    expect(res.status).toBe(200)
    expect(await json<BackfillResponse>(res)).toEqual({ kept: 1, points: 2, errors: [] })
    const then = await query(spec, before, false)
    expect(byKey(then)).toEqual({ 'home/n1': [2, null] })
    expect(then.asOf?.partial).toBe(true)
    // A value the history could not fill is unknown, not empty.
    expect(then.rows[0]!.noHistory).toEqual(['version'])
    expect(then.columns.find((c) => c.id === 'version')?.estimated).toBe(true)
    expect(then.columns.find((c) => c.id === 'cpu')?.estimated).toBeUndefined()
    expect(byKey(await query(spec))).toEqual({ 'home/n1': [8, null] })
  })

  it('runs again safely: the same field at the same moment is replaced, never doubled', async () => {
    const at = new Date((await hub.values.since()).getTime() - 40 * 86_400_000).toISOString()
    const res = await push('/v1/ingest/history', { method: 'POST', ...body({ observations: [{ blueprint: 'k8s_node', key: 'home/n1', at, fields: { cpu: 3 } }] }) })
    expect((await json<BackfillResponse>(res)).kept).toBe(1)
    expect(byKey(await query({ sources: [{ blueprint: 'k8s_node', clauses: [] }], columns: ['key', 'cpu'] }, new Date(at), false))).toEqual({ 'home/n1': [3] })
    const rows = await hub.db.query(`SELECT count(*)::int AS n FROM value_history WHERE blueprint = 'k8s_node' AND key = 'home/n1' AND field = 'cpu' AND at = $1`, [at])
    expect(rows.rows[0]!.n).toBe(1)
  })

  it('never replaces what the hub saw as it happened', async () => {
    const seen = (await hub.db.query<{ at: Date }>(`SELECT at FROM value_history WHERE blueprint = 'k8s_node' AND key = 'home/n1' AND field = 'cpu' AND NOT backfill ORDER BY at LIMIT 1`)).rows[0]!.at
    await push('/v1/ingest/history', { method: 'POST', ...body({ observations: [{ blueprint: 'k8s_node', key: 'home/n1', at: seen.toISOString(), fields: { cpu: 99 } }] }) })
    expect(byKey(await query({ sources: [{ blueprint: 'k8s_node', clauses: [] }], columns: ['key', 'cpu'] }, seen, false))).toEqual({ 'home/n1': [4] })
  })

  it('refuses each observation it cannot take, by its place, and keeps the rest', async () => {
    const now = Date.now()
    const res = await push('/v1/ingest/history', {
      method: 'POST',
      ...body({
        observations: [
          { blueprint: 'k8s_node', key: 'home/n9', at: new Date(now + 86_400_000).toISOString(), fields: { cpu: 1 } },
          { blueprint: 'k8s_node', key: 'home/n9', at: monthsBefore(new Date(), 30).toISOString(), fields: { cpu: 1 } },
          { blueprint: 'k8s_node', key: 'home/n9', at: 'last week', fields: { cpu: 1 } },
          { blueprint: 'k8s_node', key: 'home/n9', at: new Date(now - 3_600_000).toISOString(), fields: { cpu: 'many' } },
          { blueprint: 'no_such', key: 'x', at: new Date(now - 3_600_000).toISOString() },
          { blueprint: 'k8s_node', key: 'home/n9', at: new Date(now - 3_600_000).toISOString(), fields: { cpu: 1 } },
        ],
      }),
    })
    expect(res.status).toBe(207)
    const out = await json<BackfillResponse>(res)
    expect(out.kept).toBe(1)
    expect(out.errors.map((e) => e.index)).toEqual([0, 1, 2, 3, 4])
  })

  it('says what an entity linked to then, so a path and an aggregation read the links of the past', async () => {
    const since = await hub.values.since()
    const day = (n: number) => new Date(since.getTime() - n * 86_400_000)
    const [b0, b1, b2] = [day(60), day(50), day(45)]
    const backfill = async (observations: unknown[]) => json<BackfillResponse>(await push('/v1/ingest/history', { method: 'POST', ...body({ observations }) }))
    expect(await backfill([
      { blueprint: 'k8s_cluster', key: 'home', at: b0.toISOString(), title: 'home' },
      { blueprint: 'k8s_cluster', key: 'lab', at: b0.toISOString(), title: 'lab' },
      { blueprint: 'k8s_node', key: 'home/n1', at: b1.toISOString(), title: 'n1', fields: { cpu: 2 }, relations: { cluster: 'home' } },
    ])).toEqual({ kept: 3, points: 5, errors: [] })
    // A later set names the whole relation then: the node moved, so home is no longer linked.
    expect((await backfill([{ blueprint: 'k8s_node', key: 'home/n1', at: b2.toISOString(), relations: { cluster: 'k8s_cluster:lab' } }])).kept).toBe(1)
    // An earlier set sent last still ends where the next one begins.
    expect((await backfill([{ blueprint: 'k8s_node', key: 'home/n1', at: b0.toISOString(), title: 'n1', relations: { cluster: ['lab'] } }])).kept).toBe(1)
    const links: QuerySpec = { sources: [{ blueprint: 'k8s_node', clauses: [] }], columns: ['key', 'r:cluster'] }
    expect(byKey(await query(links, b0, false))).toEqual({ 'home/n1': [['lab']] })
    expect(byKey(await query(links, b1, false))).toEqual({ 'home/n1': [['home']] })
    expect(byKey(await query(links, b2, false))).toEqual({ 'home/n1': [['lab']] })
    expect(byKey(await query(clusters, b1, false))).toEqual({ home: [1], lab: [0] })
    expect(byKey(await query(clusters, b2, false))).toEqual({ home: [0], lab: [1] })
    // Sending a moment's set again replaces it.
    await backfill([{ blueprint: 'k8s_node', key: 'home/n1', at: b1.toISOString(), relations: { cluster: null } }])
    expect(byKey(await query(links, b1, false))).toEqual({ 'home/n1': [null] })
    await backfill([{ blueprint: 'k8s_node', key: 'home/n1', at: b1.toISOString(), relations: { cluster: 'home' } }])
    expect(byKey(await query(links, b1, false))).toEqual({ 'home/n1': [['home']] })
    // What the hub saw itself, from when it kept links, still stands.
    expect(byKey(await query(nodes, t1))['home/n1']).toEqual([4, ['home']])
    expect(byKey(await query(nodes, t2))['home/n1']).toEqual([8, ['lab']])
    const marked = await hub.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM relation_history WHERE blueprint = 'k8s_node' AND key = 'home/n1' AND backfill AND at > $1`, [since])
    expect(marked.rows[0]!.n).toBe(0)
  })

  it('refuses links it cannot take: after the hub kept links, a relation the blueprint lacks, a target of another kind', async () => {
    const since = await hub.values.since()
    const res = await push('/v1/ingest/history', {
      method: 'POST',
      ...body({
        observations: [
          { blueprint: 'k8s_node', key: 'home/n1', at: new Date(Math.max(since.getTime(), Date.now() - 1000)).toISOString(), relations: { cluster: 'home' } },
          { blueprint: 'k8s_node', key: 'home/n1', at: new Date(since.getTime() - 86_400_000).toISOString(), relations: { nope: 'home' } },
          { blueprint: 'k8s_node', key: 'home/n1', at: new Date(since.getTime() - 86_400_000).toISOString(), relations: { cluster: 'k8s_node:home/n2' } },
        ],
      }),
    })
    expect(res.status).toBe(207)
    const out = await json<BackfillResponse>(res)
    expect(out.kept).toBe(0)
    expect(out.errors.map((e) => e.index)).toEqual([0, 1, 2])
    expect(out.errors[0]!.reason).toContain('when the hub began keeping links')
  })

  it('takes only the blueprints its source is registered for', async () => {
    const res = await machine(() => other)('/v1/ingest/history', { method: 'POST', ...body({ observations: [{ blueprint: 'k8s_cluster', key: 'home', at: new Date(Date.now() - 3_600_000).toISOString(), fields: {} }] }) })
    expect((await json<BackfillResponse>(res)).errors).toHaveLength(1)
  })
})

describe('the history kept', () => {
  it('lets go of what retention keeps no longer, and never changes an answer it can still give', async () => {
    const seen = `SELECT count(*)::int AS n FROM value_history WHERE blueprint = 'k8s_node' AND key = 'home/n1' AND field = 'cpu' AND NOT backfill`
    expect((await hub.db.query<{ n: number }>(seen)).rows[0]!.n).toBe(2)
    // Inside the window every change stays.
    expect(await hub.values.compact()).toBe(0)
    // As if a year had passed, the last change of each day stays: both of n1's changes fell on one day, so its later value stands for the day.
    await hub.values.compact(new Date(Date.now() + 365 * 86_400_000))
    expect((await hub.db.query<{ n: number }>(seen)).rows[0]!.n).toBe(1)
    expect(byKey(await query(nodes, t3))['home/n1']).toEqual([8, ['lab']])
  })

  it('thins only the days that left the fine window since the pass before', async () => {
    const DAY = 86_400_000
    const later = Date.now() + 366 * DAY
    const day = (ms: number) => Math.floor(ms / DAY) * DAY
    const fine = (now: number) => now - 35 * DAY
    const points = (at: number) => [new Date(at + 3_600_000), new Date(at + 7_200_000)]
    // One day thinned by the pass before; one that leaves the window only at the next.
    const thinned = day(fine(Date.now() + 365 * DAY)) - 3 * DAY
    const leaving = day(fine(later)) - DAY / 2
    for (const at of [...points(thinned), ...points(day(leaving))]) {
      await hub.db.query(`INSERT INTO value_history (blueprint, key, field, layer, at, entry) VALUES ('k8s_node', 'home/n1', 'memory_gb', 'pushed', $1, '{"value": 1}')`, [at])
    }
    const count = async (from: number) => (await hub.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM value_history WHERE blueprint = 'k8s_node' AND key = 'home/n1' AND field = 'memory_gb' AND at >= $1 AND at < $2`, [new Date(from), new Date(from + DAY)])).rows[0]!.n
    await hub.values.compact(new Date(later))
    // The day the pass before had thinned is not read again; the one that left the window since is thinned.
    expect(await count(thinned)).toBe(2)
    expect(await count(day(leaving))).toBe(1)
  })

  it('is seeded once with what stood before it began', async () => {
    // An entity written while the history was off stands for one made before the hub kept history.
    await hub.db.tx(async (client) => {
      await client.query(`SET LOCAL orrery.history = 'off'`)
      await client.query(`INSERT INTO entities (blueprint, key, title, owner, pushed, created_at, updated_at) VALUES ('k8s_cluster', 'old', 'old', 'k8s@home', $1, now() - interval '2 days', now() - interval '2 days')`, [JSON.stringify({ title: { value: 'old', source: 'k8s@home', at: new Date(Date.now() - 2 * 86_400_000).toISOString() } })])
    })
    await hub.db.query(`UPDATE settings SET value = to_jsonb(now() - interval '1 day') WHERE key = 'history.since'`)
    const yesterday = new Date(Date.now() - 86_400_000 - 3_600_000)
    const spec: QuerySpec = { sources: [{ blueprint: 'k8s_cluster', clauses: [{ field: '$key', op: 'eq', value: 'old' }] }], columns: ['key', 'title'] }
    expect((await query(spec, yesterday)).rows).toEqual([])
    expect(await hub.values.seed()).toBeGreaterThan(0)
    expect(byKey(await query(spec, yesterday))).toEqual({ old: ['old'] })
    expect(await hub.values.seed()).toBe(0)
  })

  it('moves with a renamed blueprint', async () => {
    expect((await admin('/v1/blueprints/widget', { method: 'PUT', ...body({ title: 'Widget', fields: { size: { type: 'number' } }, relations: { cluster: { target: 'k8s_cluster' } } }) })).status).toBe(200)
    await put('widget', 'w1', { title: 'w1', fields: { size: 2 }, relations: { cluster: 'lab' } })
    const before = await moment()
    await put('widget', 'w1', { title: 'w1', fields: { size: 3 }, relations: { cluster: 'lab' } })
    const res = await admin('/v1/blueprints/widget/rename', { method: 'POST', ...body({ to: 'gadget' }) })
    expect(res.status).toBeLessThan(300)
    const spec: QuerySpec = { sources: [{ blueprint: 'gadget', clauses: [] }], columns: ['key', 'size', 'r:cluster'] }
    expect(byKey(await query(spec, before))).toEqual({ w1: [2, ['lab']] })
    expect(byKey(await query(spec, await moment()))).toEqual({ w1: [3, ['lab']] })
    // The rename itself is no change: nothing was dropped and added again as it moved.
    const links = await hub.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM relation_history WHERE blueprint = 'gadget' AND key = 'w1'`)
    expect(links.rows[0]!.n).toBe(1)
  })
})
