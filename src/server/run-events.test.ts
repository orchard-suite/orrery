import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ActionRun } from '../shared/model.ts'
import { loadConfig, parseProductTargets } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { createLogger } from './log.ts'
import { EntityEvents, ENTITIES_CHANGED_EVENT } from './entity-events.ts'
import { RunEvents, RUNS_ENDED_EVENT } from './run-events.ts'

// Orchard decision 1019, point 3: a product that tracks work waiting on a run hears when the run ended, as a hint
// that names it, and reads the run itself, as the person it reads for.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let reporter: string
let portal: string
let viewer: string

const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const as = (who: string, path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': who, 'x-forwarded-groups': who === 'admin@example.com' ? 'Admin' : 'User', ...init?.headers } }, { surface: 'session' }))
const machine = (path: string, token: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...init?.headers } }, { surface: 'machine' }))
/** Every row reads as settled, so a pass moves its mark past all of them. */
const settle = () => hub.db.query(`UPDATE changes SET logged_at = now() - interval '5 minutes', at = now() - interval '5 minutes'`)
const ask = async (who: string, action: string) => {
  const res = await as(who, `/v1/actions/${action}/run`, { method: 'POST', ...body({ inputs: {} }) })
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  return json<ActionRun>(res)
}

/** A product's event door that keeps each event it takes, or refuses them all. */
function door(status = 202) {
  const events: { source: string; type: string; id: string; data: { runs: string[] } }[] = []
  const post: typeof fetch = async (url, init) => {
    expect(String(url)).toBe('https://product.example.com/api/v1/events')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer app-token')
    expect(new Headers(init?.headers).get('content-type')).toBe('application/cloudevents+json')
    if (status < 300) events.push(JSON.parse(String(init?.body)))
    return new Response(status < 300 ? '{}' : 'down', { status })
  }
  const ended = new RunEvents({ db: hub.db, log: createLogger('run-events'), post }, [{ url: 'https://product.example.com/api/v1/events', token: async () => 'app-token', source: 'app:hub-app' }])
  return { events, ended }
}

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.com' })
  hub = await createHub(config, '9.9.9', { reset: true })
  const admin = { admin: true, permissions: [] }
  await hub.access.saveRole('operator', { title: 'Operator', permissions: ['actions.report'] }, admin)
  await hub.access.saveRole('portal', { title: 'Portal', permissions: ['actions.list'] }, admin)
  await hub.access.saveRole('viewer', { title: 'Viewer', permissions: [] }, admin)
  await hub.access.addUser('ada@example.com', ['viewer'], admin)
  reporter = (await hub.sources.issueToken('access', 'workflow', { role: 'operator' })).token
  portal = (await hub.sources.issueToken('access', 'portal', { role: 'portal' })).token
  viewer = (await hub.sources.issueToken('access', 'viewer', { role: 'viewer' })).token
  expect((await as('admin@example.com', '/v1/actions/apply', { method: 'PUT', ...body({ title: 'Apply', inputs: {}, backend: { type: 'caller' }, access: { everyone: true } }) })).status).toBe(200)
  expect((await as('admin@example.com', '/v1/actions/gated', { method: 'PUT', ...body({ title: 'Gated', inputs: {}, approval: true, backend: { type: 'caller' }, access: { everyone: true } }) })).status).toBe(200)
})

afterAll(async () => {
  await hub.close()
})

