// The past benchmark: an as-of read over a history of about a million points
// (ORY-3004). An estate of a kind of item under groups, whose values moved
// every day for two months, and many wide kinds linked to the items, each of
// whose fields has its own series, as a busy estate's history holds. It
// reads the items, with a path column and an aggregation, and then as many
// wide kinds as a query reads, each now and as they stood a minute ago, and
// samples the hub's heap while it reads. It fails when a read of the past
// grows the heap by more than `BENCH_PAST_HEAP_MB` (64 MB) over what the same
// read now takes: the past is built in Postgres, so the heap grows with what
// the read answers, never with the history behind it.
//
//   LOG_LEVEL=error node --expose-gc bench/past.ts
//
// `BENCH_SCALE` multiplies the history's size. It uses its own
// database, `orrery_bench_past` beside DATABASE_URL's, and empties it.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { loadConfig } from '../src/server/config.ts'
import { createHub } from '../src/server/hub.ts'
import { QUERY_SOURCES_MAX } from '../src/server/queries.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const SCALE = Number(process.env.BENCH_SCALE ?? 1)
const HEAP_MB = Number(process.env.BENCH_PAST_HEAP_MB ?? 64)
const DAYS = 60
const GROUPS = 20
const ITEMS = 2000
/** Other kinds linked to the items: a relation reaches them, and the read needs none of them. */
const KINDS = 30
const PER_KIND = Math.round(330 * SCALE)
/** The fields of each other kind: one series each, for each of its entities. */
const WIDE = 64

async function freshDatabase(): Promise<string> {
  const url = new URL(BASE_URL)
  url.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: url.toString() })
  await admin.connect()
  await admin.query('DROP DATABASE IF EXISTS orrery_bench_past WITH (FORCE)')
  await admin.query('CREATE DATABASE orrery_bench_past')
  await admin.end()
  url.pathname = '/orrery_bench_past'
  return url.toString()
}

