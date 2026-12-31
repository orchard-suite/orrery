// The as-of timing benchmark (ORY-3004, ORY-3005). An estate the size of a
// busy hub: 68 kinds and about 68,500 entities, one kind of group under
// programs and environments whose cost adds up the resources under it, and
// many other kinds linked to the rest that a read of the groups never needs.
// Its history began a day ago, as a hub's does when it first keeps one, with
// every older value seeded at the moment it was set. It reads one program's
// groups, grouped by environment with their cost summed, as they stood two
// days ago (so carried back), one entity of another kind by its key, and a
// report's worth of such reads at one moment. A read builds only what it
// reaches, so each takes a small part of what building the estate would: it
// fails when the program's read takes over `BENCH_ASOF_MS` (4 seconds), the
// read by key over `BENCH_ASOF_KEY_MS` (1 second), the report's reads over
// `BENCH_ASOF_REPORT_MS` (6 seconds), or an answer differs from the catalog
// as it is where nothing it reads moved since. `make check` runs it.
//
//   LOG_LEVEL=error node bench/asof.ts
//
// `BENCH_SCALE` multiplies the estate. Each run makes a database of its own,
// `orrery_bench_asof_<pid>` beside DATABASE_URL's, and drops it at the end, so
// two checks on one server never touch each other's.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { loadConfig } from '../src/server/config.ts'
import { createHub } from '../src/server/hub.ts'
import type { QuerySpec } from '../src/shared/api.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const DATABASE = `orrery_bench_asof_${process.pid}`
const SCALE = Number(process.env.BENCH_SCALE ?? 1)
const BUDGET_MS = Number(process.env.BENCH_ASOF_MS ?? 4_000)
const KEY_BUDGET_MS = Number(process.env.BENCH_ASOF_KEY_MS ?? 1_000)
const REPORT_BUDGET_MS = Number(process.env.BENCH_ASOF_REPORT_MS ?? 6_000)
const n = (count: number) => Math.max(1, Math.round(count * SCALE))
const PROGRAMS = n(40)
const ENVIRONMENTS = 6
const SUBSCRIPTIONS = n(60)
const GROUPS = n(3000)
const RESOURCES = n(24_000)
const TEAMS = n(60)
const PEOPLE = n(1500)
/** The other kinds: linked to resources, people, or programs, and read by nothing the groups read. */
const KINDS = 61
const PER_KIND = n(650)
const WIDE = 12
const DAY = 86_400_000

const databaseUrl = (name: string): string => {
  const url = new URL(BASE_URL)
  url.pathname = `/${name}`
  return url.toString()
}

async function onServer(sql: string): Promise<void> {
  const admin = new pg.Client({ connectionString: databaseUrl('postgres') })
  await admin.connect()
  await admin.query(sql)
  await admin.end()
}

