// The front page benchmark: the calls a person's front page makes, read by
// people who are not admins while a source commits moves every quarter second,
// a long read holds a transaction open now and then, and the hub works out
// access for a crowd at once, as the posture does.
//
// What people own is shaped like a busy estate's: forty-two owns paths from
// the person and three hundred and sixty more that open forty kinds to the
// people of a team (a rule's `owners.through`), four hundred and two in all,
// four hops deep, through divisions, programs, teams, and groups that branch
// at every hop. The estate holds some thirty-seven thousand things and four
// thousand people; each reader is an executive of every division and owns
// some thirty-two thousand of them.
//
// The hub restarts the way one in use does, as a serving hub beside a worker:
// the worker, a process of its own, takes the lead and does what a leader does
// first (reads everything again, derives a backlog, re-links everything, runs
// the lifecycle pass, keeps what people own), while the serving hub, which does
// no background work, answers. Sources keep committing through the restart,
// and the event streams of many people reconnect at once, each asking what its
// person sees.
//
// The restart begins with nothing kept of what people own, as a release that
// adds the store leaves it, and with a journal of moved links some of whose
// rows carry transaction ids the database has not reached yet, as one moved
// from a server that had counted further carries them.
//
// It reads four ways: cold, the first front page each reader opens on the
// serving hub as it starts; steady, the readers' front pages over and over;
// first, the front page of a person the serving hub never read, now and then;
// and arrival, the front page of a person the source adds once the keeper has
// filled the store, read at once. It runs two phases. The gate commits at least `FRONT_COMMITS_PER_MINUTE`
// (150) times a minute, ten times what an estate in use commits, and fails
// when it ran with less; the stress phase after it
// commits every quarter second. Every commit moves things, people, and two
// teams. Prints each call's slowest and middle time in each phase, every call
// that waited on a walk of what people own, and what is kept of what people
// own (rows and bytes), then one JSON line with the gate's slowest as `value`,
// and fails when a gate call takes over `FRONT_LIMIT_MS` (1000), a cold one
// over `FRONT_COLD_LIMIT_MS` (1000), the middle of a steady gate call over
// `FRONT_MIDDLE_LIMIT_MS` (150), or any call waited on a walk. The stress
// phase is measured, never failed.
//
// Then the readers stop and it measures what the database spends, as its own
// count of time spent running statements (`active_time`), per minute: at the
// churn of an estate in use (`FRONT_CHURN_PER_MINUTE`, 15 commits a minute)
// and idle, nothing committed or read, each for `FRONT_MEASURE_SECONDS` (30).
// It fails when the idle database spends over `FRONT_IDLE_LIMIT_MS` (3000) a
// minute.
//
//   node bench/front.ts
//
// The hub's log lines are read, not shown: `FRONT_LOG_LEVEL` (error) says
// which still are. It uses its own database, `orrery_bench_front` beside
// DATABASE_URL's, and empties it.

import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pg from 'pg'

// The hub's lines are read to learn what each call waited for; the bench prints only what it is asked to.
process.env.LOG_LEVEL = 'info'
const SHOWN = ({ debug: 10, info: 20, warn: 30, error: 40 } as Record<string, number>)[process.env.FRONT_LOG_LEVEL ?? 'error'] ?? 40
const LEVEL: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 }
/** Of each call that waited for a walk of what people own: the route, how long the walk took, and its statements. */
const walks: { route: string; waitedMs: number; runMs: number; statements: number }[] = []
/** Of each walk of what people own that took long: how many people, and what the owners among them own. */
const slowWalks: { ms: number; people: number; owned: number[] }[] = []
/** Of each call that waited for the keeper to keep a person first: the route and how long. */
const keptFirst: { route: string; waitedMs: number }[] = []
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
  const kept = text.split('\n').filter((line) => {
    if (!line.startsWith('{')) return line.length > 0
    let said: { level?: string; msg?: string; [k: string]: unknown }
    try {
      said = JSON.parse(line)
    } catch {
      return true
    }
    if (said.msg === 'a call waited for what people own' && Number(said.walked) > 0) walks.push({ route: String(said.route), waitedMs: Number(said.waitedMs), runMs: Number(said.walkRunMs ?? 0), statements: Number(said.walkStatements ?? 0) })
    if (said.msg === 'a call waited for what people own' && typeof said.waits === 'object' && said.waits && 'first' in said.waits) keptFirst.push({ route: String(said.route), waitedMs: Number((said.waits as Record<string, number>).first) })
    if (typeof said.msg === 'string' && said.msg.startsWith('a walk of what people own, for a read, took long')) slowWalks.push({ ms: Number(said.ms), people: Number(said.people), owned: Array.isArray(said.owned) ? (said.owned as number[]) : [] })
    return (LEVEL[said.level ?? 'info'] ?? 20) >= SHOWN
  })
  return kept.length ? write(kept.map((l) => `${l}\n`).join(''), ...(rest as [])) : true
}) as typeof process.stdout.write

