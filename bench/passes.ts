// What the re-link passes cost on the copy of a hub in use (see
// bench/copy.ts), over moves that hub saw. The copy is cloned, brought to
// this release, derived, and linked until nothing moves. Then stretches of
// the history it keeps, taken evenly from its last day, are each put back as
// one write: every value, state, and link that moved in the stretch goes to
// what it was before. After each, the hub links and derives until nothing is
// left to do, as it does behind a commit. Last, a value no link reads moves,
// and one pass follows it.
//
// Prints one JSON line last: `value` is the time in re-link passes over
// every stretch, in milliseconds, without what a pass derives itself;
// `deriveMs` is all the deriving they led to, inside a pass and after it;
// `still` is the pass that finds nothing, with the rows Postgres read for it.
//
//   LOG_LEVEL=error node --expose-gc bench/passes.ts
//
// PASSES_STRETCHES (60) is how many stretches, PASSES_SECONDS (30) how long
// each is. PASSES_PREPARE is SQL run on the clone before the hub starts, for
// a release older than the copy's schema. PASSES_HISTORY names the database
// the history is read from, where BENCH_COPY names a copy that holds none, to
// clone less. BENCH_KEEP=1 leaves the clone.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { loadConfig } from '../src/server/config.ts'
import { createHub } from '../src/server/hub.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const COPY = process.env.BENCH_COPY ?? 'orrery_copy'
const HISTORY = process.env.PASSES_HISTORY ?? COPY
const WORK = process.env.PASSES_DATABASE ?? 'orrery_passes_bench'
const STRETCHES = Number(process.env.PASSES_STRETCHES ?? 60)
const SECONDS = Number(process.env.PASSES_SECONDS ?? 30)

const url = new URL(BASE_URL)
url.pathname = `/${WORK}`
const admin = new pg.Client({ connectionString: BASE_URL })
await admin.connect()
const copy = await admin.query<{ taken: string | null }>(`SELECT shobj_description(oid, 'pg_database') AS taken FROM pg_database WHERE datname = $1`, [COPY])
if (!copy.rowCount) throw new Error(`no copy: restore one into the database "${COPY}" first`)
const taken = /taken (\S+)/.exec(copy.rows[0]!.taken ?? '')?.[1]
const copyDays = taken ? Math.floor((Date.now() - Date.parse(taken)) / 86_400_000) : -1
await admin.query(`DROP DATABASE IF EXISTS ${WORK} WITH (FORCE)`)
await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, [COPY])
await admin.query(`CREATE DATABASE ${WORK} TEMPLATE ${COPY}`)
if (process.env.PASSES_PREPARE) {
  const prepare = new pg.Client({ connectionString: url.toString() })
  await prepare.connect()
  await prepare.query(process.env.PASSES_PREPARE)
  await prepare.end()
}

