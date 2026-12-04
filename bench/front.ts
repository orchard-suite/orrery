// The front page benchmark: the calls a person's front page makes, read by
// people who are not admins while a source commits moves every quarter second,
// a long read holds a transaction open now and then, and the hub works out
// access for a crowd at once, as the posture does.
//
// What people own is shaped like a busy estate's: some forty-five owns paths
// from the person, three hops deep at most, through a dozen kinds and twenty
// relations that branch at every hop, and two dozen kinds opened to the people
// of a program besides. The estate holds some thirty-three thousand things and
// four thousand people; one reader owns some eleven thousand, and some of the
// links point at people who never arrived, as a directory's do.
//
// The hub restarts the way one in use does, as a serving hub beside a worker:
// the worker, a process of its own, takes the lead and does what a leader does
// first (reads everything again, derives a backlog, re-links everything, runs
// the lifecycle pass), while the serving hub, which does no background work,
// answers. Sources keep committing through the restart, and the event streams
// of many people reconnect at once, each asking what its person sees.
//
// It reads three ways: cold, the first front page each reader opens on the
// serving hub as it starts; steady, the readers' front pages over and over; and
// first, the front page of a person nobody walked yet, now and then. Prints
// each call's slowest and middle time, what the first walks of a person cost
// (statements, run time, and time queued for a connection), then one JSON line
// with the slowest as `value`, and fails when any call takes over
// `FRONT_LIMIT_MS` (1000), a cold one over `FRONT_COLD_LIMIT_MS` (1000), the
// middle of a steady call over `FRONT_MIDDLE_LIMIT_MS` (150), a first walk
// sends more statements than one a depth and one more, or one waits over
// `FRONT_WALK_QUEUED_MS` (50) for a database connection.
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
/** Of each call that waited for a first walk: its walk's statements, run time, and time queued. */
const walks: { statements: number; runMs: number; queuedMs: number }[] = []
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
    if (said.msg === 'a call waited for what people own' && typeof said.walkStatements === 'number') walks.push({ statements: said.walkStatements, runMs: Number(said.walkRunMs), queuedMs: Number(said.walkQueuedMs) })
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
const PROGRAMS = 100
const TEAMS = 400
const GROUPS = 300
const SERVICES = 5000
const APPS = 2000
const MACHINES = 2000
const DEVICES = 6000
const APPROVALS = 5000
const CHANNELS = 500
const REPOSITORIES = 500
const ISSUES = Number(process.env.FRONT_ISSUES ?? 5000)
/** Links to people who never arrived, as a directory holds: each a dangling relation the findings name. */
const GHOSTS = 1700
/** People enough for a crowd of `CROWD` never walked before at each turn of the posture, and first visitors after them. */
const PEOPLE = Number(process.env.FRONT_PEOPLE ?? 4000)
const CROWD = Number(process.env.FRONT_CROWD ?? 600)
/** Actions open to the people who own their home, each a program. */
const HOMED = Number(process.env.FRONT_HOMED ?? 20)
/** Kinds each opened to the people of a program, and how many of each. */
const KINDS = Number(process.env.FRONT_KINDS ?? 24)
const OF_KIND = 100
/** People whose event streams reconnect as the hub starts. */
const STREAMS = Number(process.env.FRONT_STREAMS ?? 60)
/** The first reader owns every device and made every service: some eleven thousand things. */
const READERS = ['p7@example.org', 'p8@example.org', 'p9@example.org']
const FRONT = ['/v1/whoami', '/v1/mine/stars', '/v1/alerts', '/v1/summary', '/v1/mine?green=false', '/v1/blueprints', '/v1/actions']
const PORT = Number(process.env.FRONT_PORT ?? 18_640)