const { loadConfig } = await import('../src/server/config.ts')
const { createHub } = await import('../src/server/hub.ts')
type Hub = Awaited<ReturnType<typeof createHub>>

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const SECONDS = Number(process.env.FRONT_SECONDS ?? 20)
const LIMIT_MS = Number(process.env.FRONT_LIMIT_MS ?? 1000)
const COLD_LIMIT_MS = Number(process.env.FRONT_COLD_LIMIT_MS ?? 1000)
const MIDDLE_LIMIT_MS = Number(process.env.FRONT_MIDDLE_LIMIT_MS ?? 150)
/** The gate's churn: at least ten times an estate in use, which commits some fifteen times a minute. */
const GATE_LEAST_PER_MINUTE = Number(process.env.FRONT_COMMITS_PER_MINUTE ?? 150)
/** How often the source commits in the gate: a little more often than the least, so a slow commit still leaves it there. */
const GATE_EVERY_MS = 60_000 / (GATE_LEAST_PER_MINUTE * 1.2)
/** How often it commits in the stress phase. */
const STRESS_EVERY_MS = 250
/** The churn of an estate in use, at which the database's time is measured, and how long each measure runs. */
const CHURN_PER_MINUTE = Number(process.env.FRONT_CHURN_PER_MINUTE ?? 15)
const MEASURE_SECONDS = Number(process.env.FRONT_MEASURE_SECONDS ?? 30)
/** The most database time an idle hub may spend a minute. */
const IDLE_LIMIT_MS = Number(process.env.FRONT_IDLE_LIMIT_MS ?? 3000)
/** Journal rows carried from a server that had counted further, as many as production carried. */
const CARRIED = 4046
const DIVISIONS = 10
const PROGRAMS = 100
const TEAMS = 400
const GROUPS = 300
/** Kinds of things, each held by a team and owned and made by people, and how many of each. */
const KINDS = Number(process.env.FRONT_KINDS ?? 40)
const OF_KIND = Number(process.env.FRONT_OF_KIND ?? 800)
/** People enough for a crowd of `CROWD` never walked before at each turn of the posture, and first visitors after them. */
const PEOPLE = Number(process.env.FRONT_PEOPLE ?? 4000)
const CROWD = Number(process.env.FRONT_CROWD ?? 600)
/** Actions open to the people who own their home, each a program. */
const HOMED = Number(process.env.FRONT_HOMED ?? 20)
/** People whose event streams reconnect as the hub starts. */
const STREAMS = Number(process.env.FRONT_STREAMS ?? 60)
/** The first of the people nobody walked before the restart, who open their front page one by one. */
const FIRST = PEOPLE - 200
/**
 * The executives: every division names them, so each owns nearly everything,
 * as the busiest people of an estate in use do. The readers are three of
 * them, and so is every other first visitor.
 */
const EXECUTIVES = [7, 8, 9, ...Array.from({ length: 20 }, (_, i) => FIRST + 2 * i)]
const READERS = ['p7@example.org', 'p8@example.org', 'p9@example.org']
const FRONT = ['/v1/whoami', '/v1/mine/stars', '/v1/alerts', '/v1/summary', '/v1/mine?green=false', '/v1/mine/approvals', '/v1/blueprints', '/v1/actions']
const PORT = Number(process.env.FRONT_PORT ?? 18_640)