// Serving only, so nothing of the hub's own runs beside what is measured: the passes and the deriving are asked for here.
const hub = await createHub(loadConfig({ DATABASE_URL: url.toString(), DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-passes-')), AUTH_MODE: 'proxy', ROLE: 'api' }), 'bench')

/** Where the time went. A pass that derives holds that time apart. */
const spent = { link: 0, inside: 0, drain: 0, passes: 0 }
const rules = hub.rules as unknown as { relink: () => Promise<void> }
const relink = rules.relink.bind(hub.rules)
let linking = false
rules.relink = async () => {
  const began = performance.now()
  linking = true
  try {
    await relink()
  } finally {
    linking = false
    spent.link += performance.now() - began
    spent.passes++
  }
}
const deriver = hub.deriver as unknown as { drainOnce: (budgetMs: number, relink: boolean) => Promise<number> }
const inline = hub.deriver.inline.bind(hub.deriver)
hub.deriver.inline = async (...args) => {
  const began = performance.now()
  await inline(...args)
  if (linking) spent.inside += performance.now() - began
}
const drainOnce = deriver.drainOnce.bind(hub.deriver)
deriver.drainOnce = async (...args) => {
  const began = performance.now()
  try {
    return await drainOnce(...args)
  } finally {
    spent.drain += performance.now() - began
  }
}

/** Links and derives until nothing is left. */
async function settle(): Promise<void> {
  await hub.rules.evaluateMoved()
  for (let i = 0; i < 40; i++) {
    if (!(await hub.deriver.depth())) return
    await hub.deriver.drain()
    await hub.rules.settled()
  }
}

await hub.deriver.backfill()
await hub.rules.evaluateAll()
await settle()
await hub.rules.evaluateAll()
await settle()

// Read from the copy itself: putting a stretch back writes history of its own.
const copied = new pg.Client({ connectionString: Object.assign(new URL(BASE_URL), { pathname: `/${HISTORY}` }).toString() })
await copied.connect()
interface Value { blueprint: string; key: string; field: string; layer: string; entry: unknown }
interface Link { blueprint: string; key: string; relation: string; layer: string; source: string; target_blueprint: string; target_key: string; present: boolean }
const stretches: { values: Value[]; links: Link[] }[] = []
const last = (await copied.query<{ at: Date }>('SELECT max(at) AS at FROM value_history WHERE NOT backfill')).rows[0]!.at
const until = new Date(taken ?? last)
for (let i = 0; i < STRETCHES; i++) {
  const to = new Date(until.getTime() - (i * 86_400_000) / STRETCHES)
  const from = new Date(to.getTime() - SECONDS * 1000)
  const values = await copied.query<Value>(
    `SELECT h.blueprint, h.key, h.field, h.layer, (SELECT p.entry FROM value_history p WHERE p.blueprint = h.blueprint AND p.key = h.key AND p.field = h.field AND p.layer = h.layer AND p.at < $1 ORDER BY p.at DESC LIMIT 1) AS entry
     FROM (SELECT DISTINCT blueprint, key, field, layer FROM value_history WHERE at >= $1 AND at < $2 AND NOT backfill) h ORDER BY 1, 2, 3, 4`,
    [from, to],
  )
  const links = await copied.query<Link>(
    `SELECT DISTINCT ON (blueprint, key, relation, layer, source, target_blueprint, target_key) blueprint, key, relation, layer, source, target_blueprint, target_key, NOT present AS present
     FROM relation_history WHERE at >= $1 AND at < $2 AND layer NOT IN ('rule', 'inherited') ORDER BY blueprint, key, relation, layer, source, target_blueprint, target_key, at`,
    [from, to],
  )
  stretches.push({ values: values.rows, links: links.rows })
}
// The kinds written most in that day: where a value no link reads moves, below.
const busiest = (await copied.query<{ blueprint: string }>(`SELECT blueprint FROM value_history WHERE at > $1::timestamptz - interval '1 day' GROUP BY blueprint ORDER BY count(*) DESC LIMIT 5`, [until])).rows.map((r) => r.blueprint)
await copied.end()

/** Puts one stretch back in one transaction, and tells the hub of it as a commit does. */
async function putBack({ values, links }: (typeof stretches)[number]): Promise<void> {
  const refs = new Map<string, { blueprint: string; key: string }>()
  const at = new Date()
  await hub.db.tx(async (client) => {
    for (const layer of ['pushed', 'ui', 'override', 'git']) {
      const of = values.filter((v) => v.layer === layer)
      if (!of.length) continue
      await client.query(
        `UPDATE entities e SET ${layer} = (e.${layer} - v.gone) || v.back, updated_at = $6
         FROM (SELECT blueprint, key, array_agg(field) FILTER (WHERE entry IS NULL) AS gone, coalesce(jsonb_object_agg(field, entry::jsonb) FILTER (WHERE entry IS NOT NULL), '{}') AS back
               FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS u(blueprint, key, field, entry) GROUP BY 1, 2) v0
         CROSS JOIN LATERAL (SELECT coalesce(v0.gone, '{}'::text[]) AS gone, v0.back) v
         WHERE e.blueprint = v0.blueprint AND e.key = v0.key AND e.state <> $5`,
        [of.map((v) => v.blueprint), of.map((v) => v.key), of.map((v) => v.field), of.map((v) => (v.entry === null ? null : JSON.stringify(v.entry))), 'deleted', at],
      )
    }
    const states = values.filter((v) => v.layer === 'state')
    if (states.length)
      await client.query(
        `UPDATE entities e SET state = v.state, deleted_at = CASE WHEN v.state = 'deleted' THEN $4::timestamptz END, updated_at = $4
         FROM unnest($1::text[], $2::text[], $3::text[]) AS v(blueprint, key, state) WHERE e.blueprint = v.blueprint AND e.key = v.key AND e.state <> v.state`,
        [states.map((v) => v.blueprint), states.map((v) => v.key), states.map((v) => (typeof v.entry === 'string' ? v.entry : 'deleted')), at],
      )
    const cols = (list: Link[]) => [list.map((l) => l.blueprint), list.map((l) => l.key), list.map((l) => l.relation), list.map((l) => l.layer), list.map((l) => l.source), list.map((l) => l.target_blueprint), list.map((l) => l.target_key)]
    const seven = 'unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) AS v(blueprint, key, relation, layer, source, target_blueprint, target_key)'
    const gone = links.filter((l) => !l.present)
    const back = links.filter((l) => l.present)
    if (gone.length) await client.query(`DELETE FROM relations r USING ${seven} WHERE (r.blueprint, r.key, r.relation, r.layer, r.source, r.target_blueprint, r.target_key) = (v.blueprint, v.key, v.relation, v.layer, v.source, v.target_blueprint, v.target_key)`, cols(gone))
    if (back.length) await client.query(`INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key) SELECT * FROM ${seven} ON CONFLICT DO NOTHING`, cols(back))
    for (const v of values) refs.set(`${v.blueprint}:${v.key}`, { blueprint: v.blueprint, key: v.key })
    for (const l of links) for (const r of [{ blueprint: l.blueprint, key: l.key }, { blueprint: l.target_blueprint, key: l.target_key }]) refs.set(`${r.blueprint}:${r.key}`, r)
    await hub.deriver.enqueue(client, [...refs.values()])
    await hub.deriver.enqueueReaders(client, states.map((v) => ({ blueprint: v.blueprint, key: v.key })))
  })
  for (const blueprint of new Set([...refs.values()].map((r) => r.blueprint))) hub.events.emit({ type: 'entity', blueprint, key: '' })
}

const zero = () => Object.assign(spent, { link: 0, inside: 0, drain: 0, passes: 0 })
const all: { points: number; linkMs: number; deriveMs: number; passes: number }[] = []
for (const [i, stretch] of stretches.entries()) {
  zero()
  await putBack(stretch)
  await settle()
  all.push({ points: stretch.values.length + stretch.links.length, linkMs: Math.round(spent.link - spent.inside), deriveMs: Math.round(spent.inside + spent.drain), passes: spent.passes })
  console.error(JSON.stringify({ stretch: i, ...all.at(-1) }))
}

/** Every row and index entry Postgres has read in this database. A backend that goes idle may hold what it read for ten seconds before it says so. */
const readSoFar = async (): Promise<number> => {
  await sleep(11_000)
  return Number((await admin.query<{ n: string }>('SELECT (tup_returned + tup_fetched)::text AS n FROM pg_stat_database WHERE datname = $1', [WORK])).rows[0]!.n)
}
// Postgres vacuums and measures what the stretches wrote on its own time, and reads whole tables for it: that is not a pass's reading.
const tables = await hub.db.query<{ name: string }>(`SELECT quote_ident(relname) AS name FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace`)
for (const { name } of tables.rows) await hub.db.query(`ALTER TABLE ${name} SET (autovacuum_enabled = false, toast.autovacuum_enabled = false)`)
while (Number((await admin.query<{ n: string }>(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'autovacuum worker'`, [WORK])).rows[0]!.n)) await sleep(500)
// A value under a name no blueprint defines: no link and no worked-out value reads it.
const still: { ms: number; rowsRead: number }[] = []
for (const blueprint of busiest) {
  const { key } = (await hub.db.query<{ key: string }>(`SELECT key FROM entities WHERE blueprint = $1 AND state = 'active' ORDER BY key LIMIT 1`, [blueprint])).rows[0] ?? { key: '' }
  await putBack({ values: [{ blueprint, key, field: 'bench_unread', layer: 'pushed', entry: { value: 'moved', source: 'bench' } }], links: [] })
  while (await hub.deriver.depth()) await hub.deriver.drain({ relink: false })
  const from = await readSoFar()
  zero()
  await hub.rules.evaluateMoved()
  const ms = Math.round((spent.link - spent.inside) * 10) / 10
  still.push({ ms, rowsRead: (await readSoFar()) - from })
}

// The net says whether the passes left any link other than it should be.
const links = async () => (await hub.db.query<{ n: string }>(`SELECT count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(chr(31), blueprint, key, relation, layer, source, target_blueprint, target_key), 0)), 0) AS n FROM relations`)).rows[0]!.n
const left = await links()
await hub.rules.evaluateAll()
const right = (await links()) === left
globalThis.gc?.()
const heapMb = Math.round(process.memoryUsage().heapUsed / 1_048_576)
await hub.close()
if (process.env.BENCH_KEEP !== '1') await admin.query(`DROP DATABASE IF EXISTS ${WORK} WITH (FORCE)`)
await admin.end()
const sum = (of: 'linkMs' | 'deriveMs' | 'passes' | 'points') => all.reduce((n, s) => n + s[of], 0)
console.log(JSON.stringify({ name: 'passes', value: sum('linkMs'), unit: 'ms', deriveMs: sum('deriveMs'), passes: sum('passes'), points: sum('points'), stretches: all.length, still, everyLinkRight: right, links: left, heapMb, copyDays }))
