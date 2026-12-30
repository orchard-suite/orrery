// The history benchmark: one kind of record that happened, a million of them,
// each linked five ways, kept for two years by `lifecycle.expire` on a date
// field of its own. A few of the things they point at hold a hundred thousand
// each. It times what a hub in use does with such a kind: the grid of one
// group's records newest first, the page of the largest group, one expiry
// pass, the records grouped by what they point at (a month's, then all), one
// findings pass, and one new record written and settled. It fails when a
// grouped answer is wrong or takes over five seconds. Prints one
// line a step and one JSON line last, each step's milliseconds in `metrics`.
//
//   LOG_LEVEL=error node bench/history.ts
//
// BENCH_RECORDS sets how many records (a million). The records and their links
// are written straight into the tables, as a hub that took them over months
// holds them; everything else goes through the API. It uses its own database,
// `orrery_bench_history` beside DATABASE_URL's, and empties it.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { loadConfig } from '../src/server/config.ts'
import { createHub } from '../src/server/hub.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const RECORDS = Number(process.env.BENCH_RECORDS ?? 1_000_000)
const CONTACTS = 20_000
const ACCOUNTS = 4_000
const CLIENTS = 40
const PEOPLE = 200
const CALLS = 20_000
/** Of every ten accounts, these many belong to the three largest clients, one each: 30% of the records, a tenth each. */
const LARGE = 3
/** Records older than the kind keeps, for one expiry pass to find. */
const EXPIRED = 100
const DAY = 86_400_000
/** The longest a grouped answer over every record may take. */
const GROUPED_LIMIT_MS = 5_000

async function freshDatabase(): Promise<string> {
  const url = new URL(BASE_URL)
  url.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: url.toString() })
  await admin.connect()
  await admin.query('DROP DATABASE IF EXISTS orrery_bench_history WITH (FORCE)')
  await admin.query('CREATE DATABASE orrery_bench_history')
  // A container's shared memory is too small for a parallel plan over a million rows: every statement runs alone.
  await admin.query('ALTER DATABASE orrery_bench_history SET max_parallel_workers_per_gather = 0')
  await admin.end()
  url.pathname = '/orrery_bench_history'
  return url.toString()
}

/** The client an account belongs to: the three largest take three in ten accounts, the rest share the others. */
const clientOf = (account: number) => (account % 10 < LARGE ? account % 10 : LARGE + (account % (CLIENTS - LARGE)))

const metrics: Record<string, number> = {}

async function time<T>(name: string, run: () => Promise<T>): Promise<T> {
  const at = performance.now()
  const out = await run()
  const ms = Math.round(performance.now() - at)
  metrics[name] = ms
  process.stdout.write(`${name}: ${ms} ms\n`)
  return out
}

