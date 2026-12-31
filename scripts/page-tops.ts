// What each page is for starts at its top, and stays there (ORC-4030). Seeds a
// small estate in a database of its own, serves the built web app over it, and
// has platformkit's pagetops open every page of page-tops.json at two widths.
// It fails when a change adds to a page's top or draws a page not on the list.
//
//   npm run build && node scripts/page-tops.ts           the check
//   node scripts/page-tops.ts -write                     saves the list
//   node scripts/page-tops.ts -shots <folder>            keeps a picture of each page
//   node scripts/page-tops.ts --serve <port>             leaves the hub up to look at

import { serve } from '@hono/node-server'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pg from 'pg'
import { estate } from '../bench/estate.ts'
import { loadConfig } from '../src/server/config.ts'
import { loadFixtureCatalog } from '../src/server/fixtures/load.ts'
import { createHub, type Hub } from '../src/server/hub.ts'
import { REPORT_BLUEPRINT, type ActionRun } from '../src/shared/model.ts'

const BASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const ROOT = resolve(import.meta.dirname, '..')
const DATABASE = `orrery_page_tops_${process.pid}`
const SOURCE = 'estate'
/** Who opens the pages, and who asks for what waits on them. */
const LEAD = 'lead@example.org'
const ASKER = 'ada@example.org'
/** Who has the garden view open, which is closed to everyone else. */
const GARDENER = 'gardener@example.org'
/** Who owns some of the estate, whose pages say what is theirs. */
const OWNER = 'bob@example.org'

async function onServer(sql: string): Promise<void> {
  const admin = new pg.Client({ connectionString: BASE_URL })
  await admin.connect()
  await admin.query(sql)
  await admin.end()
}

/** What a page's address names that the seed made up. */
interface Made {
  run: string
  batch: string
  set: string
  schedule: string
  query: string
  report: string
}

