import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ActionRun } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { LIGHT_MARK, LIGHT_MOVED_EVENT, LIGHT_TRIES, LightEvents, type LightEventsDeps } from './light-events.ts'
import { createLogger } from './log.ts'
import { markOf } from './log-mark.ts'
import { Triggers } from './triggers.ts'

// Orchard decision 1015, point 3: a light that changes is an event, so a review starts when a number crosses its budget.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let lights: LightEvents
let source = ''
let broker = ''

const body = (v: unknown) => ({ body: JSON.stringify(v) })
const as = (email: string, groups: string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const ada = as('ada@example.com', 'Admin')
const bob = as('bob@example.com', 'User')
const cy = as('cy@example.com', 'User')
const machine = (bearer: string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...init?.headers } }, { surface: 'machine' }))

/** A pass of its own over the hub's log, as a hub that has just taken the lead runs it. */
const passer = (more: Partial<LightEventsDeps> = {}) => new LightEvents({ db: hub.db, triggers: hub.triggers, reader: hub.reader, blueprints: hub.blueprints, log: createLogger('light-events'), ...more })
/** Every row reads as settled, so a pass moves its mark past all of them. */
const settle = () => hub.db.query(`UPDATE changes SET logged_at = now() - interval '5 minutes', at = now() - interval '5 minutes'`)
const runsOf = async (action: string) => {
  const { rows } = await hub.db.query<{ id: string }>('SELECT id FROM action_runs WHERE action = $1 ORDER BY created_at, id', [action])
  return Promise.all(rows.map(async (r) => (await hub.actions.getRun(r.id)) as ActionRun))
}
/** What the source last said of each entity: a write holds the entity whole, so each push says it again. */
const said: Record<string, Record<string, unknown>> = {}
const push = async (key: string, now: Record<string, unknown>, blueprint = 'service') => {
  const fields = (said[`${blueprint}/${key}`] = { ...said[`${blueprint}/${key}`], ...now })
  const res = await machine(source)(`/v1/ingest/entities/${blueprint}/${key}`, { method: 'PUT', ...body({ title: `The ${key}`, fields }) })
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  for (let i = 0; i < 4; i++) await hub.deriver.drain()
}
const review = {
  title: 'Open a review',
  access: { everyone: true },
  inputs: {
    entity: { type: 'string', required: true },
    event: { type: 'string' },
    blueprint: { type: 'string' },
    key: { type: 'string' },
    title: { type: 'string' },
    number: { type: 'string' },
    light: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    value: { type: 'number' },
    max: { type: 'number' },
    min: { type: 'number' },
    team: { type: 'string' },
    margin: { type: 'string' },
  },
  backend: { type: 'caller' },
  on: [{ event: LIGHT_MOVED_EVENT, where: { number: 'errors', to: 'off_track' }, as: 'bob@example.com' }],
}
const save = async (id: string, more: Record<string, unknown> = {}) => {
  const res = await ada(`/v1/actions/${id}`, { method: 'PUT', ...body({ ...review, ...more }) })
  expect(res.status, await res.clone().text()).toBe(200)
}
const drop = async (id: string) => expect((await ada(`/v1/actions/${id}`, { method: 'DELETE' })).status).toBeLessThan(300)

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  for (const who of [ada, bob, cy]) await who('/v1/whoami')
  const onlyAda = { grants: [{ values: ['ada@example.com'] }] }
  const errors = { errors: { type: 'number', budget: { max: { field: 'errors_budget', default: 100 } } }, errors_budget: { type: 'number' }, errors_light: { type: 'enum', light: 'errors' } }
  const model: Record<string, Record<string, unknown>> = {
    // `min` is a field here and no bound of the budget: the event's own `min` is what an input of that name takes.
    service: { title: 'Service', fields: { ...errors, team: { type: 'string' }, min: { type: 'number' }, margin: { type: 'string', access: onlyAda } } },
    vault: { title: 'Vault', fields: errors, access: onlyAda },
    gauge: { title: 'Gauge', fields: { ...errors, errors: { ...errors.errors, access: onlyAda } } },
    plan: { title: 'Plan', fields: { ...errors, errors_budget: { type: 'number', access: onlyAda } } },
    diary: { title: 'Diary', fields: errors, timeline: onlyAda },
  }
  for (const [id, bp] of Object.entries(model)) {
    const res = await ada(`/v1/blueprints/${id}`, { method: 'PUT', ...body({ relations: {}, ...bp }) })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
  }
  await hub.sources.save('estate', { title: 'The estate', class: 'pusher', blueprints: Object.keys(model), deleteGrant: [], cadence: null })
  source = (await hub.sources.issueToken('source', 'estate', { source: 'estate' })).token
  expect((await ada('/v1/sources/broker', { method: 'PUT', ...body({ title: 'Broker', class: 'event', blueprints: [], events: true }) })).status).toBe(200)
  broker = (await hub.sources.issueToken('source', 'broker', { source: 'broker' })).token
  await save('review')
  // A light that moved before the hub's first pass.
  await push('pricing', { errors: 1, errors_budget: 10 })
  await push('pricing', { errors: 20 })
  lights = passer()
})