describe('products told when runs ended', () => {
  it('hear nothing while no run ended', async () => {
    await ask('ada@example.com', 'gated')
    await settle()
    const d = door()
    expect(await d.ended.pass()).toBe(0)
    expect(d.events).toEqual([])
  })

  it('hear each run that ended, in any end state, by id alone, once', async () => {
    const applied = await ask('ada@example.com', 'apply')
    const done = await machine(`/v1/action-runs/${applied.id}/report`, reporter, { method: 'POST', ...body({ state: 'succeeded', summary: 'applied' }) })
    expect(done.status, await done.clone().text()).toBe(200)
    const gated = await ask('ada@example.com', 'gated')
    expect((await as('admin@example.com', `/v1/action-runs/${gated.id}/decline`, { method: 'POST', ...body({ reason: 'not now' }) })).status).toBe(200)
    const withdrawn = await ask('ada@example.com', 'gated')
    expect((await as('ada@example.com', `/v1/action-runs/${withdrawn.id}/withdraw`, { method: 'POST', ...body({}) })).status).toBe(200)
    const d = door()
    expect(await d.ended.pass()).toBe(3)
    expect(d.events).toHaveLength(1)
    expect(d.events[0]).toMatchObject({ source: 'app:hub-app', type: RUNS_ENDED_EVENT })
    expect(d.events[0]!.data).toEqual({ runs: [applied.id, gated.id, withdrawn.id] })
    // The rows are not settled yet, so they come up again; the hub told of them already.
    expect(await d.ended.pass()).toBe(0)
    await settle()
    expect(await d.ended.pass()).toBe(0)
    expect(d.events).toHaveLength(1)
  })

  it('tell a product again on the next pass when it did not take the event', async () => {
    const applied = await ask('ada@example.com', 'apply')
    await machine(`/v1/action-runs/${applied.id}/report`, reporter, { method: 'POST', ...body({ state: 'failed', summary: 'plan drifted' }) })
    const down = door(503)
    await expect(down.ended.pass()).rejects.toThrow('answered 503')
    const up = door()
    expect(await up.ended.pass()).toBe(1)
    expect(up.events[0]!.data.runs).toEqual([applied.id])
  })

  it('let a product read one run as the person it reads for: its state, how it ended, and its link', async () => {
    const applied = await ask('ada@example.com', 'apply')
    await machine(`/v1/action-runs/${applied.id}/report`, reporter, { method: 'POST', ...body({ state: 'succeeded', summary: 'applied', link: 'https://ci.example.com/runs/7' }) })
    const read = await machine(`/v1/action-runs/${applied.id}?for=${encodeURIComponent('ada@example.com')}`, portal)
    expect(read.status, await read.clone().text()).toBe(200)
    expect(await json(read)).toMatchObject({ id: applied.id, state: 'succeeded', summary: 'applied', link: 'https://ci.example.com/runs/7' })
    expect((await machine(`/v1/action-runs/${applied.id}?for=ada%40example.com`, viewer)).status).toBe(403)
    expect((await machine(`/v1/action-runs/nope?for=ada%40example.com`, portal)).status).toBe(404)
  })

  it('hear each entity that changed by blueprint and key, once, and nothing the hub held before the first pass', async () => {
    const admin = (path: string, init?: RequestInit) => as('admin@example.com', path, init)
    expect((await admin('/v1/blueprints/workload', { method: 'PUT', ...body({ title: 'Workload', fields: { health: { type: 'string' } }, relations: {} }) })).status).toBeLessThan(300)
    await hub.sources.save('estate', { title: 'The estate', class: 'pusher', blueprints: ['workload'], deleteGrant: [], cadence: null })
    const source = (await hub.sources.issueToken('source', 'estate', { source: 'estate' })).token
    const write = async (key: string, health: string) => expect((await machine(`/v1/ingest/entities/workload/${key}`, source, { method: 'PUT', ...body({ title: key, fields: { health } }) })).status).toBeLessThan(300)
    const events: { type: string; data: { entities: string[] } }[] = []
    const changed = new EntityEvents({ db: hub.db, log: createLogger('entity-events'), post: async (_url, init) => (events.push(JSON.parse(String(init?.body))), new Response('{}', { status: 202 })) }, [{ url: 'https://product.example.com/api/v1/events', token: async () => 'app-token', source: 'app:hub-app' }])
    // A product is never told of the whole catalog: what was written before the first pass is not named.
    await write('pricing-service', 'down')
    expect(await changed.pass()).toBe(0)
    await write('pricing-service', 'healthy')
    await write('pricing-service', 'healthy')
    await write('fee-report', 'healthy')
    expect(await changed.pass()).toBe(2)
    expect(events).toEqual([expect.objectContaining({ type: ENTITIES_CHANGED_EVENT, data: { entities: ['workload/pricing-service', 'workload/fee-report'] } })])
    await settle()
    expect(await changed.pass()).toBe(0)
    expect(events).toHaveLength(1)
  })

  it('read the products to tell from their own setting', () => {
    expect(parseProductTargets(undefined, 'RUN_EVENTS')).toEqual([])
    expect(() => parseProductTargets('[{"url":"nope"}]', 'RUN_EVENTS')).toThrow('RUN_EVENTS')
    expect(() => loadConfig({ DATABASE_URL, RUN_EVENTS: 'not json' })).toThrow('RUN_EVENTS is not JSON')
    expect(() => loadConfig({ DATABASE_URL, ENTITY_EVENTS: 'not json' })).toThrow('ENTITY_EVENTS is not JSON')
  })
})
