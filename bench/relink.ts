// What the hourly net costs on the copy of a hub in use (see bench/copy.ts):
// one full look at every link, when nothing needs a change. The copy is
// cloned, brought to this release, derived, and linked until nothing moves;
// then the full look runs three times. Prints one JSON line last: the middle
// run's time as `value`, and for each run its milliseconds and the rows
// Postgres read for it.
//
//   LOG_LEVEL=error node bench/relink.ts
//
// BENCH_KEEP=1 leaves the clone, and takes up one already there.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { loadConfig } from '../src/server/config.ts'
import { createHub } from '../src/server/hub.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const COPY = process.env.BENCH_COPY ?? 'orrery_copy'
const WORK = 'orrery_relink_bench'
const KEEP = process.env.BENCH_KEEP === '1'
const RUNS = 3

const url = new URL(BASE_URL)
url.pathname = `/${WORK}`

const admin = new pg.Client({ connectionString: BASE_URL })
await admin.connect()
const copy = await admin.query<{ taken: string | null }>(`SELECT shobj_description(oid, 'pg_database') AS taken FROM pg_database WHERE datname = $1`, [COPY])
if (!copy.rowCount) throw new Error(`no copy: restore one into the database "${COPY}" first`)
const taken = /taken (\S+)/.exec(copy.rows[0]!.taken ?? '')?.[1]
const copyDays = taken ? Math.floor((Date.now() - Date.parse(taken)) / 86_400_000) : -1
const there = !!(await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [WORK])).rowCount
if (!there || !KEEP) {
  await admin.query(`DROP DATABASE IF EXISTS ${WORK} WITH (FORCE)`)
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, [COPY])
  await admin.query(`CREATE DATABASE ${WORK} TEMPLATE ${COPY}`)
}

const hub = await createHub(loadConfig({ DATABASE_URL: url.toString(), DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-relink-')), AUTH_MODE: 'proxy' }), 'bench')

/** Every row and index entry Postgres has read in this database. A backend reports what it read within a second of going idle. */
const readSoFar = async (): Promise<number> => {
  await sleep(2500)
  const res = await admin.query<{ n: string }>('SELECT (tup_returned + tup_fetched)::text AS n FROM pg_stat_database WHERE datname = $1', [WORK])
  return Number(res.rows[0]!.n)
}
const links = async (): Promise<string> =>
  (await hub.db.query<{ n: string }>(`SELECT count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(chr(31), blueprint, key, relation, layer, source, target_blueprint, target_key), 0)), 0) AS n FROM relations`)).rows[0]!.n

await hub.deriver.backfill()
for (let i = 0; i < 6; i++) {
  while (await hub.deriver.depth()) await hub.deriver.drain({ relink: false })
  const before = await links()
  await hub.rules.evaluateAll()
  if ((await links()) === before && !(await hub.deriver.depth())) break
}

const runs: { ms: number; rowsRead: number }[] = []
for (let i = 0; i < RUNS; i++) {
  const from = await readSoFar()
  const started = performance.now()
  await hub.rules.evaluateAll()
  const ms = Math.round(performance.now() - started)
  runs.push({ ms, rowsRead: (await readSoFar()) - from })
  console.error(JSON.stringify(runs.at(-1)))
}
const held = Number((await hub.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM relations WHERE layer IN ('rule', 'inherited')`)).rows[0]!.n)
await hub.close()
if (!KEEP) await admin.query(`DROP DATABASE IF EXISTS ${WORK} WITH (FORCE)`)
await admin.end()
const middle = [...runs].sort((a, b) => a.ms - b.ms)[Math.floor(RUNS / 2)]!
console.log(JSON.stringify({ name: 'relink', value: middle.ms, unit: 'ms', metrics: middle, runs, links: held, copyDays }))