async function seed(hub: Hub, hook: string): Promise<Made> {
  const call = async <T>(path: string, who: string, method: string, body?: unknown): Promise<T> => {
    const res = await hub.app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-email': who, 'x-forwarded-groups': who === LEAD ? 'Admin' : 'User' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, { surface: 'session' })
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 400)}`)
    return (text ? JSON.parse(text) : null) as T
  }
  const report = await loadFixtureCatalog(hub)
  if (report.errors.length) throw new Error(`catalog: ${JSON.stringify(report.errors)}`)
  await hub.rules.settled()
  await hub.sources.save(SOURCE, { title: 'Estate', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '3m' })
  const { token } = await hub.sources.issueToken('source', SOURCE, { source: SOURCE })
  const push = async <T>(path: string, method: string, body?: unknown): Promise<T> => {
    const res = await hub.app.request(path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, { surface: 'machine' })
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 400)}`)
    return JSON.parse(text) as T
  }
  const { id } = await push<{ id: string }>('/v1/ingest/runs', 'POST', { mode: 'snapshot', scope: SOURCE })
  const { rejected } = await push<{ rejected: unknown[] }>(`/v1/ingest/runs/${id}/entities`, 'PUT', { entities: estate(0.02) })
  if (rejected.length) throw new Error(`rejected: ${JSON.stringify(rejected.slice(0, 3))}`)
  await push(`/v1/ingest/runs/${id}/commit`, 'POST')
  await hub.rules.settled()
  await hub.deriver.backfill()

  for (const who of [LEAD, ASKER]) await call('/v1/whoami', who, 'GET')
  const backend = (status: number) => ({ type: 'webhook', url: `${hook}/${status}`, finish: 'answer', body: { key: '{{ entity.key }}' } })
  const actions: Record<string, unknown> = {
    restart: { title: 'Restart a workload', description: 'Restarts every pod, one at a time.', blueprint: 'k8s_workload', approval: true, batch: { max: 50 }, inputs: { reason: { type: 'string', required: true } }, backend: backend(200) },
    ping: { title: 'Ping a node', description: 'Asks the node whether it is up.', blueprint: 'k8s_node', schedule: { min: '1d' }, inputs: {}, backend: backend(200) },
    drain: { title: 'Drain a node', description: 'Moves its pods to other nodes.', blueprint: 'k8s_node', inputs: {}, backend: backend(500) },
    new_report: { title: 'New report', inputs: { title: { type: 'string', required: true }, home: { type: 'entity', blueprint: 'system', required: true }, layout: { type: 'markdown', required: true }, recipients: { type: 'email', many: true } }, backend: { type: 'report', verb: 'create' } },
    edit_report: { title: 'Edit report', blueprint: REPORT_BLUEPRINT, listed: false, inputs: { layout: { type: 'markdown', default: '{{ entity.fields.layout }}' }, version: { type: 'number' }, note: { type: 'string' } }, backend: { type: 'report', verb: 'edit' } },
    publish_report: { title: 'Publish report', blueprint: REPORT_BLUEPRINT, listed: false, schedule: { min: '1d' }, inputs: {}, backend: { type: 'report', verb: 'publish' } },
  }
  for (const [id, spec] of Object.entries(actions)) await call(`/v1/actions/${id}`, LEAD, 'PUT', { access: { everyone: true }, ...(spec as object) })

  const workload = (i: number) => ({ blueprint: 'k8s_workload', key: workloads[i]! })
  const workloads = estate(0.02).flatMap((e) => (e.blueprint === 'k8s_workload' ? [e.key] : []))
  const node = { blueprint: 'k8s_node', key: 'c0/node-0' }
  const ended = async (run: string): Promise<ActionRun> => {
    for (;;) {
      const now = (await hub.actions.getRun(run))!
      if (now.finishedAt) return now
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  const ask = (action: string, who: string, entity: unknown, inputs: object = {}) => call<ActionRun>(`/v1/actions/${action}/run`, who, 'POST', { ...(entity ? { entity } : {}), inputs })
  const run = await ask('restart', ASKER, workload(0), { reason: 'It holds an old secret.' })
  await ended((await ask('ping', LEAD, node)).id)
  await ended((await ask('drain', LEAD, node)).id)
  const batch = await call<{ id: string }>('/v1/actions/restart/batch', ASKER, 'POST', { entities: [workload(1), workload(2), workload(3)], inputs: { reason: 'A new image.' } })
  const set = await call<{ id: string }>('/v1/change-sets', ASKER, 'POST', { title: 'Move the till to the new cluster', note: 'Restarts first, then a look at the node.', items: [{ action: 'restart', entity: workload(4), inputs: { reason: 'The move' } }, { action: 'restart', entity: workload(5), inputs: { reason: 'The move' } }] })
  const schedule = await call<{ id: string }>('/v1/schedules', LEAD, 'POST', { action: 'ping', title: 'Ping the first node', inputs: {}, target: { entity: node }, cadence: { every: 'day', at: '06:00', tz: 'America/Chicago' } })
  const query = await call<{ id: string }>('/v1/queries', LEAD, 'POST', { title: 'Workloads that are down', spec: { sources: [{ blueprint: 'k8s_workload', clauses: [] }], columns: ['title', 'health', 'replicas'] } })
  const made = await ended((await ask('new_report', LEAD, null, { title: 'Weekly estate', home: 'system:sys-0', layout: `---\ndata:\n  workloads: { query: ${query.id} }\n---\n\n# Weekly estate\n\n\`\`\`stats\ndata: workloads\nitems:\n  - { name: count, title: Workloads, of: count }\n\`\`\`\n\n\`\`\`table\ndata: workloads\nlimit: 10\n\`\`\`\n` })).id)
  if (made.state !== 'succeeded') throw new Error(`the report: ${JSON.stringify(made)}`)
  const [first] = (await hub.db.query<{ key: string }>('SELECT key FROM entities WHERE blueprint = $1', [REPORT_BLUEPRINT])).rows
  const edition = await ended((await ask('publish_report', LEAD, { blueprint: REPORT_BLUEPRINT, key: first!.key })).id)
  if (edition.state !== 'succeeded') throw new Error(`the edition: ${JSON.stringify(edition)}`)
  for (const i of [0, 1, 2]) await call(`/v1/mine/stars/k8s_workload/${encodeURIComponent(workload(i).key)}`, LEAD, 'PUT')

  // One program with its apps, which the ground view and the map read.
  const relation = (target: string) => ({ [target]: { target } })
  const put = (id: string, title: string, spec: object) => call(`/v1/blueprints/${id}`, LEAD, 'PUT', { id, title, fields: {}, relations: {}, ...spec })
  await put('program', 'Program', {})
  await put('holder', 'Holder', {})
  await put('app', 'App', { ground: { guards: ['has_tests'] }, fields: { has_tests: { type: 'boolean', title: 'Has tests' } }, relations: { ...relation('program'), owner: { target: 'holder' } } })
  await put('app_run', 'Running app', { relations: { ...relation('app'), ...relation('environment') } })
  await put('program', 'Program', { map: { places: 'environment', plots: { blueprint: 'app', holder: 'program', placedBy: { blueprint: 'app_run', plot: 'app', place: 'environment' } } } })
  const create = (blueprint: string, key: string, relations: object, fields: object = {}) => call('/v1/entities', LEAD, 'POST', { blueprint, key, title: key, fields, relations })
  const [place] = (await hub.db.query<{ key: string }>('SELECT key FROM entities WHERE blueprint = $1 ORDER BY key', ['environment'])).rows
  await create('holder', OWNER, {})
  await call('/v1/access/person', LEAD, 'PUT', { blueprint: 'holder', owns: [{ as: 'owner', path: '<-owner' }, { as: 'program', path: '<-owner.program' }, { as: 'runner', path: '<-owner.<-app' }] })
  for (const program of ['till', 'stock']) {
    await create('program', program, {})
    for (const n of [1, 2, 3]) {
      await create('app', `${program}-${n}`, { program, owner: OWNER }, { has_tests: n < 3 })
      await create('app_run', `${program}-${n}@${place!.key}`, { app: `${program}-${n}`, environment: place!.key })
    }
  }
  await call('/v1/access/previews', LEAD, 'PUT', { garden: { open: 'people', people: [GARDENER] } })
  await hub.deriver.backfill()
  return { run: run.id, batch: batch.id, set: set.id, schedule: schedule.id, query: query.id, report: first!.key }
}

// The web app offers a reload when the hub's version is not its own.
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }
const args = process.argv.slice(2)
const stay = args[0] === '--serve' ? Number(args[1]) : 0
const data = mkdtempSync(join(tmpdir(), 'orrery-page-tops-'))
await onServer(`CREATE DATABASE ${DATABASE}`)
const hook = createServer((req, res) => void res.writeHead(Number(req.url!.slice(1))).end('done'))
hook.listen(0, '127.0.0.1')
await once(hook, 'listening')
let failed = 1
try {
  const url = new URL(BASE_URL)
  url.pathname = `/${DATABASE}`
  const hub = await createHub(loadConfig({ DATABASE_URL: url.toString(), DATA_DIR: data, AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.org' }), version)
  if (!hub.webDir) throw new Error('no web app is built: run npm run build first')
  const made = await seed(hub, `http://127.0.0.1:${(hook.address() as AddressInfo).port}`)
  const web = serve({ fetch: (req) => hub.app.fetch(req, { surface: 'session' }), port: stay, hostname: '127.0.0.1' })
  if (!web.listening) await once(web, 'listening')
  const as = async (who: string, port: number) => {
    const server = serve({ fetch: (req) => hub.app.fetch(new Request(req, { headers: { ...Object.fromEntries(req.headers), 'x-forwarded-email': who } }), { surface: 'session' }), port, hostname: '127.0.0.1' })
    if (!server.listening) await once(server, 'listening')
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
  }
  const garden = await as(GARDENER, stay && stay + 1)
  const owner = await as(OWNER, stay && stay + 2)
  const base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
  if (stay) {
    console.log(base, JSON.stringify(made))
    await once(process, 'SIGINT')
  } else {
    const names = Object.entries(made).flatMap(([name, value]) => ['-var', `${name}=${encodeURIComponent(String(value))}`])
    const run = spawn('go', ['tool', 'pagetops', '-base', base, '-on', `gardener=${garden.url}`, '-on', `owner=${owner.url}`, '-header', `X-Forwarded-Email=${LEAD}`, '-header', 'X-Forwarded-Groups=Admin', '-views', `src/shared/routes.ts=\\{ page: '([\\w-]+)'(?:;[^}]*)? \\}\\n`, ...names, ...args], { cwd: ROOT, stdio: 'inherit' })
    ;[failed] = (await once(run, 'exit')) as [number]
  }
  web.close()
  garden.server.close()
  owner.server.close()
  await hub.close()
} finally {
  hook.close()
  await onServer(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`)
  rmSync(data, { recursive: true, force: true })
}
process.exit(failed)