/** What a person owns, by role: the shape of a busy estate's, many paths sharing their first hops. */
const OWNS: { as: string; path: string }[] = [
  ...['owner', 'app_owner', 'platform_owner', 'qa_owner', 'support_owner'].map((r) => ({ as: r.replace('_owner', ''), path: `<-${r}` })),
  { as: 'team', path: '<-lead.<-team' },
  { as: 'team', path: '<-lead.<-parent.<-team' },
  ...['software_team', 'backend_team', 'frontend_team'].flatMap((r) => [{ as: 'team', path: `<-lead.<-program:${r}` }, { as: 'program_lead', path: `<-lead.<-program:${r}` }, { as: 'program_member', path: `teams.<-program:${r}` }]),
  { as: 'program_member', path: 'teams.<-program:qa_team' },
  { as: 'app', path: '<-lead.<-app_team' },
  { as: 'platform', path: '<-lead.<-platform_team' },
  { as: 'qa', path: '<-lead.<-service:qa_team' },
  { as: 'support', path: '<-lead.<-service:support_team' },
  { as: 'program', path: '<-project_manager' },
  { as: 'program', path: '<-product_owner' },
  { as: 'program', path: '<-project_manager.<-program' },
  { as: 'program', path: '<-product_owner.<-program' },
  { as: 'support', path: 'teams.<-support_team' },
  { as: 'support', path: 'teams.<-program:support_team.<-program' },
  { as: 'member', path: 'teams.<-program:software_team.<-app:program' },
  { as: 'member', path: 'teams.<-machine:app_team' },
  { as: 'team', path: '<-group:members.<-team:group.<-team' },
  { as: 'qa', path: '<-group:members.<-team:group.<-qa_team' },
  { as: 'team', path: 'teams.<-team' },
  { as: 'program_member', path: 'programs' },
  { as: 'program_member', path: 'programs.<-program:parent' },
  { as: 'program_member', path: '<-project_manager.<-program:parent' },
  { as: 'creator', path: '<-creator' },
  { as: 'owner', path: '<-channel:owners' },
  { as: 'device', path: '<-primary_user' },
  { as: 'lead', path: '<-lead.<-program:software_team.<-app:program' },
  { as: 'lead', path: '<-lead.<-machine:app_team' },
  { as: 'approver', path: '<-approval:approvers' },
  { as: 'requester', path: '<-approval:requester' },
  { as: 'team_member', path: '<-team:people' },
  { as: 'team_member', path: '<-team:lead' },
]
const ROLES = [...new Set(OWNS.map((o) => o.as))]
/** The way back from a program to what it opens: the longest is from an issue, through its repository. */
const THROUGH = ['program', 'repository.program']
/**
 * The most statements a first walk may send: one a depth of the deepest path,
 * an owns path and the way back from its end to what it opens, and the
 * snapshot it is taken in.
 */