async function main(): Promise<void> {
  const config = loadConfig({ DATABASE_URL: await freshDatabase(), DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-bench-')), AUTH_MODE: 'proxy' })
  const hub = await createHub(config, 'bench', { reset: true })
  const call = async (path: string, init?: RequestInit): Promise<unknown> => {
    const res = await hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'admin@example.org', 'x-forwarded-groups': 'Admin' } }, { surface: 'session' })
    const text = await res.text()
    if (!res.ok) throw new Error(`${path}: ${res.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }
  const put = (path: string, body: unknown) => call(path, { method: 'PUT', body: JSON.stringify(body) })

  await put('/v1/blueprints/group', { title: 'Group', fields: { spend: { type: 'number', aggregation: { relation: '<-item:group', fn: 'sum', field: 'cost' } } }, relations: {} })
  await put('/v1/blueprints/item', { title: 'Item', fields: { cost: { type: 'number' }, note: { type: 'string' } }, relations: { group: { target: 'group' } } })
  const wide = Object.fromEntries(Array.from({ length: WIDE }, (_, f) => [`f${f}`, { type: 'number' }]))
  for (let k = 0; k < KINDS; k++) await put(`/v1/blueprints/other_${k}`, { title: `Other ${k}`, fields: wide, relations: { item: { target: 'item' } } })

  const entities: unknown[] = []
  for (let g = 0; g < GROUPS; g++) entities.push({ blueprint: 'group', key: `group-${g}`, title: `Group ${g}` })
  for (let i = 0; i < ITEMS; i++) entities.push({ blueprint: 'item', key: `item-${i}`, title: `Item ${i}`, fields: { cost: i, note: `item ${i}` }, relations: { group: `group-${i % GROUPS}` } })
  for (let k = 0; k < KINDS; k++) for (let o = 0; o < PER_KIND; o++) entities.push({ blueprint: `other_${k}`, key: `o-${o}`, title: `Other ${k}/${o}`, relations: { item: `item-${o % ITEMS}` } })
  await hub.sources.save('bench', { title: 'bench', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: null })
  const source = (await hub.sources.issueToken('source', 'bench', { source: 'bench' })).token
  const machine = async (path: string, body: unknown, method = 'POST') => {
    const res = await hub.app.request(path, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${source}` } }, { surface: 'machine' })
    if (!res.ok) throw new Error(`${path}: ${res.status} ${(await res.text()).slice(0, 300)}`)
    return (await res.json()) as { id: string }
  }
  const run = await machine('/v1/ingest/runs', { mode: 'snapshot', scope: 'bench' })
  for (let i = 0; i < entities.length; i += 1000) await machine(`/v1/ingest/runs/${run.id}/entities`, { entities: entities.slice(i, i + 1000) }, 'PUT')
  await machine(`/v1/ingest/runs/${run.id}/commit`, {})
  await hub.rules.settled()

  // Each item's values moved once a day; each other entity's fields were each set once, so each is a series of its own.
  const started = performance.now()
  await hub.db.query(
    `INSERT INTO value_history (blueprint, key, field, layer, at, entry)
     SELECT e.blueprint, e.key, f.key, 'pushed', now() - make_interval(days => d) - interval '1 hour',
       jsonb_build_object('value', CASE jsonb_typeof(f.value->'value') WHEN 'number' THEN to_jsonb(d) ELSE to_jsonb(f.value->>'value' || ' on ' || d) END, 'source', 'bench')
     FROM entities e CROSS JOIN LATERAL jsonb_each(e.pushed) f CROSS JOIN generate_series(1, ${DAYS}) d
     WHERE e.blueprint = 'item'
     ON CONFLICT DO NOTHING`,
  )
  await hub.db.query(
    `INSERT INTO value_history (blueprint, key, field, layer, at, entry)
     SELECT e.blueprint, e.key, 'f' || f, 'pushed', now() - make_interval(days => 1 + f % ${DAYS}), jsonb_build_object('value', f * 1000 + length(e.key), 'source', 'bench')
     FROM entities e CROSS JOIN generate_series(0, ${WIDE - 1}) f
     WHERE e.blueprint LIKE 'other\\_%'
     ON CONFLICT DO NOTHING`,
  )
  await hub.db.query(`INSERT INTO value_history (blueprint, key, field, layer, at, entry) SELECT blueprint, key, '', 'state', now() - interval '${DAYS + 2} days', '"active"' FROM entities ON CONFLICT DO NOTHING`)
  await hub.db.query(`INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present) SELECT blueprint, key, relation, layer, source, target_blueprint, target_key, now() - interval '${DAYS + 2} days', true FROM relations ON CONFLICT DO NOTHING`)
  await hub.db.query(`UPDATE settings SET value = to_jsonb(now() - interval '${DAYS + 3} days') WHERE key = 'history.since'`)
  await hub.db.query('ANALYZE value_history')
  await hub.db.query('ANALYZE relation_history')
  const points = (await hub.db.query<{ n: number }>('SELECT count(*)::int AS n FROM value_history')).rows[0]!.n
  process.stdout.write(`history: ${points.toLocaleString('en-US')} points over ${(entities.length).toLocaleString('en-US')} entities, written in ${Math.round(performance.now() - started)} ms\n`)

  const gc = (globalThis as { gc?: () => void }).gc
  const asOf = new Date(Date.now() - 60_000).toISOString()
  type Answer = { rows: { values: unknown[] }[] }
  // A read heaps what it answers and a page of the past, never the history: measured from what the heap held before it.
  const measured = async (what: string, spec: unknown, live = false): Promise<{ answer: Answer; grew: number }> => {
    gc?.()
    const before = process.memoryUsage().heapUsed
    let peak = before
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().heapUsed)
    }, 5)
    const at = performance.now()
    const answer = (await call(live ? '/v1/query' : `/v1/query?asOf=${asOf}`, { method: 'POST', body: JSON.stringify(spec) })) as Answer
    const ms = Math.round(performance.now() - at)
    clearInterval(sampler)
    peak = Math.max(peak, process.memoryUsage().heapUsed)
    const grew = Math.round((peak - before) / 1_048_576)
    process.stdout.write(`${what}: ${answer.rows.length} rows in ${ms} ms, heap grew ${grew} MB at most\n`)
    return { answer, grew }
  }
  const itemsSpec = { sources: [{ blueprint: 'item', clauses: [] }], columns: ['title', 'r:group', 'r:group@spend', 'cost'] }
  const itemsLive = await measured('items now', itemsSpec, true)
  const items = await measured('items as of a minute ago', itemsSpec)
  // As many wide kinds as one query reads: two thirds of the history.
  const others = Array.from({ length: Math.min(KINDS, QUERY_SOURCES_MAX) }, (_, k) => ({ blueprint: `other_${k}`, clauses: [] }))
  const wideSpec = { sources: others, columns: ['title', 'f0', 'r:item'] }
  const wideLive = await measured('the wide kinds now', wideSpec, true)
  const allWide = await measured('the wide kinds as of a minute ago', wideSpec)
  await hub.close()
  const problems: string[] = []
  if (items.answer.rows.length !== ITEMS) problems.push(`the items read answered ${items.answer.rows.length} rows, not ${ITEMS}`)
  // Each item cost 1 the day before, so each group's sum then is its share of the items.
  const spends = new Set(items.answer.rows.map((r) => JSON.stringify(r.values[2])))
  if (spends.size !== 1 || !spends.has(JSON.stringify([ITEMS / GROUPS]))) problems.push(`the groups' spend read ${[...spends].join(', ')}, not ${ITEMS / GROUPS}`)
  if (allWide.answer.rows.length !== others.length * PER_KIND) problems.push(`the wide read answered ${allWide.answer.rows.length} rows, not ${others.length * PER_KIND}`)
  for (const [what, past, live] of [['items', items, itemsLive], ['wide', allWide, wideLive]] as const) {
    if (past.grew > live.grew + HEAP_MB) problems.push(`the ${what} read of the past grew the heap by ${past.grew} MB, over the ${live.grew} MB the same read now takes and ${HEAP_MB} MB more`)
  }
  for (const p of problems) process.stderr.write(`${p}\n`)
  if (problems.length) process.exit(1)
}

await main()