// Each test starts from a log read to its end.
beforeEach(async () => {
  await settle()
  await lights.pass()
})

afterAll(async () => {
  await hub.close()
})

describe('a budget light that moves', () => {
  it('starts nothing for what moved before the first pass', async () => {
    expect((await hub.db.query(`SELECT 1 FROM changes WHERE kind = 'entity.light'`)).rowCount).toBe(1)
    expect(await passer().pass()).toBe(0)
    expect(await runsOf('review')).toEqual([])
  })

  it('starts one run as it goes off track, with what the event says in its inputs, and none while it stays there', async () => {
    await push('checkout', { errors: 1, errors_budget: 10, team: 'payments', min: 7, margin: 'thin' })
    await push('checkout', { errors: 12 })
    expect(await lights.pass()).toBe(1)
    const [run, ...rest] = await runsOf('review')
    expect(rest).toEqual([])
    expect(run).toMatchObject({ by: 'bob@example.com', event: LIGHT_MOVED_EVENT, through: 'orrery' })
    const { rows } = await hub.db.query<{ id: string }>(`SELECT max(id) AS id FROM changes WHERE kind = 'entity.light'`)
    // The entity's own `min` never stands in for a bound the budget does not set, and bob may not see its margin.
    expect(run!.inputs).toEqual({ entity: 'service/checkout', event: `light-${rows[0]!.id}`, blueprint: 'service', key: 'checkout', title: 'The checkout', number: 'errors', light: 'errors_light', from: 'on_track', to: 'off_track', value: 12, max: 10, min: null, team: 'payments', margin: null })
    await push('checkout', { errors: 15 })
    expect(await lights.pass()).toBe(0)
    expect(await runsOf('review')).toHaveLength(1)
  })

  it('starts a second run when it comes back on track and goes off again', async () => {
    await push('checkout', { errors: 2 })
    // Back on track is an event too, and the action's where does not take it.
    expect(await lights.pass()).toBe(1)
    expect(await runsOf('review')).toHaveLength(1)
    await push('checkout', { errors: 30 })
    await lights.pass()
    expect((await runsOf('review')).map((r) => r.inputs.value)).toEqual([12, 30])
  })

  it('starts nothing for a row read again, by this hub or the next, and passes it once it settles', async () => {
    await push('checkout', { errors: 2 })
    await push('checkout', { errors: 31 })
    const before = await markOf(hub.db, LIGHT_MARK)
    expect(await lights.pass()).toBe(2)
    expect(await runsOf('review')).toHaveLength(3)
    expect(await lights.pass()).toBe(0)
    // A hub that takes the lead holds no memory of the rows that have not settled.
    expect(await passer().pass()).toBe(2)
    expect(await runsOf('review')).toHaveLength(3)
    expect(await markOf(hub.db, LIGHT_MARK)).toBe(before)
    await settle()
    await lights.pass()
    expect(BigInt(await markOf(hub.db, LIGHT_MARK))).toBeGreaterThan(BigInt(before))
    expect(await passer().pass()).toBe(0)
  })

  it('fills an input from a field the person named may see, for whoever that is', async () => {
    await save('review_all', { on: [{ ...review.on[0], as: 'ada@example.com' }] })
    await push('search', { errors: 1, errors_budget: 10, margin: 'thin' })
    await push('search', { errors: 11 })
    await lights.pass()
    expect((await runsOf('review_all')).map((r) => r.inputs)).toEqual([expect.objectContaining({ entity: 'service/search', margin: 'thin' })])
    expect((await runsOf('review')).at(-1)!.inputs).toMatchObject({ entity: 'service/search', margin: null })
    await drop('review_all')
  })

  it('starts nothing for a person who may not see the entity, its number, a bound, or what happened to it, and is passed over', async () => {
    const before = (await runsOf('review')).length
    const refused: string[] = []
    const log = { ...createLogger('triggers'), warn: (_: string, facts?: Record<string, unknown>) => void refused.push(String(facts?.reason)) } as ReturnType<typeof createLogger>
    const triggers = new Triggers({ db: hub.db, actions: hub.actions, identityFor: (email) => hub.people().find((p) => p.name === email) ?? null, viewOf: (who) => hub.visibility.view(who), log })
    for (const blueprint of ['vault', 'gauge', 'plan', 'diary']) {
      await push('east', { errors: 1, errors_budget: 10 }, blueprint)
      await push('east', { errors: 11 }, blueprint)
    }
    const pass = passer({ triggers })
    expect(await pass.pass()).toBe(4)
    expect(await runsOf('review')).toHaveLength(before)
    expect(refused).toEqual([expect.stringContaining('may not see vault/east'), expect.stringContaining('may not see "errors" of gauge/east'), expect.stringContaining('may not see "errors_light" of plan/east'), expect.stringContaining('may not see what happened to diary/east')])
    await settle()
    await pass.pass()
    expect(await passer().pass()).toBe(0)
  })

  it('holds its mark while the database fails, and starts the run once it answers', async () => {
    const before = (await runsOf('review')).length
    await push('orders', { errors: 1, errors_budget: 10 })
    await push('orders', { errors: 11 })
    await settle()
    const mark = await markOf(hub.db, LIGHT_MARK)
    let down = true
    const pass = passer({ triggers: { startedBy: (type) => hub.triggers.startedBy(type), take: async (...args) => (down ? Promise.reject(new pg.DatabaseError('the database is starting up', 0, 'error')) : hub.triggers.take(...args)) } })
    for (let i = 0; i < LIGHT_TRIES + 2; i++) await expect(pass.pass()).rejects.toThrow('starting up')
    expect(await markOf(hub.db, LIGHT_MARK)).toBe(mark)
    down = false
    expect(await pass.pass()).toBe(1)
    expect(await runsOf('review')).toHaveLength(before + 1)
  })

  it('lets go of a row that fails on every try for a reason of its own', async () => {
    await push('orders', { errors: 1 })
    await settle()
    const pass = passer({ triggers: { startedBy: (type) => hub.triggers.startedBy(type), take: () => Promise.reject(new TypeError('a fault')) } })
    for (let i = 1; i < LIGHT_TRIES; i++) await expect(pass.pass()).rejects.toThrow('a fault')
    expect(await pass.pass()).toBe(1)
    expect(await passer().pass()).toBe(0)
  })

  it('finds the run of a hub that stopped right after writing it', async () => {
    const before = (await runsOf('review')).length
    await push('orders', { errors: 12 })
    const actions = { list: () => hub.actions.list(), request: async (...args: Parameters<Hub['actions']['request']>) => (await hub.actions.request(...args), Promise.reject(new Error('the hub stopped'))) }
    const stopping = new Triggers({ db: hub.db, actions, identityFor: (email) => hub.people().find((p) => p.name === email) ?? null, viewOf: (who) => hub.visibility.view(who), log: createLogger('triggers') })
    await expect(passer({ triggers: stopping }).pass()).rejects.toThrow('the hub stopped')
    expect(await runsOf('review')).toHaveLength(before + 1)
    await lights.pass()
    expect(await runsOf('review')).toHaveLength(before + 1)
  })

  it('passes its rows over while no action names it, so one named later starts nothing for them', async () => {
    const before = (await runsOf('review')).length
    await drop('review')
    await push('orders', { errors: 1 })
    await push('orders', { errors: 12 })
    await settle()
    expect(await lights.pass()).toBe(0)
    await save('review')
    expect(await lights.pass()).toBe(0)
    expect(await runsOf('review')).toHaveLength(before)
  })
})

describe('the door for events', () => {
  it('takes no event of the hub\'s own lights from a sender, and none of the list it came in', async () => {
    const before = (await runsOf('review')).length
    const forged = { specversion: '1.0', id: 'light-1', source: 'orrery', type: LIGHT_MOVED_EVENT, data: { entity: 'service/checkout', number: 'errors', to: 'off_track' } }
    for (const type of [LIGHT_MOVED_EVENT, 'orrery.light.made']) {
      const res = await machine(broker)('/v1/ingest/events', { method: 'POST', ...body([{ ...forged, type: 'com.example.item.moved' }, { ...forged, type }]) })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: expect.stringContaining('the hub alone makes'), index: 1 })
    }
    expect(await runsOf('review')).toHaveLength(before)
  })
})