const kind = (k: number) => `kind_${k}`
/** The paths from a person that end at a team, by role: each also opens every kind of thing its teams hold. */
const TO_TEAM: { as: string; path: string }[] = [
  { as: 'lead', path: '<-lead' },
  { as: 'member', path: 'teams' },
  { as: 'lead', path: '<-lead.<-parent' },
  { as: 'program', path: 'programs.<-team:program' },
  { as: 'manager', path: '<-manager.<-team:program' },
  { as: 'group', path: '<-group:members.<-team:group' },
  { as: 'executive', path: '<-executives.<-program:division.<-team:program' },
  { as: 'lead', path: '<-lead.<-parent.<-parent' },
  { as: 'program', path: 'programs.<-program:parent.<-team:program' },
]
/**
 * What a person owns, by role: the shape of an estate in use. Forty-two owns
 * paths, four hops deep at most: the teams a person leads, is in, or reaches
 * through programs, groups, and divisions, and everything those teams hold,
 * of every kind; what they own and made, by any kind and by some kinds alone;
 * and their programs and divisions. Every kind of thing is opened to the
 * people of its team besides, through each path to a team: three hundred and
 * sixty paths more, four hundred and two in all.
 */
const OWNS: { as: string; path: string }[] = [
  ...TO_TEAM,
  ...TO_TEAM.map((p) => ({ as: p.as, path: `${p.path}.<-team` })),
  { as: 'owner', path: '<-owner' },
  { as: 'creator', path: '<-creator' },
  ...Array.from({ length: 15 }, (_, k) => ({ as: 'owner', path: `<-${kind(k)}:owner` })),
  { as: 'program', path: 'programs' },
  { as: 'manager', path: '<-manager' },
  { as: 'executive', path: '<-executives' },
  { as: 'executive', path: '<-executives.<-program:division' },
  { as: 'program', path: 'programs.<-program:parent' },
  { as: 'manager', path: '<-manager.<-program:parent' },
  { as: 'group', path: '<-group:members' },
]
/** Every path walked: the owns paths, and each path to a team with the way back from it to every kind its teams hold. */
const PATHS = OWNS.length + TO_TEAM.length * KINDS
const ROLES = [...new Set(OWNS.map((o) => o.as))]
const DEPTHS = Math.max(...OWNS.map((o) => o.path.split(".").length), ...TO_TEAM.map((p) => p.path.split(".").length + 1))

async function freshDatabase(): Promise<string> {
  const url = new URL(BASE_URL)
  url.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: url.toString() })
  await admin.connect()
  await admin.query('DROP DATABASE IF EXISTS orrery_bench_front WITH (FORCE)')
  await admin.query('CREATE DATABASE orrery_bench_front')
  await admin.end()
  url.pathname = '/orrery_bench_front'
  return url.toString()
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** The slowest and the middle of a list of times. */
function spread(list: number[]): { max: number; mid: number } {
  const sorted = [...list].sort((a, b) => a - b)
  return { max: Math.round(sorted.at(-1) ?? 0), mid: Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0) }
}

const person = (n: number) => `p${((n % PEOPLE) + PEOPLE) % PEOPLE}@example.org`
const team = (n: number) => `team-${n % TEAMS}`
const program = (n: number) => `program-${n % PROGRAMS}`