/** Runs the reads, and answers with everything wrong with them. */
async function main(): Promise<string[]> {
  const config = loadConfig({ DATABASE_URL: databaseUrl(DATABASE), DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-bench-')), AUTH_MODE: 'proxy' })
  const hub = await createHub(config, 'bench', { reset: true })
  const call = async (path: string, init?: RequestInit): Promise<unknown> => {
    const res = await hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'admin@example.org', 'x-forwarded-groups': 'Admin' } }, { surface: 'session' })
    const text = await res.text()
    if (!res.ok) throw new Error(`${path}: ${res.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }
  const put = (path: string, body: unknown) => call(path, { method: 'PUT', body: JSON.stringify(body) })

  const health = { type: 'enum', values: ['green', 'amber', 'red', 'grey'] }
  const targets = ['resource', 'person', 'program'] as const
  // What links to a resource, a person, or a program is counted on it, as an estate counts what hangs off a thing: so a read of groups reaches every kind.
  const counted = (target: string) => Object.fromEntries(Array.from({ length: KINDS }, (_, k) => k).filter((k) => targets[k % 3] === target).map((k) => [`kind_${k}_count`, { type: 'number', aggregation: { relation: `<-kind_${k}:link`, fn: 'count' } }]))
  await put('/v1/blueprints/team', { title: 'Team', fields: { mission: { type: 'string' }, people: { type: 'number', aggregation: { relation: '<-person:team', fn: 'count' } } }, relations: {} })
  await put('/v1/blueprints/person', { title: 'Person', fields: { email: { type: 'email' }, role: { type: 'string' } }, relations: { team: { target: 'team' } } })
  await put('/v1/blueprints/program', { title: 'Program', fields: { budget: { type: 'number' }, spend: { type: 'number', aggregation: { relation: '<-group:program', fn: 'sum', field: 'cost' } }, team_people: { type: 'number', mirror: 'team.people' } }, relations: { team: { target: 'team' } } })
  await put('/v1/blueprints/environment', { title: 'Environment', fields: { tier: { type: 'string' } }, relations: {} })
  await put('/v1/blueprints/subscription', { title: 'Subscription', fields: { tenant: { type: 'string' } }, relations: { program: { target: 'program' } } })
  await put('/v1/blueprints/group', {
    title: 'Group',
    fields: { region: { type: 'string' }, owner_email: { type: 'email' }, cost: { type: 'number', aggregation: { relation: '<-resource:group', fn: 'sum', field: 'cost' } }, resources: { type: 'number', aggregation: { relation: '<-resource:group', fn: 'count' } } },
    relations: { program: { target: 'program' }, environment: { target: 'environment' }, subscription: { target: 'subscription' } },
    status: { relations: ['<-resource:group'] },
  })
  await put('/v1/blueprints/resource', { title: 'Resource', fields: { cost: { type: 'number' }, sku: { type: 'string' }, location: { type: 'string' }, health, health_reason: { type: 'string' } }, relations: { group: { target: 'group' } }, status: { field: 'health' } })
  for (let k = 0; k < KINDS; k++) {
    const fields: Record<string, unknown> = Object.fromEntries(Array.from({ length: WIDE }, (_, f) => [`f${f}`, { type: f % 2 ? 'string' : 'number' }]))
    if (k % 4 === 0) fields.parent = { type: 'string', mirror: 'link.title' }
    await put(`/v1/blueprints/kind_${k}`, { title: `Kind ${k}`, fields, relations: { link: { target: targets[k % 3] } } })
  }
  for (const target of targets) {
    const bp = (await call(`/v1/blueprints/${target}`)) as { fields: Record<string, unknown> }
    await put(`/v1/blueprints/${target}`, { ...bp, fields: { ...bp.fields, ...counted(target) } })
  }
  await put('/v1/blueprints/person', { ...((await call('/v1/blueprints/person')) as object), status: { relations: ['<-kind_1:link'] } })

  const key = (prefix: string, i: number) => `${prefix}-${i}`
  const entities: unknown[] = []
  for (let i = 0; i < TEAMS; i++) entities.push({ blueprint: 'team', key: key('team', i), title: `Team ${i}`, fields: { mission: `mission ${i}` } })
  for (let i = 0; i < PEOPLE; i++) entities.push({ blueprint: 'person', key: key('person', i), title: `Person ${i}`, fields: { email: `p${i}@example.org`, role: `role ${i % 9}` }, relations: { team: key('team', i % TEAMS) } })
  for (let i = 0; i < PROGRAMS; i++) entities.push({ blueprint: 'program', key: key('program', i), title: `Program ${i}`, fields: { budget: 1000 * i }, relations: { team: key('team', i % TEAMS) } })
  for (let i = 0; i < ENVIRONMENTS; i++) entities.push({ blueprint: 'environment', key: key('env', i), title: `Environment ${i}`, fields: { tier: `tier ${i}` } })
  for (let i = 0; i < SUBSCRIPTIONS; i++) entities.push({ blueprint: 'subscription', key: key('sub', i), title: `Subscription ${i}`, fields: { tenant: 'tenant' }, relations: { program: key('program', i % PROGRAMS) } })
  for (let i = 0; i < GROUPS; i++) entities.push({ blueprint: 'group', key: key('group', i), title: `Group ${i}`, fields: { region: `region ${i % 7}`, owner_email: `p${i % PEOPLE}@example.org` }, relations: { program: key('program', i % PROGRAMS), environment: key('env', i % ENVIRONMENTS), subscription: key('sub', i % SUBSCRIPTIONS) } })
  for (let i = 0; i < RESOURCES; i++) entities.push({ blueprint: 'resource', key: key('res', i), title: `Resource ${i}`, fields: { cost: 1, sku: `sku ${i % 31}`, location: `region ${i % 7}`, health: i % 29 ? 'green' : 'amber', health_reason: i % 29 ? null : 'warm' }, relations: { group: key('group', i % GROUPS) } })
  const counts = { resource: RESOURCES, person: PEOPLE, program: PROGRAMS }
  const prefix = { resource: 'res', person: 'person', program: 'program' }
  for (let k = 0; k < KINDS; k++) {
    const t = targets[k % 3]!
    for (let o = 0; o < PER_KIND; o++) {
      const fields = Object.fromEntries(Array.from({ length: WIDE }, (_, f) => [`f${f}`, f % 2 ? `value ${o % 50}` : o + f]))
      entities.push({ blueprint: `kind_${k}`, key: key('o', o), title: `Kind ${k}/${o}`, fields, relations: { link: key(prefix[t], o % counts[t]) } })
    }
  }
  await hub.sources.save('bench', { title: 'bench', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: null })
  const source = (await hub.sources.issueToken('source', 'bench', { source: 'bench' })).token
  const machine = async (path: string, body: unknown, method = 'POST') => {
    const res = await hub.app.request(path, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${source}` } }, { surface: 'machine' })
    if (!res.ok) throw new Error(`${path}: ${res.status} ${(await res.text()).slice(0, 300)}`)
    return (await res.json()) as { id: string }
  }
  const pushed = performance.now()
  const run = await machine('/v1/ingest/runs', { mode: 'snapshot', scope: 'bench' })
  for (let i = 0; i < entities.length; i += 1000) await machine(`/v1/ingest/runs/${run.id}/entities`, { entities: entities.slice(i, i + 1000) }, 'PUT')
  await machine(`/v1/ingest/runs/${run.id}/commit`, {})
  await hub.rules.settled()

  // The history as a hub that began keeping it a day ago holds it: every value and link from the moment its entity
  // came, which for one in ten was after the moment read, so it is carried back; and a resource's cost moved since.
  const since = new Date(Date.now() - DAY)
  const asOf = new Date(since.getTime() - 2 * DAY)
  const came = `CASE WHEN abs(hashtext(key)) % 10 = 0 THEN $1::timestamptz - interval '1 day' ELSE $1::timestamptz - make_interval(days => 3 + abs(hashtext(key)) % 300) END`
  await hub.db.query(`UPDATE value_history SET at = ${came}`, [since])
  await hub.db.query(`UPDATE relation_history SET at = ${came}`, [since])
  await hub.db.query(
    `INSERT INTO value_history (blueprint, key, field, layer, at, entry)
     SELECT blueprint, key, 'cost', 'pushed', $1::timestamptz + make_interval(hours => h), jsonb_build_object('value', 1 + h, 'source', 'bench')
     FROM entities CROSS JOIN generate_series(1, 6) h WHERE blueprint = 'resource'
     ON CONFLICT DO NOTHING`,
    [since],
  )
  await hub.db.query(`UPDATE settings SET value = to_jsonb($1::timestamptz) WHERE key = 'history.since'`, [since])
  await hub.db.query('ANALYZE value_history')
  await hub.db.query('ANALYZE relation_history')
  const points = (await hub.db.query<{ n: number }>('SELECT (SELECT count(*) FROM value_history) + (SELECT count(*) FROM relation_history) AS n')).rows[0]!.n
  process.stdout.write(`estate: ${entities.length.toLocaleString('en-US')} entities of ${KINDS + 7} kinds, ${Number(points).toLocaleString('en-US')} points of history, ready in ${Math.round(performance.now() - pushed)} ms\n`)

  type Answer = { rows: { values: unknown[] }[]; groups?: { value: unknown; count: number; totals?: Record<string, unknown> }[]; asOf?: { carried: boolean } }
  const spec = (program: number): QuerySpec => ({
    sources: [{ blueprint: 'group', clauses: [{ field: 'r:program', op: 'eq', value: key('program', program) }] }],
    columns: ['title', 'r:environment', 'cost'],
    view: { group: ['r:environment'], totals: { cost: 'sum' } },
  })
  const timedRead = async (what: string, body: unknown): Promise<{ answer: Answer; ms: number }> => {
    const at = performance.now()
    const answer = (await call(`/v1/query?asOf=${asOf.toISOString()}`, { method: 'POST', body: JSON.stringify(body) })) as Answer
    const ms = Math.round(performance.now() - at)
    process.stdout.write(`${what}: ${answer.rows.length} rows in ${ms} ms\n`)
    return { answer, ms }
  }
  const one = await timedRead('one program as of two days ago', spec(3))
  const byKey: QuerySpec = { sources: [{ blueprint: 'kind_5', clauses: [{ field: '$key', op: 'eq', value: key('o', 7) }] }], columns: ['title', 'f0', 'r:link'] }
  const single = await timedRead('one entity by its key as of two days ago', byKey)
  // A report's period publish: several queries read at one moment, which they share.
  const admin = { kind: 'user' as const, name: 'admin@example.org', admin: true, roles: [], permissions: [] }
  const view = await hub.visibility.view(admin)
  const report = performance.now()
  const reported = await hub.queries.at(asOf, true, undefined, async (at) => {
    const out: Answer[] = []
    for (let q = 0; q < 4; q++) out.push((await hub.queries.run(hub.queries.sources(spec(q), view), spec(q).columns, view, admin, at)) as Answer)
    return out
  })
  const reportMs = Math.round(performance.now() - report)
  process.stdout.write(`four programs at one moment as of two days ago: ${reportMs} ms\n`)
  // The catalog as it is, derived, to hold the past to where nothing it reads moved but a resource's cost.
  await hub.deriver.backfill()
  while ((await hub.deriver.depth()) > 0) await hub.deriver.drain({ budgetMs: Infinity, relink: false })
  const live = (await call('/v1/query', { method: 'POST', body: JSON.stringify(spec(3)) })) as Answer
  const liveSingle = (await call('/v1/query', { method: 'POST', body: JSON.stringify(byKey) })) as Answer
  await hub.close()

  const problems: string[] = []
  const expected = Math.ceil(GROUPS / PROGRAMS)
  if (Math.abs(one.answer.rows.length - expected) > 1) problems.push(`the read answered ${one.answer.rows.length} rows, not about ${expected}`)
  if (one.answer.rows.length !== live.rows.length) problems.push(`the read as of then answered ${one.answer.rows.length} rows, and now ${live.rows.length}: every group was carried back`)
  if (!one.answer.asOf?.carried) problems.push('the read carried nothing back')
  if (JSON.stringify(single.answer.rows.map((r) => r.values)) !== JSON.stringify(liveSingle.rows.map((r) => r.values))) problems.push(`the entity by its key read ${JSON.stringify(single.answer.rows)}, and now ${JSON.stringify(liveSingle.rows)}`)
  if (single.answer.rows.length !== 1) problems.push(`the entity by its key answered ${single.answer.rows.length} rows`)
  reported.forEach((r, q) => {
    if (Math.abs(r.rows.length - Math.ceil(GROUPS / PROGRAMS)) > 1) problems.push(`program ${q} at the shared moment answered ${r.rows.length} rows`)
  })
  // Two days ago each resource cost 1, so each group's cost then is its count of resources.
  const costs = new Set(one.answer.rows.map((r) => JSON.stringify(r.values[2])))
  const per = RESOURCES / GROUPS
  if (costs.size !== 1 || !costs.has(JSON.stringify(per))) problems.push(`the groups' cost read ${[...costs].slice(0, 5).join(', ')}, not ${per}`)
  if (one.ms > BUDGET_MS) problems.push(`the program's read took ${one.ms} ms, over its ${BUDGET_MS} ms budget`)
  if (single.ms > KEY_BUDGET_MS) problems.push(`the read by key took ${single.ms} ms, over its ${KEY_BUDGET_MS} ms budget`)
  if (reportMs > REPORT_BUDGET_MS) problems.push(`the report's reads took ${reportMs} ms, over their ${REPORT_BUDGET_MS} ms budget`)
  return problems
}

let problems: string[]
await onServer(`CREATE DATABASE ${DATABASE}`)
try {
  problems = await main()
} finally {
  await onServer(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`)
}
for (const p of problems) process.stderr.write(`${p}\n`)
if (problems.length) process.exit(1)
