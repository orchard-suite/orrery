// The front page benchmark: the calls a person's front page makes, read by
// people who are not admins while a source pushes moves every quarter second
// and the hub works out access for a crowd at once, as the posture does. What
// a person owns opens a kind to them through a relation path, so every one of
// those calls asks what they own while it moves. Prints each call's slowest
// and middle time, then one JSON line with the slowest as `value`, and fails
// when any call takes over `FRONT_LIMIT_MS` (1000 by default).
//
//   LOG_LEVEL=error node bench/front.ts
//
// It uses its own database, `orrery_bench_front` beside DATABASE_URL's, and empties it.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { loadConfig } from '../src/server/config.ts'
import { createHub } from '../src/server/hub.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const SECONDS = Number(process.env.FRONT_SECONDS ?? 20)
const LIMIT_MS = Number(process.env.FRONT_LIMIT_MS ?? 1000)
const PROGRAMS = 50
const REPOSITORIES = 500
const ISSUES = Number(process.env.FRONT_ISSUES ?? 15_000)
/** People enough for a crowd of `CROWD` never walked before at each turn of the posture. */
const PEOPLE = Number(process.env.FRONT_PEOPLE ?? 4000)
const CROWD = Number(process.env.FRONT_CROWD ?? 600)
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

async function main(): Promise<void> {
  const config = loadConfig({ DATABASE_URL: await freshDatabase(), DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-bench-')), AUTH_MODE: 'proxy' })
  const hub = await createHub(config, 'bench', { reset: true })
  const call = async (path: string, init?: RequestInit, email = 'admin@example.org', groups = 'Admin'): Promise<unknown> => {
    const res = await hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups } }, { surface: 'session' })
    const text = await res.text()
    if (!res.ok) throw new Error(`${path}: ${res.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }
  const put = (path: string, body: unknown) => call(path, { method: 'PUT', body: JSON.stringify(body) })

  await put('/v1/blueprints/program', { title: 'Program', fields: {}, relations: {} })
  await put('/v1/blueprints/person', { title: 'Person', fields: {}, relations: { programs: { target: 'program', many: true } } })
  await put('/v1/blueprints/repository', { title: 'Repository', fields: {}, relations: { program: { target: 'program' } }, access: { grants: [], owners: { roles: ['member'], fields: 'all', through: ['program'] } } })
  await put('/v1/blueprints/issue', { title: 'Issue', fields: {}, relations: { repository: { target: 'repository' } }, access: { grants: [], owners: { roles: ['member'], fields: 'all', through: ['repository.program'] } } })
  await put('/v1/access/person', { blueprint: 'person', owns: [{ as: 'member', path: 'programs' }] })

  const entities: unknown[] = []
  for (let g = 0; g < PROGRAMS; g++) entities.push({ blueprint: 'program', key: `program-${g}`, title: `Program ${g}` })
  for (let p = 0; p < PEOPLE; p++) entities.push({ blueprint: 'person', key: `p${p}@example.org`, title: `Person ${p}`, relations: { programs: [`program-${p % PROGRAMS}`, `program-${(p + 1) % PROGRAMS}`] } })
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
  await call('/v1/entities?blueprint=issue&limit=1')
  // Each reader's front page once, as a person who has signed in before.
  for (const r of READERS) for (const path of FRONT) await call(path, {}, r, 'User')

  let going = true
  const times = new Map<string, number[]>()
  // A source moves issues and people every quarter second: every commit moves links what people own reads.
  const pushing = (async () => {
    let turn = 0
    while (going) {
      turn++
      const moves = [
        ...Array.from({ length: 20 }, (_, i) => ({ blueprint: 'issue', key: `issue-${(turn * 20 + i) % ISSUES}`, title: `Issue ${(turn * 20 + i) % ISSUES}`, relations: { repository: `repo-${(turn + i) % REPOSITORIES}` } })),
        ...Array.from({ length: 5 }, (_, i) => ({ blueprint: 'person', key: `p${(turn * 5 + i) % PEOPLE}@example.org`, title: `Person ${(turn * 5 + i) % PEOPLE}`, relations: { programs: [`program-${(turn + i) % PROGRAMS}`] } })),
      ]
      const r = await machine('/v1/ingest/runs', { mode: 'incremental', scope: 'bench' })
      await machine(`/v1/ingest/runs/${r.id}/entities`, { entities: moves }, 'PUT')
      await machine(`/v1/ingest/runs/${r.id}/commit`, {})
      await sleep(250)
    }
  })()
  // Access worked out for a crowd nobody walked yet, the way the posture works it out for everyone at once.
  const crowds = (async () => {
    let from = 100
    while (going && from + CROWD <= PEOPLE) {
      await hub.visibility.warm(Array.from({ length: CROWD }, (_, i) => `p${from + i}@example.org`))
      from += CROWD
      await sleep(1_000)
    }
  })()
  const reading = READERS.map(async (reader) => {
    while (going) {
      await Promise.all(FRONT.map(async (path) => {
        const at = performance.now()
        await call(path, {}, reader, 'User')
        const list = times.get(path) ?? []
        list.push(performance.now() - at)
        times.set(path, list)
      }))
      await sleep(400)
    }
  })
  await sleep(SECONDS * 1000)
  going = false
  await Promise.all([pushing, crowds, ...reading])
  await hub.close()

  const metrics: Record<string, number> = {}
  let worst = 0
  for (const path of FRONT) {
    const list = (times.get(path) ?? []).sort((a, b) => a - b)
    const max = Math.round(list.at(-1) ?? 0)
    const mid = Math.round(list[Math.floor(list.length / 2)] ?? 0)
    metrics[path] = max
    worst = Math.max(worst, max)
    process.stdout.write(`${path}: slowest ${max} ms, middle ${mid} ms, ${list.length} calls\n`)
  }
  process.stdout.write(`${JSON.stringify({ value: worst, metrics })}\n`)
  if (worst > LIMIT_MS) {
    process.stderr.write(`a front page call took ${worst} ms, over ${LIMIT_MS}\n`)
    process.exit(1)
  }
}

await main()