/** The estate: every kind a path steps through, filled the way a directory and a catalog fill them. */
function estate(): unknown[] {
  const out: unknown[] = []
  const executives = EXECUTIVES.map(person)
  for (let d = 0; d < DIVISIONS; d++) out.push({ blueprint: 'division', key: `division-${d}`, title: `Division ${d}`, relations: { executives } })
  for (let g = 0; g < PROGRAMS; g++) out.push({ blueprint: 'program', key: program(g), title: `Program ${g}`, relations: { division: `division-${g % DIVISIONS}`, manager: person(g * 37 + 100), ...(g >= 10 ? { parent: program(Math.floor(g / 10)) } : {}) } })
  for (let t = 0; t < TEAMS; t++) out.push({ blueprint: 'team', key: team(t), title: `Team ${t}`, relations: { lead: person(t * 10 + 27), program: program(t), group: `group-${t % GROUPS}`, ...(t >= 4 ? { parent: team(Math.floor(t / 4)) } : {}) } })
  for (let g = 0; g < GROUPS; g++) out.push({ blueprint: 'group', key: `group-${g}`, title: `Group ${g}`, relations: { members: Array.from({ length: 15 }, (_, i) => person(g * 13 + i)) } })
  for (let p = 0; p < PEOPLE; p++) out.push({ blueprint: 'person', key: person(p), title: `Person ${p}`, relations: { teams: [team(p), team(p * 7 + 3)], programs: [program(p), ...(p % 3 ? [] : [program(p + 50)])] } })
  for (let k = 0; k < KINDS; k++) for (let n = 0; n < OF_KIND; n++) {
    const i = k * OF_KIND + n
    out.push({ blueprint: kind(k), key: `${kind(k)}-${n}`, title: `Kind ${k} ${n}`, relations: { team: team(i), owner: person(i * 7), creator: n % 4 ? person(i) : READERS[i % READERS.length]! } })
  }
  return out
}

