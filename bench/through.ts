// The through benchmark: a grid of a kind opened to owners through a relation
// path (`owners.through`), read by a person who owns a few of its programs.
// Ten thousand issues, each under a repository under one of fifty programs;
// the reader owns two programs. It prints, for that reader, the first view
// cold (what they own walked), then the grid's first page and its count, cold
// and warm, and fails when a warm read takes over half a second.
//
//   LOG_LEVEL=error node bench/through.ts
//
// It uses its own database, `orrery_bench_through` beside DATABASE_URL's, and empties it.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { loadConfig } from '../src/server/config.ts'
import { createHub } from '../src/server/hub.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const ISSUES = Number(process.env.BENCH_ISSUES ?? 10_000)
const PROGRAMS = 50
const REPOSITORIES = 500
const PEOPLE = 200

async function freshDatabase(): Promise<string> {
  const url = new URL(BASE_URL)
  url.pathname = '/postgres'
  const admin = new pg.Client({ connectionString: url.toString() })
  await admin.connect()
  await admin.query('DROP DATABASE IF EXISTS orrery_bench_through WITH (FORCE)')
  await admin.query('CREATE DATABASE orrery_bench_through')
  await admin.end()
  url.pathname = '/orrery_bench_through'
  return url.toString()
}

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
  await put('/v1/blueprints/issue', { title: 'Issue', fields: { state_text: { type: 'string' } }, relations: { repository: { target: 'repository' } }, access: { grants: [], owners: { roles: ['member'], fields: 'all', through: ['repository.program'] } } })
  await put('/v1/access/person', { blueprint: 'person', owns: [{ as: 'member', path: 'programs' }] })

  const entities: unknown[] = []
  for (let g = 0; g < PROGRAMS; g++) entities.push({ blueprint: 'program', key: `program-${g}`, title: `Program ${g}` })
  for (let p = 0; p < PEOPLE; p++) entities.push({ blueprint: 'person', key: `p${p}@example.org`, title: `Person ${p}`, relations: { programs: [`program-${p % PROGRAMS}`, `program-${(p + 1) % PROGRAMS}`] } })
  for (let r = 0; r < REPOSITORIES; r++) entities.push({ blueprint: 'repository', key: `repo-${r}`, title: `Repository ${r}`, relations: { program: `program-${r % PROGRAMS}` } })
  for (let i = 0; i < ISSUES; i++) entities.push({ blueprint: 'issue', key: `issue-${i}`, title: `Issue ${i}`, fields: { state_text: i % 3 ? 'open' : 'closed' }, relations: { repository: `repo-${i % REPOSITORIES}` } })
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
  // Derive every row before timing, as a hub in use holds them.
  await call('/v1/entities?blueprint=issue&limit=1')

  const reader = 'p7@example.org'
  const time = async (what: string, fn: () => Promise<unknown>): Promise<number> => {
    const at = performance.now()
    const out = await fn()
    const ms = Math.round(performance.now() - at)
    process.stdout.write(`${what}: ${ms} ms${typeof out === 'string' ? ` (${out})` : ''}\n`)
    return ms
  }
  const grid = async () => {
    const page = (await call('/v1/entities?blueprint=issue&limit=50&distribution=true', {}, reader, 'User')) as { total: number }
    return `${page.total} of ${ISSUES}`
  }
  await time('blueprints cold (what they own walked)', () => call('/v1/blueprints', {}, reader, 'User'))
  await time('grid cold', grid)
  const warm: number[] = []
  for (let i = 0; i < 5; i++) warm.push(await time(`grid warm ${i + 1}`, grid))
  // A push that moves an issue's repository makes the listing stale: it is built again, and what they own moved in place.
  const again = await machine('/v1/ingest/runs', { mode: 'incremental', scope: 'bench' })
  await machine(`/v1/ingest/runs/${again.id}/entities`, { entities: [{ blueprint: 'issue', key: 'issue-1', title: 'Issue 1', relations: { repository: 'repo-7' } }] }, 'PUT')
  await machine(`/v1/ingest/runs/${again.id}/commit`, {})
  await time('grid after a move', grid)
  await hub.close()
  const worst = Math.max(...warm)
  if (worst > 500) {
    process.stderr.write(`a warm grid read took ${worst} ms, over 500\n`)
    process.exit(1)
  }
}

await main()
