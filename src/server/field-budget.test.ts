import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import type { ChangesResponse, EntitiesResponse, EntityPageResponse, QueryResult } from '../shared/api.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let token = ''

const session = (path: string, init?: RequestInit) => hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } }, { surface: 'session' })
const machine = (path: string, init?: RequestInit) => hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...init?.headers } }, { surface: 'machine' })
const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const body = (v: unknown) => ({ body: JSON.stringify(v) })

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await hub.deriver.drain()
}

async function snapshot(entities: unknown[]): Promise<void> {
  const run = await json<{ id: string }>(await machine('/v1/ingest/runs', { method: 'POST', ...body({ mode: 'snapshot', scope: 'all' }) }))
  expect([200, 207]).toContain((await machine(`/v1/ingest/runs/${run.id}/entities`, { method: 'PUT', ...body({ entities }) })).status)
  expect((await machine(`/v1/ingest/runs/${run.id}/commit`, { method: 'POST' })).status).toBe(200)
  await settle()
}

// A subscription's own monthly budget, pushed beside its cost, with a look band the blueprint sets and an entity may change.
const own = { max: { field: 'budget_month_cents' }, look: { field: 'budget_look', default: 0.1 } }
const subscription = {
  id: 'subscription',
  title: 'Subscription',
  fields: {
    cost_month_cents: { type: 'number', title: 'Cost this month', budget: { ...own, forecast: 'forecast_month_cents' } },
    cost_last_month_cents: { type: 'number', title: 'Cost last month', budget: own },
    forecast_month_cents: { type: 'number', title: 'Forecast to month end' },
    budget_month_cents: { type: 'number', title: 'Monthly budget' },
    budget_look: { type: 'number', title: 'Look band' },
    month_light: { type: 'enum', title: 'This month', light: 'cost_month_cents' },
    last_month_light: { type: 'enum', title: 'Last month', light: 'cost_last_month_cents' },
  },
  relations: {},
}

const sub = (key: string, fields: Record<string, number>) => ({ blueprint: 'subscription', key, title: key, fields })
const entity = async (key: string) => json<EntityPageResponse>(await session(`/v1/entities/subscription/${key}`))

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'none' })
  hub = await createHub(config, 'test', { reset: true })
  expect((await session('/v1/blueprints/subscription', { method: 'PUT', ...body(subscription) })).status).toBe(200)
  await hub.sources.save('billing', { title: 'Billing', class: 'pusher', blueprints: ['subscription'], cadence: '1h', grace: { runs: 1, duration: '0' } })
  token = (await hub.sources.issueToken('source', 'billing pusher', { source: 'billing' })).token
  await snapshot([
    sub('editor', { cost_month_cents: 30000, cost_last_month_cents: 61000, budget_month_cents: 59000 }),
    sub('notes', { cost_month_cents: 950, cost_last_month_cents: 400, budget_month_cents: 1000 }),
    sub('chat', { cost_month_cents: 950, cost_last_month_cents: 400, budget_month_cents: 1000, budget_look: 0.01 }),
    sub('drive', { cost_month_cents: 100, cost_last_month_cents: 100, budget_month_cents: 1000, forecast_month_cents: 1400 }),
    sub('mail', { cost_month_cents: 100 }),
  ])
})

afterAll(async () => {
  await hub.close()
})

