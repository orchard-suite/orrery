import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ActionRunResponse, ActionSchedule, EventsTakenResponse, TokenIssued, WhoAmIResponse } from '../shared/api.ts'
import { askedVia, askWords } from '../shared/asker.ts'
import type { ActionRun } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

// ORY-2003: a run that carries a person's name says what really asked for it, so only what they asked by hand reads as theirs alone.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const ADA = 'ada@example.com'

let hub: Hub
let product = ''
let broker = ''

const json = async <T>(r: Response): Promise<T> => (await r.json()) as T
const post = (v: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(v) })
const put = (v: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(v) })
const ada = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': ADA, 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const machine = (bearer: string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...init?.headers } }, { surface: 'machine' }))
const made = async <T>(r: Response | Promise<Response>): Promise<T> => {
  const res = await r
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  return json<T>(res)
}
const runOf = (id: string) => made<ActionRunResponse>(ada(`/v1/action-runs/${id}`))

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', VANTAGE_URL: 'https://vantage.example.org/' }), 'test', { reset: true })
  await ada('/v1/whoami')
  await made(ada('/v1/sources/broker', put({ title: 'Broker', class: 'event', blueprints: [], events: true })))
  broker = (await hub.sources.issueToken('source', 'broker', { source: 'broker' })).token
  await made(ada('/v1/roles/product', put({ title: 'Product', permissions: ['actions.ask'] })))
  const issued = await hub.sources.issueToken('access', 'portal', { role: 'product' })
  product = issued.token
  await made(ada(`/v1/tokens/${issued.id}/picture`, put({ icon: 'gitlab' })))
  const action = { title: 'Restart', inputs: {}, access: { everyone: true }, backend: { type: 'caller' }, on: [{ event: 'com.example.item.moved', as: ADA }] }
  await made(ada('/v1/actions/restart', put(action)))
  await made(ada('/v1/actions/keyed', put({ title: 'Give a key', inputs: {}, access: { everyone: true }, approval: true, backend: { type: 'caller' } })))
  // Only an action something else carries may be scheduled.
  await made(ada('/v1/sources/lan-runner', put({ title: 'LAN runner', class: 'runner', blueprints: [] })))
  await made(ada('/v1/actions/tidy', put({ title: 'Tidy', inputs: {}, access: { everyone: true }, schedule: { min: '1h' }, backend: { type: 'runner', runner: 'lan-runner', command: ['tidy'] } })))
})

afterAll(async () => {
  await hub.close()
})

describe('what the page beside Sprout reads', () => {
  it("names the estate's Vantage, and each run by what its action is called", async () => {
    expect((await made<WhoAmIResponse>(ada('/v1/whoami'))).vantage).toBe('https://vantage.example.org')
    const { id } = await made<ActionRun>(ada('/v1/actions/restart/run', post({ inputs: {} })))
    expect((await runOf(id)).actionTitle).toBe('Restart')
  })
})

describe('what asked for a run in a person\'s name', () => {
  it('is the person alone only where they asked in their own browser', async () => {
    const run = await made<ActionRun>(ada('/v1/actions/restart/run', post({ inputs: {} })))
    expect(run).toMatchObject({ by: ADA, byHand: true, through: null, event: null, schedule: null })
    expect(askedVia(run)).toBe('hand')
  })

  it('is their agent, where one asked with its own key', async () => {
    const key = await made<TokenIssued>(ada('/v1/me/tokens', post({ name: 'claude-code', host: 'laptop-1' })))
    const run = await made<ActionRun>(machine(key.token)('/v1/actions/restart/run', post({ inputs: {} })))
    expect(run).toMatchObject({ by: ADA, byHand: false, agent: 'claude-code on laptop-1' })
    expect(askedVia(run)).toBe('agent')
  })

  it('is the product that carried it, drawn by its logo', async () => {
    const asked = await made<ActionRun>(machine(product)('/v1/actions/restart/run', post({ for: ADA, inputs: {} })))
    const run = await runOf(asked.id)
    expect(run).toMatchObject({ by: ADA, byHand: false, through: 'portal', event: null, machines: { portal: 'gitlab' } })
    expect(askWords(run)).toBe(`portal, for ${ADA}`)
  })

  it('lets the product that asked take the ask back, and no other product', async () => {
    const [mine, other] = [machine(product), machine((await hub.sources.issueToken('access', 'desk', { role: 'product' })).token)]
    const asked = await made<ActionRun>(mine('/v1/actions/keyed/run', post({ for: ADA, inputs: {} })))
    expect(asked.state).toBe('awaiting')
    expect((await other(`/v1/action-runs/${asked.id}/withdraw`, post({}))).status).toBe(403)
    const gone = await made<ActionRun>(mine(`/v1/action-runs/${asked.id}/withdraw`, post({ reason: 'taken back' })))
    expect(gone.state).toBe('cancelled')
    expect(gone.log.at(-1)!.message).toBe('withdrawn by portal: taken back')
  })

  it('is the event, by its type, and not the source that sent it', async () => {
    const event = { specversion: '1.0', id: 'evt-1', source: 'https://work.example.com', type: 'com.example.item.moved', data: {} }
    const taken = await made<EventsTakenResponse>(machine(broker)('/v1/ingest/events', { ...post([event]), headers: { 'content-type': 'application/cloudevents-batch+json' } }))
    const run = await runOf(taken.runs[0]!.run)
    expect(run).toMatchObject({ by: ADA, byHand: false, event: 'com.example.item.moved', through: 'broker' })
    expect(askedVia(run)).toBe('event')
  })

  it('is the schedule that fired it, and the schedule itself says how it was asked for', async () => {
    const schedule = await made<ActionSchedule>(ada('/v1/schedules', post({ action: 'tidy', title: 'Nightly', inputs: {}, target: {}, cadence: { every: 'day', at: '06:00', tz: 'UTC' } })))
    expect(schedule).toMatchObject({ owner: ADA, agent: null, byHand: true })
    await made(ada(`/v1/schedules/${schedule.id}/approve`, post({})))
    await made(ada(`/v1/schedules/${schedule.id}/run`, post({})))
    const fired = await made<ActionSchedule>(ada(`/v1/schedules/${schedule.id}`))
    const run = await runOf(fired.lastRun!)
    expect(run).toMatchObject({ by: ADA, byHand: false, schedule: schedule.id })
    expect(askWords(run)).toBe(`a schedule, for ${ADA}`)
  })

  it('names the agent that asked for a schedule', async () => {
    const key = await made<TokenIssued>(ada('/v1/me/tokens', post({ name: 'claude-code', host: 'laptop-1' })))
    const schedule = await made<ActionSchedule>(machine(key.token)('/v1/schedules', post({ action: 'tidy', title: 'Weekly', inputs: {}, target: {}, cadence: { every: 'day', at: '07:00', tz: 'UTC' } })))
    expect(schedule).toMatchObject({ owner: ADA, agent: 'claude-code on laptop-1', byHand: false })
  })
})