async function main(): Promise<void> {
  const config = loadConfig({ DATABASE_URL: await freshDatabase(), DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-bench-')), AUTH_MODE: 'none' })
  const hub = await createHub(config, 'bench', { reset: true })
  const session = async (path: string, init?: RequestInit): Promise<unknown> => {
    const res = await hub.app.request(path, { ...init, headers: { 'content-type': 'application/json' } }, { surface: 'session' })
    const text = await res.text()
    if (!res.ok) throw new Error(`${path}: ${res.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }
  const put = (path: string, body: unknown) => session(path, { method: 'PUT', body: JSON.stringify(body) })
  const counted = (from: string) => ({ type: 'number', aggregation: { relation: `<-record:${from}`, fn: 'count' } })

  await put('/v1/blueprints/client', { title: 'Client', fields: { records: counted('client') }, relations: {} })
  await put('/v1/blueprints/account', { title: 'Account', fields: { records: counted('account') }, relations: { client: { target: 'client' } } })
  await put('/v1/blueprints/contact', { title: 'Contact', fields: {}, relations: { account: { target: 'account' } } })
  await put('/v1/blueprints/person', { title: 'Person', fields: {}, relations: {} })
  await put('/v1/blueprints/call', { title: 'Call', fields: {}, relations: { contact: { target: 'contact' } } })
  await put('/v1/blueprints/record', {
    title: 'Record',
    fields: { received_at: { type: 'datetime' }, open: { type: 'boolean' }, subject: { type: 'string' } },
    relations: { contact: { target: 'contact' }, account: { target: 'account' }, client: { target: 'client' }, person: { target: 'person' }, call: { target: 'call' } },
    lifecycle: { expire: { after: '730d', field: 'received_at' } },
  })

  await hub.sources.save('bench', { title: 'bench', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: null })
  const token = (await hub.sources.issueToken('source', 'bench', { source: 'bench' })).token
  const machine = async (path: string, body: unknown, method = 'POST') => {
    const res = await hub.app.request(path, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } }, { surface: 'machine' })
    if (!res.ok) throw new Error(`${path}: ${res.status} ${(await res.text()).slice(0, 300)}`)
    return (await res.json()) as { id: string }
  }
  const others: unknown[] = []
  for (let c = 0; c < CLIENTS; c++) others.push({ blueprint: 'client', key: `client-${c}`, title: `Client ${c}` })
  for (let a = 0; a < ACCOUNTS; a++) others.push({ blueprint: 'account', key: `account-${a}`, title: `Account ${a}`, relations: { client: `client-${clientOf(a)}` } })
  for (let c = 0; c < CONTACTS; c++) others.push({ blueprint: 'contact', key: `contact-${c}`, title: `Contact ${c}`, relations: { account: `account-${c % ACCOUNTS}` } })
  for (let p = 0; p < PEOPLE; p++) others.push({ blueprint: 'person', key: `person-${p}`, title: `Person ${p}` })
  for (let c = 0; c < CALLS; c++) others.push({ blueprint: 'call', key: `call-${c}`, title: `Call ${c}`, relations: { contact: `contact-${c % CONTACTS}` } })
  const run = await machine('/v1/ingest/runs', { mode: 'snapshot', scope: 'others' })
  for (let i = 0; i < others.length; i += 1000) await machine(`/v1/ingest/runs/${run.id}/entities`, { entities: others.slice(i, i + 1000) }, 'PUT')
  await machine(`/v1/ingest/runs/${run.id}/commit`, {})
  await hub.rules.settled()

  // The records, as a pusher left them: record i writes to contact i mod CONTACTS, and so to that contact's account and
  // client; received over the last 729 days, but for EXPIRED that are three years old.
  const now = Date.now()
  await time('seed.records', async () => {
    const client = await hub.db.pool.connect()
    try {
      await client.query(`SET orrery.history = 'off'`)
      const at = new Date(now).toISOString()
      const chunk = 100_000
      for (let from = 0; from < RECORDS; from += chunk) {
        const to = Math.min(RECORDS, from + chunk) - 1
        await client.query(
          `INSERT INTO entities (blueprint, key, title, owner, scope, pushed, created_at, updated_at, last_seen_at)
           SELECT 'record', 'record-' || i, 'Record ' || i, 'bench', 'records',
             jsonb_build_object(
               'received_at', jsonb_build_object('value', to_char((to_timestamp($3 / 1000.0) - make_interval(secs => CASE WHEN i < $4 THEN 1095 * 86400 ELSE (i * 62.9) % (729 * 86400) END)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'source', 'bench', 'at', $5::text),
               'open', jsonb_build_object('value', i % 7 = 0, 'source', 'bench', 'at', $5::text),
               'subject', jsonb_build_object('value', 'Subject ' || (i % 5000), 'source', 'bench', 'at', $5::text)),
             now(), now(), now()
           FROM generate_series($1::int, $2::int) AS i`,
          [from, to, now, EXPIRED, at],
        )
        const link = (relation: string, target: string, of: string) =>
          client.query(
            `INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key)
             SELECT 'record', 'record-' || i, $3, 'pushed', 'bench', $4, $4 || '-' || (${of}) FROM generate_series($1::int, $2::int) AS i`,
            [from, to, relation, target],
          )
        await link('contact', 'contact', `i % ${CONTACTS}`)
        await link('account', 'account', `(i % ${CONTACTS}) % ${ACCOUNTS}`)
        await link('client', 'client', `CASE WHEN ((i % ${CONTACTS}) % ${ACCOUNTS}) % 10 < ${LARGE} THEN ((i % ${CONTACTS}) % ${ACCOUNTS}) % 10 ELSE ${LARGE} + ((i % ${CONTACTS}) % ${ACCOUNTS}) % ${CLIENTS - LARGE} END`)
        await link('person', 'person', `i % ${PEOPLE}`)
        await link('call', 'call', `i % ${CALLS}`)
      }
      await client.query('ANALYZE entities')
      await client.query('ANALYZE relations')
    } finally {
      client.release()
    }
  })
  await time('derive.all', () => hub.deriver.backfill())
  while (await hub.deriver.depth()) await hub.deriver.drain()
  await hub.db.query('ANALYZE derived')

  const account = `account-${LARGE}`
  const filter = encodeURIComponent(JSON.stringify({ relation: 'account', target: `account:${account}` }))
  const grid = `/v1/entities?blueprint=record&filter=${filter}&sort=-received_at&limit=50&distribution=later`
  const first = (await time('grid.account', () => session(grid))) as { total: number }
  process.stdout.write(`  ${first.total} records of ${account}\n`)
  await time('grid.account.other', () => session(grid.replace(account, `account-${LARGE + 10}`)))
  const big = (await time('entity.client', () => session('/v1/entities/client/client-0'))) as { fields: { records: number } }
  process.stdout.write(`  client-0 counts ${big.fields.records} records\n`)
  const expired = await time('expire.pass', () => hub.runs.expireAged())
  process.stdout.write(`  ${expired} expired\n`)
  await time('expire.again', () => hub.runs.expireAged())
  while (await hub.deriver.depth()) await hub.deriver.drain()
  const findings = hub.findings as unknown as { work(): Promise<unknown[]> }
  // Grouped by what the records point at: every match counted and every account shown, whatever the records number.
  const grouped = async (name: string, clauses: unknown[]) => {
    const spec = { sources: [{ blueprint: 'record', clauses }], columns: ['r:account@$key', 'received_at'], view: { group: ['r:account@$key'], totals: { received_at: 'max' } } }
    const answer = (await time(name, () => session('/v1/query?shaped=true', { method: 'POST', body: JSON.stringify(spec) }))) as { kept: number; truncated: boolean; groups: { value: string | null; count: number; totals: Record<string, string> }[] }
    const within = clauses.length ? `AND (e.pushed->'received_at'->>'value')::timestamptz >= now() - interval '30 days'` : ''
    const { rows } = await hub.db.query<{ account: string; n: number; newest: string }>(`SELECT r.target_key AS account, count(*)::int AS n, max(e.pushed->'received_at'->>'value') AS newest FROM entities e JOIN relations r ON r.blueprint = e.blueprint AND r.key = e.key AND r.relation = 'account' WHERE e.blueprint = 'record' AND e.state <> 'deleted' ${within} GROUP BY 1`)
    const truth = new Map(rows.map((r) => [r.account, r]))
    // A record may leave the span between the answer and the check, so a span is held to one record a group.
    const slack = clauses.length ? 1 : 0
    const wrong = answer.groups.filter((g) => Math.abs((truth.get(g.value ?? '')?.n ?? 0) - g.count) > slack || truth.get(g.value ?? '')?.newest !== g.totals.received_at)
    if (answer.truncated || answer.groups.length !== truth.size || wrong.length) throw new Error(`${name}: ${answer.groups.length} groups of ${truth.size}, ${wrong.length} wrong${answer.truncated ? ', cut short' : ''}`)
    process.stdout.write(`  ${answer.kept} records in ${answer.groups.length} groups\n`)
    if (metrics[name]! > GROUPED_LIMIT_MS) throw new Error(`${name} took ${metrics[name]} ms, over ${GROUPED_LIMIT_MS}`)
  }
  await grouped('grouped.month', [{ field: 'received_at', op: 'within', value: '30d' }])
  await grouped('grouped.all', [])
  const found = await time('findings.pass', () => findings.work())
  process.stdout.write(`  ${found.length} findings\n`)
  // One record arrives for the largest client, one at a time, as mail does: written, then derived until the queue is empty.
  await time('new.write', () => machine('/v1/ingest/entities/record/record-new', { title: 'Record new', fields: { received_at: new Date().toISOString(), open: true, subject: 'New' }, relations: { contact: 'contact-0', account: 'account-0', client: 'client-0', person: 'person-0', call: 'call-0' } }, 'PUT'))
  await time('new.settle', async () => {
    while (await hub.deriver.depth()) await hub.deriver.drain()
  })
  const after = (await session('/v1/entities/client/client-0')) as { fields: { records: number } }
  process.stdout.write(`  client-0 counts ${after.fields.records} records\n`)
  const reads = await hub.db.query<{ n: number }>(`SELECT coalesce(cardinality(reads), 0) AS n FROM derived WHERE blueprint = 'client' AND key = 'client-0'`)
  metrics['client.reads'] = reads.rows[0]?.n ?? 0
  process.stdout.write(`client.reads: ${metrics['client.reads']} ids\n`)
  await hub.close()
  process.stdout.write(`${JSON.stringify({ records: RECORDS, metrics })}\n`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