async function main(): Promise<void> {
  const url = await freshDatabase()
  const dataDir = mkdtempSync(join(tmpdir(), 'orrery-bench-'))
  const config = loadConfig({ DATABASE_URL: url, DATA_DIR: dataDir, AUTH_MODE: 'proxy' })
  let hub: Hub = await createHub(config, 'bench', { reset: true })
  const call = async (path: string, init?: RequestInit, email = 'admin@example.org', groups = 'Admin'): Promise<unknown> => {
    const res = await hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups } }, { surface: 'session' })
    const text = await res.text()
    if (!res.ok) throw new Error(`${path}: ${res.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }
  const put = (path: string, body: unknown) => call(path, { method: 'PUT', body: JSON.stringify(body) })
  const to = (target: string, many = false) => ({ target, ...(many ? { many: true } : {}) })
  const opened = { grants: [], owners: { roles: ROLES, fields: 'all', through: ['team'] } }

  await put('/v1/blueprints/person', { title: 'Person', fields: {}, relations: {} })
  await put('/v1/blueprints/division', { title: 'Division', fields: {}, relations: { executives: to('person', true) } })
  await put('/v1/blueprints/group', { title: 'Group', fields: {}, relations: { members: to('person', true) } })
  await put('/v1/blueprints/program', { title: 'Program', fields: {}, relations: { division: to('division'), manager: to('person'), parent: to('program') } })
  await put('/v1/blueprints/team', { title: 'Team', fields: {}, relations: { lead: to('person'), program: to('program'), group: to('group'), parent: to('team') } })
  await put('/v1/blueprints/person', { title: 'Person', fields: {}, relations: { teams: to('team', true), programs: to('program', true) } })
  for (let k = 0; k < KINDS; k++) await put(`/v1/blueprints/${kind(k)}`, { title: `Kind ${k}`, fields: {}, relations: { team: to('team'), owner: to('person'), creator: to('person') }, access: opened })
  await put('/v1/access/person', { blueprint: 'person', owns: OWNS })
  for (let a = 0; a < HOMED; a++) await put(`/v1/actions/homed_${a}`, { title: `Homed ${a}`, backend: { type: 'caller' }, inputs: {}, home: `team:${team(a)}`, access: { home: ['lead', 'executive'] } })

  const entities = estate()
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
  // A hub in use has derived every row and measured its tables; a database this new has not, and plans its reads badly.
  while ((await hub.deriver.depth()) > 0) await hub.deriver.drain({ budgetMs: Infinity })
  await hub.db.query('ANALYZE')
  // A hub in use has kept what everyone owns long since.
  await hub.visibility.ownershipSettled()
  await call(`/v1/entities?blueprint=${kind(0)}&limit=1`)
  // Each reader's front page once, as a person who has signed in before, and the findings a hub in use has worked out.
  for (const r of READERS) for (const path of FRONT) await call(path, {}, r, 'User')
  await hub.findings.list()
  const owned = (await call('/v1/mine?green=false', {}, READERS[0], 'User')) as { blueprints: Record<string, { count: number }> }
  const ownedCount = Object.values(owned.blueprints).reduce((n, b) => n + b.count, 0)
  let going = true
  let restarting = false
  let every = GATE_EVERY_MS
  let commits = 0
  // The commit under way, which the restart waits for, so the hub it goes to is never closed under it.
  let committing: Promise<void> = Promise.resolve()
  // A source commits moves of things, people, and teams through the restart: every commit moves links what people own reads.
  const pushing = (async () => {
    let turn = 0
    while (going) {
      const began = performance.now()
      turn++
      const moves = [
        ...Array.from({ length: 20 }, (_, i) => {
          const k = (turn + i) % KINDS
          const n = (turn * 20 + i) % OF_KIND
          return { blueprint: kind(k), key: `${kind(k)}-${n}`, title: `Kind ${k} ${n}`, relations: { team: team(turn * 3 + i), owner: person(turn * 7 + i), creator: person(turn + i) } }
        }),
        ...Array.from({ length: 5 }, (_, i) => ({ blueprint: 'person', key: person(100 + turn * 5 + i), title: `Person ${(100 + turn * 5 + i) % PEOPLE}`, relations: { teams: [team(turn + i)], programs: [program(turn + i)] } })),
        ...Array.from({ length: 2 }, (_, i) => ({ blueprint: 'team', key: team(turn * 2 + i), title: `Team ${(turn * 2 + i) % TEAMS}`, relations: { lead: person(turn * 11 + i + 27), program: program(turn + i), group: `group-${(turn + i) % GROUPS}`, ...((turn * 2 + i) % TEAMS >= 4 ? { parent: team(Math.floor(((turn * 2 + i) % TEAMS) / 4)) } : {}) } })),
      ]
      if (!restarting) {
        committing = (async () => {
          const r = await machine('/v1/ingest/runs', { mode: 'incremental', scope: 'bench' })
          await machine(`/v1/ingest/runs/${r.id}/entities`, { entities: moves }, 'PUT')
          await machine(`/v1/ingest/runs/${r.id}/commit`, {})
        })()
        await committing
        commits++
      }
      // Commits keep their pace: the next starts a beat after this one started, not after it ended.
      await sleep(Math.max(0, every - (performance.now() - began)))
    }
  })()
  await sleep(1_000)
  // A backlog to derive waits for the hubs that start, as after a release that derives every row again.
  await hub.deriver.enqueueBlueprints(hub.db, ['person', 'team', 'program', ...Array.from({ length: KINDS }, (_, k) => kind(k))])
  // The hubs restart: the serving hub remembers nothing of what anyone owns.
  restarting = true
  await committing
  await hub.close()
  // Nothing is kept of what people own, as the release that adds the store leaves it; and the journal carries rows
  // from a server that had counted further, stamped with transaction ids this database has not reached.
  {
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    await client.query('TRUNCATE owned, owned_steps, owned_roots, owned_asks')
    await client.query("UPDATE owned_state SET tree = NULL, seen = NULL, version = 0, covers = '0', looked_at = NULL, rebuild = 0")
    await client.query(
      `INSERT INTO link_journal (xid, blueprint, key, relation, target_blueprint, target_key, at)
       SELECT (pg_current_xact_id()::text::bigint + 1000000)::text::xid8, blueprint, key, relation, target_blueprint, target_key, now() - interval '13 days'
       FROM relations WHERE relation IN ('teams', 'lead', 'members') LIMIT $1`,
      [CARRIED],
    )
    await client.end()
  }
  const restartedAt = performance.now()
  // The worker, a process of its own as in a cluster, takes the lead and does what a leader does first.
  const worker = spawn(process.execPath, [resolve(import.meta.dirname, '../src/server/main.ts')], {
    env: { ...process.env, DATABASE_URL: url, DATA_DIR: dataDir, AUTH_MODE: 'proxy', ROLE: 'worker', PORT: String(PORT), INGEST_PORT: String(PORT + 1), LOG_LEVEL: process.env.FRONT_LOG_LEVEL ?? 'error', GIT_POLL_MINUTES: '20000', DRAIN_SECONDS: '0', STOP_SECONDS: '2', OTEL_SDK_DISABLED: 'true', HOSTNAME: 'worker-0' },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  // The serving hub starts beside it, does no background work, and answers.
  hub = await createHub(loadConfig({ DATABASE_URL: url, DATA_DIR: dataDir, AUTH_MODE: 'proxy', ROLE: 'api' }), 'bench')
  await hub.bridge.start()
  await hub.lists.start(hub.events)
  restarting = false
  // Many people's event streams reconnect at once, each asking what its person sees.
  const streams = Array.from({ length: STREAMS }, async (_, i) => {
    const res = await hub.app.request('/v1/events', { headers: { 'x-forwarded-email': person(20 + i), 'x-forwarded-groups': 'User' } }, { surface: 'session' })
    await sleep(5_000)
    await res.body?.cancel()
  })
  const times = new Map<string, number[]>()
  let phase = 'gate'
  // Pages are read until the database's time is measured; then only the source commits, and then nothing.
  let reads = true
  const timed = async (kind: string, path: string, reader: string) => {
    const at = performance.now()
    const during = kind === 'cold' || kind === 'arrival' ? 'gate' : phase
    await call(path, {}, reader, 'User')
    const key = `${during} ${kind} ${path}`
    const list = times.get(key) ?? []
    list.push(performance.now() - at)
    times.set(key, list)
  }
  // A long read, an export or a report, holds a transaction open for seconds at a time.
  const holding = (async () => {
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    while (reads) {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
      await client.query('SELECT count(*) FROM entities')
      await sleep(3_000)
      await client.query('COMMIT')
      await sleep(500)
    }
    await client.end()
  })()
  // Cold: each reader's first front page on the hub that just started, while the source commits.
  await Promise.all(READERS.map((reader) => Promise.all(FRONT.map((path) => timed('cold', path, reader)))))
  // Access worked out for a crowd nobody walked yet, the way the posture works it out for everyone at once.
  let crowdFrom = 100
  const crowds = (async () => {
    while (reads && crowdFrom + CROWD <= FIRST) {
      await hub.visibility.warm(Array.from({ length: CROWD }, (_, i) => person(crowdFrom + i)))
      crowdFrom += CROWD
      await sleep(1_000)
    }
  })()
  // Now and then someone opens their front page for the first time: nobody walked them yet.
  const firsts = (async () => {
    let next = FIRST
    while (reads && next < PEOPLE) {
      const reader = person(next++)
      await Promise.all(FRONT.map((path) => timed('first', path, reader)))
      await sleep(1_000)
    }
  })()
  const reading = READERS.map(async (reader) => {
    while (reads) {
      await Promise.all(FRONT.map((path) => timed('steady', path, reader)))
      await sleep(400)
    }
  })
  await sleep(SECONDS * 1000)
  const gateCommits = commits
  // The stress phase: a commit every quarter second, each moving two teams.
  phase = 'stress'
  every = STRESS_EVERY_MS
  await sleep(SECONDS * 1000)
  const stressCommits = commits - gateCommits
  reads = false
  every = GATE_EVERY_MS
  await Promise.all([holding, crowds, firsts, ...streams, ...reading])
  // The keeper fills what it keeps of everyone: how long from the restart until every person is kept.
  const stats = new pg.Client({ connectionString: url })
  await stats.connect()
  const unkept = async () => Number((await stats.query<{ n: string }>('SELECT count(*)::text AS n FROM owned_roots WHERE built = 0')).rows[0]!.n)
  const unkeptPeople = async () =>
    Number((await stats.query<{ n: string }>(`SELECT count(*)::text AS n FROM entities e WHERE e.blueprint = 'person' AND e.state <> 'deleted' AND NOT EXISTS (SELECT 1 FROM owned_roots r WHERE r.node = 0 AND r.blueprint = 'person' AND r.key = e.key AND r.built > 0)`)).rows[0]!.n)
  while ((await unkept()) + (await unkeptPeople()) > 0 && performance.now() - restartedAt < 300_000) await sleep(250)
  const filledSeconds = (performance.now() - restartedAt) / 1000
  const leftUnkept = (await unkept()) + (await unkeptPeople())
  // A person who arrives once the store is full opens their front page at once.
  const arrivals = Array.from({ length: 5 }, (_, i) => `arrival${i}@example.org`)
  for (const [i, who] of arrivals.entries()) {
    const r = await machine('/v1/ingest/runs', { mode: 'incremental', scope: 'bench' })
    await machine(`/v1/ingest/runs/${r.id}/entities`, { entities: [{ blueprint: 'person', key: who, title: `Arrival ${i}`, relations: { teams: [team(i * 31), team(i * 7 + 1)], programs: [program(i * 3)] } }] }, 'PUT')
    await machine(`/v1/ingest/runs/${r.id}/commit`, {})
    await Promise.all(FRONT.map((path) => timed('arrival', path, who)))
    await sleep(1_000)
  }
  // What the database spends a minute, by its own count of time spent running statements.
  const activeMs = async () => {
    await stats.query('SELECT pg_stat_clear_snapshot()')
    return Number((await stats.query<{ ms: number }>('SELECT active_time AS ms FROM pg_stat_database WHERE datname = current_database()')).rows[0]!.ms)
  }
  const perMinute = async (): Promise<number> => {
    const from = await activeMs()
    await sleep(MEASURE_SECONDS * 1000)
    return Math.round(((await activeMs()) - from) / (MEASURE_SECONDS / 60))
  }
  // A backend reports what it spent within a few seconds of going idle: each measure starts once the last has settled.
  every = 60_000 / CHURN_PER_MINUTE
  await sleep(15_000)
  const churnCommitsFrom = commits
  const churnMs = await perMinute()
  const churnCommits = commits - churnCommitsFrom
  going = false
  await pushing
  await sleep(15_000)
  const idleMs = await perMinute()
  await stats.end()
  // What is kept of what people own, where a release keeps it in the database.
  const kept = (
    await hub.db.query<{ rows: string; bytes: string }>(
      `SELECT coalesce(sum(c.reltuples), 0)::bigint::text AS rows, coalesce(sum(pg_total_relation_size(c.oid)), 0)::text AS bytes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'owned%'`,
    )
  ).rows[0]!
  await hub.close()
  worker.kill('SIGTERM')
  await new Promise((done) => worker.once('exit', done))

  const metrics: Record<string, number> = {}
  const failures: string[] = []
  let worst = 0
  process.stdout.write(`estate: ${entities.length} things, ${PEOPLE} people, ${OWNS.length} owns paths and ${PATHS} in all, ${DEPTHS} hops deep; the first reader owns ${ownedCount}\n`)
  process.stdout.write(`commits: ${gateCommits} in the gate (${Math.round((gateCommits / SECONDS) * 60)} a minute), ${stressCommits} in the stress phase (${Math.round((stressCommits / SECONDS) * 60)} a minute)\n`)
  // A gate that ran with less churn than it asks for proves nothing.
  const gatePace = Math.round((gateCommits / SECONDS) * 60)
  if (gatePace < GATE_LEAST_PER_MINUTE) failures.push(`the gate committed ${gatePace} times a minute, under ${GATE_LEAST_PER_MINUTE}`)
  for (const during of ['gate', 'stress']) {
    for (const kind of during === 'gate' ? ['cold', 'first', 'steady'] : ['first', 'steady']) {
      for (const path of FRONT) {
        const list = times.get(`${during} ${kind} ${path}`) ?? []
        const { max, mid } = spread(list)
        metrics[`${during} ${kind} ${path}`] = max
        metrics[`${during} ${kind} ${path} middle`] = mid
        process.stdout.write(`${during} ${kind} ${path}: slowest ${max} ms, middle ${mid} ms, ${list.length} calls\n`)
        if (during !== 'gate') continue
        const limit = kind === 'cold' ? COLD_LIMIT_MS : LIMIT_MS
        if (max > limit) failures.push(`a ${kind} ${path} took ${max} ms, over ${limit}`)
        if (kind === 'steady' && mid > MIDDLE_LIMIT_MS) failures.push(`the middle steady ${path} took ${mid} ms, over ${MIDDLE_LIMIT_MS}`)
        if (kind !== 'cold') worst = Math.max(worst, max)
      }
    }
  }
  for (const path of FRONT) {
    const list = times.get(`gate arrival ${path}`) ?? []
    const { max, mid } = spread(list)
    metrics[`arrival ${path}`] = max
    process.stdout.write(`arrival ${path}: slowest ${max} ms, middle ${mid} ms, ${list.length} calls\n`)
    if (max > LIMIT_MS) failures.push(`an arrival's ${path} took ${max} ms, over ${LIMIT_MS}`)
  }
  metrics['store filled seconds'] = Math.round(filledSeconds)
  process.stdout.write(`the empty store was filled ${filledSeconds.toFixed(1)} s after the restart${leftUnkept ? `, with ${leftUnkept} roots still not kept` : ''}\n`)
  if (leftUnkept) failures.push(`${leftUnkept} roots were still not kept five minutes after the restart`)
  const waitedFirst = spread(keptFirst.map((w) => w.waitedMs))
  metrics['calls that waited for a person to be kept first'] = keptFirst.length
  metrics['kept first waited ms'] = waitedFirst.max
  process.stdout.write(`calls that waited for the keeper to keep a person first: ${keptFirst.length}; waited most ${waitedFirst.max} ms, middle ${waitedFirst.mid} ms\n`)
  metrics['database ms a minute at churn'] = churnMs
  metrics['database ms a minute idle'] = idleMs
  process.stdout.write(`database time: ${churnMs} ms a minute at ${Math.round((churnCommits / MEASURE_SECONDS) * 60)} commits a minute, ${idleMs} ms a minute idle\n`)
  if (idleMs > IDLE_LIMIT_MS) failures.push(`the idle database spent ${idleMs} ms a minute, over ${IDLE_LIMIT_MS}`)
  metrics['kept rows'] = Number(kept.rows)
  metrics['kept bytes'] = Number(kept.bytes)
  process.stdout.write(`kept of what people own: ${kept.rows} rows, ${(Number(kept.bytes) / 1048576).toFixed(1)} MB\n`)
  // No page call waits on a walk of what people own: every person's is kept, and a call reads it.
  const waitedMs = spread(walks.map((w) => w.waitedMs))
  metrics['calls that waited on a walk'] = walks.length
  metrics['walk waited ms'] = waitedMs.max
  process.stdout.write(`calls that waited on a walk of what people own: ${walks.length}; waited most ${waitedMs.max} ms, middle ${waitedMs.mid} ms\n`)
  for (const w of walks.slice(0, 8)) process.stdout.write(`  ${w.route}: waited ${Math.round(w.waitedMs)} ms, the walk ran ${Math.round(w.runMs)} ms in ${w.statements} statements\n`)
  if (slowWalks.length) process.stdout.write(`walks that took long: ${slowWalks.length}; slowest ${Math.max(...slowWalks.map((w) => w.ms))} ms; most owned ${Math.max(0, ...slowWalks.flatMap((w) => w.owned))}\n`)
  if (walks.length) failures.push(`${walks.length} calls waited on a walk of what people own`)
  process.stdout.write(`${JSON.stringify({ value: worst, metrics })}\n`)
  if (failures.length) {
    process.stderr.write(`${failures.join('\n')}\n`)
    process.exit(1)
  }
}

await main()
