// The front page benchmark: the calls a person's front page makes, read by
// people who are not admins while a source commits moves every quarter second,
// a long read holds a transaction open now and then, and the hub works out
// access for a crowd at once, as the posture does. What a person owns opens a
// kind to them through a relation path, and the actions are each open to the
// people who own their home, so every one of those calls asks what they own
// while it moves.
//
// The hub restarts the way one in use does: under load. Sources keep
// committing through the restart, the new hub takes the lead and does what a
// leader does first (reads everything again, derives a backlog, re-links
// everything, runs the lifecycle pass), and the event streams of many people
// reconnect at once, each asking what its person sees. What people own is
// shaped like an estate's: three ways a person owns a program, and two dozen
// kinds each opened to the people of a program, so each person is walked
// along some eighty paths that share their start.
//
// It reads three ways: cold, the first front page each reader opens on that
// hub as it starts; steady, the readers' front pages over and over; and
// first, the front page of a person nobody walked yet, now and then. Prints
// each call's slowest and middle time, then one JSON line with the slowest as
// `value`, and fails when any call takes over `FRONT_LIMIT_MS` (1000), a cold
// one over `FRONT_COLD_LIMIT_MS` (1000), or the middle of a steady call over
// `FRONT_MIDDLE_LIMIT_MS` (150): a fixed wait on every call is a failure even
// when no call is slow.
//
//   LOG_LEVEL=error node bench/front.ts
//
// It uses its own database, `orrery_bench_front` beside DATABASE_URL's, and empties it.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { loadConfig } from '../src/server/config.ts'
import { createHub, type Hub } from '../src/server/hub.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const SECONDS = Number(process.env.FRONT_SECONDS ?? 20)
const LIMIT_MS = Number(process.env.FRONT_LIMIT_MS ?? 1000)
const COLD_LIMIT_MS = Number(process.env.FRONT_COLD_LIMIT_MS ?? 1000)
const MIDDLE_LIMIT_MS = Number(process.env.FRONT_MIDDLE_LIMIT_MS ?? 150)
const PROGRAMS = 50
const REPOSITORIES = 500
const ISSUES = Number(process.env.FRONT_ISSUES ?? 15_000)
/** People enough for a crowd of `CROWD` never walked before at each turn of the posture, and first visitors after them. */
const PEOPLE = Number(process.env.FRONT_PEOPLE ?? 4000)
const CROWD = Number(process.env.FRONT_CROWD ?? 600)
/** Actions open to the people who own their home, each a program. */
const HOMED = Number(process.env.FRONT_HOMED ?? 20)
/** Kinds each opened to the people of a program, and how many of each. */
const KINDS = Number(process.env.FRONT_KINDS ?? 24)
const OF_KIND = 200
/** People whose event streams reconnect as the hub starts. */
const STREAMS = Number(process.env.FRONT_STREAMS ?? 60)
const READERS = ['p7@example.org', 'p8@example.org', 'p9@example.org']
const FRONT = ['/v1/whoami', '/v1/mine/stars', '/v1/alerts', '/v1/summary', '/v1/mine', '/v1/blueprints', '/v1/actions']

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

  await put('/v1/blueprints/program', { title: 'Program', fields: {}, relations: {} })
  await put('/v1/blueprints/person', { title: 'Person', fields: {}, relations: { programs: { target: 'program', many: true }, leads: { target: 'program', many: true }, sponsors: { target: 'program', many: true } } })
  const roles = ['member', 'lead', 'sponsor']
  await put('/v1/blueprints/repository', { title: 'Repository', fields: {}, relations: { program: { target: 'program' } }, access: { grants: [], owners: { roles, fields: 'all', through: ['program'] } } })
  await put('/v1/blueprints/issue', { title: 'Issue', fields: {}, relations: { repository: { target: 'repository' } }, access: { grants: [], owners: { roles, fields: 'all', through: ['repository.program'] } } })
  for (let k = 0; k < KINDS; k++) await put(`/v1/blueprints/kind_${k}`, { title: `Kind ${k}`, fields: {}, relations: { program: { target: 'program' } }, access: { grants: [], owners: { roles, fields: 'all', through: ['program'] } } })
  await put('/v1/access/person', { blueprint: 'person', owns: [{ as: 'member', path: 'programs' }, { as: 'lead', path: 'leads' }, { as: 'sponsor', path: 'sponsors' }] })
  for (let a = 0; a < HOMED; a++) await put(`/v1/actions/homed_${a}`, { title: `Homed ${a}`, backend: { type: 'caller' }, inputs: {}, home: `program:program-${a % PROGRAMS}`, access: { home: ['member'] } })

  const entities: unknown[] = []
  for (let g = 0; g < PROGRAMS; g++) entities.push({ blueprint: 'program', key: `program-${g}`, title: `Program ${g}` })
  for (let p = 0; p < PEOPLE; p++) entities.push({ blueprint: 'person', key: `p${p}@example.org`, title: `Person ${p}`, relations: { programs: [`program-${p % PROGRAMS}`, `program-${(p + 1) % PROGRAMS}`], ...(p % 10 ? {} : { leads: [`program-${p % PROGRAMS}`] }), ...(p % 25 ? {} : { sponsors: [`program-${(p + 7) % PROGRAMS}`] }) } })
  for (let k = 0; k < KINDS; k++) for (let n = 0; n < OF_KIND; n++) entities.push({ blueprint: `kind_${k}`, key: `kind-${k}-${n}`, title: `Kind ${k} ${n}`, relations: { program: `program-${(k + n) % PROGRAMS}` } })
  for (let r = 0; r < REPOSITORIES; r++) entities.push({ blueprint: 'repository', key: `repo-${r}`, title: `Repository ${r}`, relations: { program: `program-${r % PROGRAMS}` } })
  for (let i = 0; i < ISSUES; i++) entities.push({ blueprint: 'issue', key: `issue-${i}`, title: `Issue ${i}`, relations: { repository: `repo-${i % REPOSITORIES}` } })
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
  // Each reader's front page once, as a person who has signed in before.
  for (const r of READERS) for (const path of FRONT) await call(path, {}, r, 'User')
  let going = true
  // A source commits moves of issues and people every quarter second, through the restart: every commit moves links what people own reads.
  const pushing = (async () => {
    let turn = 0
    while (going) {
      turn++
      const moves = [
        ...Array.from({ length: 20 }, (_, i) => ({ blueprint: 'issue', key: `issue-${(turn * 20 + i) % ISSUES}`, title: `Issue ${(turn * 20 + i) % ISSUES}`, relations: { repository: `repo-${(turn + i) % REPOSITORIES}` } })),
        ...Array.from({ length: 5 }, (_, i) => ({ blueprint: 'person', key: `p${(turn * 5 + i) % PEOPLE}@example.org`, title: `Person ${(turn * 5 + i) % PEOPLE}`, relations: { programs: [`program-${(turn + i) % PROGRAMS}`] } })),
        ...Array.from({ length: 5 }, (_, i) => ({ blueprint: `kind_${(turn + i) % KINDS}`, key: `kind-${(turn + i) % KINDS}-${turn % OF_KIND}`, title: `Kind ${(turn + i) % KINDS} ${turn % OF_KIND}`, relations: { program: `program-${(turn * 3 + i) % PROGRAMS}` } })),
      ]
      try {
        const r = await machine('/v1/ingest/runs', { mode: 'incremental', scope: 'bench' })
        await machine(`/v1/ingest/runs/${r.id}/entities`, { entities: moves }, 'PUT')
        await machine(`/v1/ingest/runs/${r.id}/commit`, {})
      } catch {
        // The hub is restarting: the source tries again on its next turn.
      }
      await sleep(250)
    }
  })()
  await sleep(1_000)
  // A backlog to derive waits for the hub that starts, as after a release that derives every row again.
  await hub.deriver.enqueueBlueprints(hub.db, ['person', 'repository', 'issue', ...Array.from({ length: KINDS }, (_, k) => `kind_${k}`)])
  // The hub restarts: it remembers nothing of what anyone owns.
  await hub.close()
  hub = await createHub(config, 'bench')
  // It takes the lead and does what a leader does first, while the derive loop drains the backlog beside it as it always does.
  const leading = (async () => {
    await hub.catchUp()
    await hub.deriver.backfill()
    await Promise.all([hub.rules.evaluateAll(), hub.tick(), (async () => {
      // As often as the leader drains it.
      while (going) {
        await hub.deriver.drain({ relink: true })
        await sleep(config.DERIVE_EVERY_SECONDS * 1000)
      }
    })()])
  })()
  // Many people's event streams reconnect at once, each asking what its person sees.
  const streams = Array.from({ length: STREAMS }, async (_, i) => {
    const res = await hub.app.request('/v1/events', { headers: { 'x-forwarded-email': `p${20 + i}@example.org`, 'x-forwarded-groups': 'User' } }, { surface: 'session' })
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
      await hub.visibility.warm(Array.from({ length: CROWD }, (_, i) => `p${crowdFrom + i}@example.org`))
      crowdFrom += CROWD
      await sleep(1_000)
    }
  })()
  // Now and then someone opens their front page for the first time: nobody walked them yet.
  const firsts = (async () => {
    let next = PEOPLE - 200
    while (going && next < PEOPLE) {
      const reader = `p${next++}@example.org`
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
  await Promise.all([pushing, holding, crowds, firsts, leading, ...streams, ...reading])
  await hub.close()

  const metrics: Record<string, number> = {}
  const failures: string[] = []
  let worst = 0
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
  process.stdout.write(`${JSON.stringify({ value: worst, metrics })}\n`)
  if (failures.length) {
    process.stderr.write(`${failures.join('\n')}\n`)
    process.exit(1)
  }
}

await main()