describe('a budget each entity holds', () => {
  it('lights each entity against its own amount, this month and last', async () => {
    expect((await entity('editor')).fields).toMatchObject({ month_light: 'on_track', last_month_light: 'off_track' })
    expect((await entity('notes')).fields).toMatchObject({ month_light: 'look', last_month_light: 'on_track' })
  })

  it('takes the look band an entity holds over the blueprint default', async () => {
    expect((await entity('chat')).fields.month_light).toBe('on_track')
  })

  it('looks when the forecast passes the bound', async () => {
    expect((await entity('drive')).fields).toMatchObject({ month_light: 'look', last_month_light: 'on_track' })
  })

  it('lights nothing where the entity holds no budget', async () => {
    expect((await entity('mail')).fields.month_light ?? null).toBeNull()
  })

  it('is filtered and sorted on as any field is', async () => {
    const filter = encodeURIComponent(JSON.stringify({ field: 'month_light', op: 'eq', value: 'look' }))
    const looked = await json<EntitiesResponse>(await session(`/v1/entities?blueprint=subscription&filter=${filter}`))
    expect(looked.entities.map((e) => e.key).sort()).toEqual(['drive', 'notes'])
    const sorted = await json<EntitiesResponse>(await session('/v1/entities?blueprint=subscription&sort=last_month_light'))
    expect(sorted.entities.map((e) => e.fields.last_month_light).filter(Boolean)).toEqual(['off_track', 'on_track', 'on_track', 'on_track'])
  })

  it('is a column of a query', async () => {
    const answer = await json<QueryResult>(await session('/v1/query', { method: 'POST', ...body({ sources: [{ blueprint: 'subscription', clauses: [{ field: 'last_month_light', op: 'eq', value: 'off_track' }] }], columns: ['title', 'month_light', 'last_month_light'] }) }))
    expect(answer.rows.map((r) => r.values)).toEqual([['editor', 'on_track', 'off_track']])
  })

  it('records a light that moves, and not one that comes', async () => {
    await snapshot([
      sub('editor', { cost_month_cents: 58000, cost_last_month_cents: 61000, budget_month_cents: 59000 }),
      sub('notes', { cost_month_cents: 950, cost_last_month_cents: 400, budget_month_cents: 1000 }),
      sub('chat', { cost_month_cents: 950, cost_last_month_cents: 400, budget_month_cents: 1000, budget_look: 0.01 }),
      sub('drive', { cost_month_cents: 100, cost_last_month_cents: 100, budget_month_cents: 1000, forecast_month_cents: 1400 }),
      sub('mail', { cost_month_cents: 100, budget_month_cents: 50 }),
    ])
    expect((await entity('editor')).fields.month_light).toBe('look')
    expect((await entity('mail')).fields.month_light).toBe('off_track')
    const rows = (await json<ChangesResponse>(await session('/v1/changes?kind=entity.light&limit=50'))).changes
    expect(rows.map((r) => [r.key, r.detail])).toEqual([['editor', { field: 'month_light', of: 'cost_month_cents', from: 'on_track', to: 'look' }]])
  })

  it('moves with the budget a person changes on the blueprint', async () => {
    const changed = { ...subscription, fields: { ...subscription.fields, cost_month_cents: { ...subscription.fields.cost_month_cents, budget: { max: 100000 } } } }
    expect((await session('/v1/blueprints/subscription', { method: 'PUT', ...body(changed) })).status).toBe(200)
    await settle()
    expect((await entity('mail')).fields.month_light).toBe('on_track')
    expect((await session('/v1/blueprints/subscription', { method: 'PUT', ...body(subscription) })).status).toBe(200)
    await settle()
    expect((await entity('mail')).fields.month_light).toBe('off_track')
  })
})

describe('a budget the hub refuses', () => {
  const refused = async (fields: Record<string, unknown>) => {
    const res = await session('/v1/blueprints/refused', { method: 'PUT', ...body({ id: 'refused', title: 'Refused', fields, relations: {} }) })
    expect(res.status).toBe(400)
    return (await json<{ error: string }>(res)).error
  }

  it('names a bound that is not a number field', async () => {
    expect(await refused({ cost: { type: 'number', budget: { max: { field: 'owner' } } }, owner: { type: 'string' } })).toMatch(/not a number field/)
  })

  it('names a look band that is not a share', async () => {
    expect(await refused({ cost: { type: 'number', budget: { max: 10, look: 10 } } })).toMatch(/share of the bound/)
  })

  it('names a light whose number has no budget', async () => {
    expect(await refused({ cost: { type: 'number' }, lit: { type: 'enum', light: 'cost' } })).toMatch(/has no budget/)
  })

  it('names a light that is not an enum', async () => {
    expect(await refused({ cost: { type: 'number', budget: { max: 1 } }, lit: { type: 'string', light: 'cost' } })).toMatch(/a light is an enum/)
  })
})