const WALK_STATEMENTS_MAX = Math.max(...OWNS.map((o) => o.path.split('.').length)) + Math.max(...THROUGH.map((t) => t.split('.').length)) + 1
/** The most a first walk may wait for a database connection: what a page waits on never queues behind a slow read. */
const WALK_QUEUED_MAX_MS = Number(process.env.FRONT_WALK_QUEUED_MS ?? 50)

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
  for (let g = 0; g < PROGRAMS; g++) out.push({ blueprint: 'program', key: program(g), title: `Program ${g}`, relations: { software_team: team(g * 4), backend_team: team(g * 4 + 1), frontend_team: team(g * 4 + 2), qa_team: team(g * 4 + 3), support_team: team(g * 4 + 3), project_manager: person(g * 37 + 11), product_owner: person(g * 37 + 12), ...(g >= 10 ? { parent: program(Math.floor(g / 10)) } : {}) } })
  for (let t = 0; t < TEAMS; t++) out.push({ blueprint: 'team', key: team(t), title: `Team ${t}`, relations: { lead: person(t * 10 + 7), people: Array.from({ length: 10 }, (_, i) => person(t * 10 + i)), group: `group-${t % GROUPS}`, ...(t >= 4 ? { parent: team(Math.floor(t / 4)) } : {}) } })
  for (let g = 0; g < GROUPS; g++) out.push({ blueprint: 'group', key: `group-${g}`, title: `Group ${g}`, relations: { members: Array.from({ length: 15 }, (_, i) => person(g * 13 + i)) } })
  for (let p = 0; p < PEOPLE; p++) out.push({ blueprint: 'person', key: person(p), title: `Person ${p}`, relations: { teams: [team(p), team(p * 7 + 3)], programs: [program(p), ...(p % 3 ? [] : [program(p + 50)])] } })
  for (let s = 0; s < SERVICES; s++) out.push({ blueprint: 'service', key: `service-${s}`, title: `Service ${s}`, relations: { owner: person(s), app_owner: person(s + 1), platform_owner: person(s + 2), qa_owner: person(s + 3), support_owner: person(s + 4), creator: READERS[0]!, team: team(s), app_team: team(s + 1), platform_team: team(s + 2), qa_team: team(s + 3), support_team: team(s + 4), program: program(s) } })
  for (let a = 0; a < APPS; a++) out.push({ blueprint: 'app', key: `app-${a}`, title: `App ${a}`, relations: { program: program(a), team: team(a + 5) } })
  for (let m = 0; m < MACHINES; m++) out.push({ blueprint: 'machine', key: `machine-${m}`, title: `Machine ${m}`, relations: { app_team: team(m + 9) } })
  for (let d = 0; d < DEVICES; d++) out.push({ blueprint: 'device', key: `device-${d}`, title: `Device ${d}`, relations: { primary_user: d < GHOSTS ? `ghost-${d}@example.org` : person(d), owner: READERS[0]! } })
  for (let a = 0; a < APPROVALS; a++) out.push({ blueprint: 'approval', key: `approval-${a}`, title: `Approval ${a}`, relations: { approvers: [person(a * 3), person(a * 3 + 1), person(a * 3 + 2)], requester: person(a * 11) } })
  for (let c = 0; c < CHANNELS; c++) out.push({ blueprint: 'channel', key: `channel-${c}`, title: `Channel ${c}`, relations: { owners: [person(c * 8), person(c * 8 + 1)] } })
  for (let k = 0; k < KINDS; k++) for (let n = 0; n < OF_KIND; n++) out.push({ blueprint: `kind_${k}`, key: `kind-${k}-${n}`, title: `Kind ${k} ${n}`, relations: { program: program(k + n) } })
  for (let r = 0; r < REPOSITORIES; r++) out.push({ blueprint: 'repository', key: `repo-${r}`, title: `Repository ${r}`, relations: { program: program(r) } })
  for (let i = 0; i < ISSUES; i++) out.push({ blueprint: 'issue', key: `issue-${i}`, title: `Issue ${i}`, relations: { repository: `repo-${i % REPOSITORIES}` } })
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
  const opened = { grants: [], owners: { roles: ROLES, fields: 'all', through: [THROUGH[0]] } }

  await put('/v1/blueprints/person', { title: 'Person', fields: {}, relations: {} })
  await put('/v1/blueprints/group', { title: 'Group', fields: {}, relations: { members: to('person', true) } })
  await put('/v1/blueprints/team', { title: 'Team', fields: {}, relations: { lead: to('person'), people: to('person', true), group: to('group'), parent: to('team') } })
  await put('/v1/blueprints/program', { title: 'Program', fields: {}, relations: { software_team: to('team'), backend_team: to('team'), frontend_team: to('team'), qa_team: to('team'), support_team: to('team'), project_manager: to('person'), product_owner: to('person'), parent: to('program') } })
  await put('/v1/blueprints/person', { title: 'Person', fields: {}, relations: { teams: to('team', true), programs: to('program', true) } })
  await put('/v1/blueprints/service', { title: 'Service', fields: {}, relations: { owner: to('person'), app_owner: to('person'), platform_owner: to('person'), qa_owner: to('person'), support_owner: to('person'), creator: to('person'), team: to('team'), app_team: to('team'), platform_team: to('team'), qa_team: to('team'), support_team: to('team'), program: to('program') }, access: opened })
  await put('/v1/blueprints/app', { title: 'App', fields: {}, relations: { program: to('program'), team: to('team') }, access: opened })
  await put('/v1/blueprints/machine', { title: 'Machine', fields: {}, relations: { app_team: to('team') } })
  await put('/v1/blueprints/device', { title: 'Device', fields: {}, relations: { primary_user: to('person'), owner: to('person') } })
  await put('/v1/blueprints/approval', { title: 'Approval', fields: {}, relations: { approvers: to('person', true), requester: to('person') } })
  await put('/v1/blueprints/channel', { title: 'Channel', fields: {}, relations: { owners: to('person', true) } })
  await put('/v1/blueprints/repository', { title: 'Repository', fields: {}, relations: { program: to('program') }, access: opened })
  await put('/v1/blueprints/issue', { title: 'Issue', fields: {}, relations: { repository: to('repository') }, access: { grants: [], owners: { roles: ROLES, fields: 'all', through: [THROUGH[1]] } } })
  for (let k = 0; k < KINDS; k++) await put(`/v1/blueprints/kind_${k}`, { title: `Kind ${k}`, fields: {}, relations: { program: to('program') }, access: opened })
  await put('/v1/access/person', { blueprint: 'person', owns: OWNS })
  for (let a = 0; a < HOMED; a++) await put(`/v1/actions/homed_${a}`, { title: `Homed ${a}`, backend: { type: 'caller' }, inputs: {}, home: `program:${program(a)}`, access: { home: ['program_member'] } })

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
  await call('/v1/entities?blueprint=issue&limit=1')
  // Each reader's front page once, as a person who has signed in before, and the findings a hub in use has worked out.
  for (const r of READERS) for (const path of FRONT) await call(path, {}, r, 'User')
  await hub.findings.list()
  const owned = (await call('/v1/mine?green=false', {}, READERS[0], 'User')) as { blueprints: Record<string, { count: number }> }
  const ownedCount = Object.values(owned.blueprints).reduce((n, b) => n + b.count, 0)
  let going = true
  let restarting = false
  // The commit under way, which the restart waits for, so the hub it goes to is never closed under it.
  let committing: Promise<void> = Promise.resolve()
  // A source commits moves of services, people, and kinds every quarter second, through the restart: every commit moves links what people own reads.
  const pushing = (async () => {
    let turn = 0
    while (going) {
      turn++
      const moves = [
        ...Array.from({ length: 20 }, (_, i) => ({ blueprint: 'issue', key: `issue-${(turn * 20 + i) % ISSUES}`, title: `Issue ${(turn * 20 + i) % ISSUES}`, relations: { repository: `repo-${(turn + i) % REPOSITORIES}` } })),
        ...Array.from({ length: 5 }, (_, i) => ({ blueprint: 'person', key: person(turn * 5 + i), title: `Person ${(turn * 5 + i) % PEOPLE}`, relations: { teams: [team(turn + i)], programs: [program(turn + i)] } })),
        ...Array.from({ length: 5 }, (_, i) => ({ blueprint: 'service', key: `service-${(turn * 5 + i) % SERVICES}`, title: `Service ${(turn * 5 + i) % SERVICES}`, relations: { owner: person(turn * 3 + i), team: team(turn + i), program: program(turn + i) } })),
        ...Array.from({ length: 5 }, (_, i) => ({ blueprint: `kind_${(turn + i) % KINDS}`, key: `kind-${(turn + i) % KINDS}-${turn % OF_KIND}`, title: `Kind ${(turn + i) % KINDS} ${turn % OF_KIND}`, relations: { program: program(turn * 3 + i) } })),
      ]
      if (!restarting) {
        committing = (async () => {
          const r = await machine('/v1/ingest/runs', { mode: 'incremental', scope: 'bench' })
          await machine(`/v1/ingest/runs/${r.id}/entities`, { entities: moves }, 'PUT')
          await machine(`/v1/ingest/runs/${r.id}/commit`, {})
        })()
        await committing
      }
      await sleep(250)
    }
  })()
  await sleep(1_000)
  // A backlog to derive waits for the hubs that start, as after a release that derives every row again.
  await hub.deriver.enqueueBlueprints(hub.db, ['person', 'service', 'device', 'approval', 'issue', ...Array.from({ length: KINDS }, (_, k) => `kind_${k}`)])
  // The hubs restart: the serving hub remembers nothing of what anyone owns.
  restarting = true
  await committing
  await hub.close()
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
  const timed = async (kind: string, path: string, reader: string) => {
    const at = performance.now()
    await call(path, {}, reader, 'User')
    const key = `${kind} ${path}`
    const list = times.get(key) ?? []
    list.push(performance.now() - at)
    times.set(key, list)
  }
  // A long read, an export or a report, holds a transaction open for seconds at a time.
  const holding = (async () => {
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    while (going) {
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
    while (going && crowdFrom + CROWD <= PEOPLE - 200) {
      await hub.visibility.warm(Array.from({ length: CROWD }, (_, i) => person(crowdFrom + i)))
      crowdFrom += CROWD
      await sleep(1_000)
    }
  })()
  // Now and then someone opens their front page for the first time: nobody walked them yet.
  const firsts = (async () => {
    let next = PEOPLE - 200
    while (going && next < PEOPLE) {
      const reader = person(next++)
      await Promise.all(FRONT.map((path) => timed('first', path, reader)))
      await sleep(1_000)
    }
  })()
  const reading = READERS.map(async (reader) => {
    while (going) {
      await Promise.all(FRONT.map((path) => timed('steady', path, reader)))
      await sleep(400)
    }
  })
  await sleep(SECONDS * 1000)
  going = false
  await Promise.all([pushing, holding, crowds, firsts, ...streams, ...reading])
  await hub.close()
  worker.kill('SIGTERM')
  await new Promise((done) => worker.once('exit', done))

  const metrics: Record<string, number> = {}
  const failures: string[] = []
  let worst = 0
  process.stdout.write(`estate: ${entities.length} things, ${PEOPLE} people, ${OWNS.length} owns paths; the first reader owns ${ownedCount}\n`)
  for (const kind of ['cold', 'first', 'steady']) {
    for (const path of FRONT) {
      const list = times.get(`${kind} ${path}`) ?? []
      const { max, mid } = spread(list)
      metrics[`${kind} ${path}`] = max
      metrics[`${kind} ${path} middle`] = mid
      process.stdout.write(`${kind} ${path}: slowest ${max} ms, middle ${mid} ms, ${list.length} calls\n`)
      const limit = kind === 'cold' ? COLD_LIMIT_MS : LIMIT_MS
      if (max > limit) failures.push(`a ${kind} ${path} took ${max} ms, over ${limit}`)
      if (kind === 'steady' && mid > MIDDLE_LIMIT_MS) failures.push(`the middle steady ${path} took ${mid} ms, over ${MIDDLE_LIMIT_MS}`)
      if (kind !== 'cold') worst = Math.max(worst, max)
    }
  }
  const statements = spread(walks.map((w) => w.statements))
  const ran = spread(walks.map((w) => w.runMs))
  const queued = spread(walks.map((w) => w.queuedMs))
  metrics['walk statements'] = statements.max
  metrics['walk run ms'] = ran.max
  metrics['walk queued ms'] = queued.max
  process.stdout.write(`first walks a call waited for: ${walks.length}; statements most ${statements.max}, middle ${statements.mid}; run most ${ran.max} ms, middle ${ran.mid} ms; queued most ${queued.max} ms, middle ${queued.mid} ms\n`)
  if (statements.max > WALK_STATEMENTS_MAX) failures.push(`a first walk sent ${statements.max} statements, over ${WALK_STATEMENTS_MAX}`)
  if (queued.max > WALK_QUEUED_MAX_MS) failures.push(`a first walk waited ${queued.max} ms for a connection, over ${WALK_QUEUED_MAX_MS}`)
  process.stdout.write(`${JSON.stringify({ value: worst, metrics })}\n`)
  if (failures.length) {
    process.stderr.write(`${failures.join('\n')}\n`)
    process.exit(1)
  }
}

await main()
