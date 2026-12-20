import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FoldPlan } from '../shared/api.ts'
import type { Entity } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

// A fold on a hub too busy to derive what it moved before the next read: a list is answered from the stored rows, so
// every entity the fold moved must still be in them the moment the fold answers. The estate's own names: Platform is
// a department and a team, Payments and Billing are departments alone, Web is a team alone.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub

const body = (v: unknown) => ({ body: JSON.stringify(v) })
const put = (v: unknown) => ({ method: 'PUT', ...body(v) })
const post = (v: unknown) => ({ method: 'POST', ...body(v) })
const patch = (v: unknown) => ({ method: 'PATCH', ...body(v) })
const admin = (path: string, init?: RequestInit) =>
  Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'ada@example.com', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const ok = async (r: Response | Promise<Response>, status = 200): Promise<void> => {
  const res = await r
  if (res.status !== status) throw new Error(`${res.status}: ${await res.text()}`)
}
const list = async (query: string): Promise<{ total: number; entities: Entity[] }> => json(await admin(`/v1/entities?${query}`))
const ids = async (query: string): Promise<string[]> => (await list(query)).entities.map((e) => e.id).sort()
const stored = async (): Promise<number> => Number((await hub.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM derived WHERE blueprint = 'team'`)).rows[0]!.n)

const MARK = { field: 'level', value: 'department' }

beforeAll(async () => {
  // Nothing but a single entity is derived on a request, as on a hub whose kinds are too large for one.
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', DERIVE_INLINE_MAX: '1' })
  hub = await createHub(config, 'test', { reset: true })
  await admin('/v1/whoami')

  const fields = { level: { type: 'string' }, cost_center: { type: 'string' } }
  await ok(admin('/v1/blueprints/team', put({ title: 'Team', fields, relations: { parent: { target: 'team', many: false } } })))
  await ok(admin('/v1/blueprints/department', put({ title: 'Department', fields, relations: { parent: { target: 'department', many: false } } })))
  await ok(admin('/v1/blueprints/service', put({ title: 'Service', fields: {}, relations: { sponsor: { target: 'department', many: false } } })))

  const make = (blueprint: string, key: string, title: string, values: Record<string, unknown> = {}) => ok(admin('/v1/entities', post({ blueprint, key, title, fields: values })), 201)
  await make('department', '1', 'Platform', { level: 'department', cost_center: 'CC-1' })
  await make('department', 'payments', 'Payments', { level: 'department', cost_center: 'CC-2' })
  await make('department', 'billing', 'Billing', { level: 'department', cost_center: 'CC-3' })
  await make('team', 'platform', 'Platform team', { level: 'team' })
  await make('team', 'web', 'Web', { level: 'team' })
  await make('service', 'beacon', 'Beacon')
  await ok(admin('/v1/entities/department/billing', patch({ relations: { parent: 'payments' } })))
  await ok(admin('/v1/entities/service/beacon', patch({ relations: { sponsor: 'billing' } })))
  for (let i = 0; i < 8 && (await hub.deriver.depth()); i++) await hub.deriver.drain()
})

afterAll(async () => {
  await hub.close()
})

describe('a fold on a hub that derives nothing on the request', () => {
  it('lists every entity it moved from the moment it answers', async () => {
    expect(await ids('blueprint=department')).toEqual(['department:1', 'department:billing', 'department:payments'])
    const res = await admin('/v1/model/fold', post({ from: 'department', into: 'team', keys: { '1': 'platform' }, mark: MARK }))
    const plan = await json<FoldPlan>(res)
    expect(res.status, JSON.stringify(plan)).toBe(200)
    expect(plan).toMatchObject({ moved: 2, merged: [{ from: '1', into: 'platform' }] })

    // Nothing has been derived since: the rows the lists read are the ones the fold left.
    expect(await hub.deriver.depth()).toBeGreaterThan(0)
    expect(await stored()).toBe(4)
    expect(await ids('blueprint=department')).toEqual(['team:billing', 'team:payments', 'team:platform'])
    expect((await list('blueprint=department&limit=1')).total).toBe(3)
    expect(await ids(`blueprint=team&filter=${encodeURIComponent(JSON.stringify({ field: 'level', op: 'eq', value: 'department' }))}`)).toEqual(['team:billing', 'team:payments', 'team:platform'])
    expect(await ids(`blueprint=department&filter=${encodeURIComponent(JSON.stringify({ field: 'cost_center', op: 'eq', value: 'CC-3' }))}`)).toEqual(['team:billing'])
    expect(await ids('blueprint=team')).toEqual(['team:billing', 'team:payments', 'team:platform', 'team:web'])
  })

  it('shows a moved entity as it is now, never as its stored row was', async () => {
    const billing = (await list('blueprint=department')).entities.find((e) => e.id === 'team:billing')!
    expect((billing.relations.parent ?? []).map((r) => `${r.blueprint}:${r.key}`)).toEqual(['team:payments'])
    const one = await json<Entity>(await admin('/v1/entities/department/billing'))
    expect(one.id).toBe('team:billing')
    expect((one.relations.parent ?? []).map((r) => `${r.blueprint}:${r.key}`)).toEqual(['team:payments'])
  })

  it('reads the same once everything is derived again', async () => {
    for (let i = 0; i < 8 && (await hub.deriver.depth()); i++) await hub.deriver.drain()
    expect(await hub.deriver.depth()).toBe(0)
    expect(await stored()).toBe(4)
    expect(await ids('blueprint=department')).toEqual(['team:billing', 'team:payments', 'team:platform'])
    const service = await json<Entity>(await admin('/v1/entities/service/beacon'))
    expect((service.relations.sponsor ?? []).map((r) => `${r.blueprint}:${r.key}`)).toEqual(['team:billing'])
    const kept = await hub.db.query<{ key: string; derived_at: Date; fingerprint: string | null }>(`SELECT key, derived_at, fingerprint FROM derived WHERE blueprint = 'team' ORDER BY key`)
    for (const row of kept.rows) {
      expect(row.derived_at.getTime(), row.key).toBeGreaterThan(0)
      expect(row.fingerprint, row.key).not.toBeNull()
    }
  })
})
