import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatasetSummary, DatasetsResponse, QueryAnswer, QueryResult, SavedQuery } from '../shared/api.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { dataOfAnswer } from './reports.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let pusher = ''

const as = (email: string, groups = 'User') => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const ops = as('ops@example.org', 'Admin')
const ada = as('ada@example.org')
const machine = (path: string, init: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}`, ...init.headers } }, { surface: 'machine' }))
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T

const NIGHTS = [
  { pipeline: 'api', night: '2026-11-17T00:00:00Z', passed: '40', failed: 0, extra: 'dropped' },
  { pipeline: 'api', night: '2026-11-18T00:00:00Z', passed: 38, failed: 2 },
  { pipeline: 'ui', night: '2026-11-18T00:00:00Z', passed: 10, failed: 12 },
]

/** How many times the runner was asked for the table. */
let calls = 0
/** The command of each job the runner was handed, newest last. */
const commands: string[][] = []

/** Waits for a request while playing the runner: a dataset's read waits on its tool. */
async function played<T>(request: Promise<T>): Promise<T> {
  let done = false
  void request.finally(() => (done = true)).catch(() => undefined)
  for (let i = 0; i < 300 && !done; i++) {
    for (const job of await hub.actions.claim('lake-runner')) {
      calls++
      commands.push(job.command)
      await hub.actions.report(job.run, { state: 'succeeded', log: [JSON.stringify(NIGHTS)] }, { kind: 'runner', source: 'lake-runner' })
    }
    await new Promise((r) => setTimeout(r, 10))
  }
  return request
}

const dataset = (extra: Record<string, unknown> = {}) => ({
  title: 'Nightly runs',
  blueprint: 'store',
  inputs: {},
  backend: { type: 'runner', runner: 'lake-runner', command: ['nights'] },
  tool: { tier: 'read' },
  dataset: { entity: 'store:lake', columns: [{ id: 'pipeline', title: 'Pipeline' }, { id: 'night', type: 'datetime' }, { id: 'passed', title: 'Passed', type: 'number' }, { id: 'failed', title: 'Failed', type: 'number' }] },
  ...extra,
})

const spec = (view?: unknown) => ({ sources: [{ blueprint: '$data:nights', clauses: [] }], columns: [], ...(view ? { view } : {}) })

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.org' }), 'test', { reset: true })
  await hub.sources.save('estate', { title: 'Estate', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '3m' })
  pusher = (await hub.sources.issueToken('source', 'estate', { source: 'estate' })).token
  await hub.sources.save('lake-runner', { title: 'Lake runner', class: 'runner', blueprints: [], deleteGrant: [], cadence: '5m', serves: { tiers: ['read'] } })
  expect((await ops('/v1/blueprints/store', put({ title: 'Store', fields: {}, relations: {} }))).status).toBe(200)
  await machine('/v1/ingest/entities/store/lake', put({ title: 'Quality lake' }))
  await hub.deriver.backfill()
  for (const who of [ada, ops]) await who('/v1/whoami')
  expect((await ops('/v1/actions/nights', put(dataset({ access: { everyone: true } })))).status).toBe(200)
  expect((await ops('/v1/actions/closed', put(dataset({ title: 'Closed runs' })))).status).toBe(200)
})

afterAll(async () => {
  await hub.close()
})

describe('a dataset', () => {
  it('is a read tool that names the entity it is called on and the columns it answers with', async () => {
    const acts = await ops('/v1/actions/wrong', put(dataset({ tool: { tier: 'act' } })))
    expect(acts.status).toBe(400)
    expect(await acts.text()).toContain('a dataset is a read tool')
    const words = await ops('/v1/actions/wrong', put(dataset({ dataset: { entity: 'store:lake', columns: [{ id: 'a', format: { kind: 'currency', currency: 'USD' } }] } })))
    expect(words.status).toBe(400)
    expect(await words.text()).toContain('only a number column takes a format')
    const nowhere = await ops('/v1/actions/wrong', put(dataset({ dataset: { columns: [{ id: 'a' }] } })))
    expect(await nowhere.text()).toContain('names the entity it is called on')
    const asks = await ops('/v1/actions/wrong', put(dataset({ inputs: { days: { type: 'number', required: true } } })))
    expect(await asks.text()).toContain('read with no inputs')
  })

  it('is listed only to whoever may read it', async () => {
    const mine = await json<DatasetsResponse>(await ada('/v1/datasets'))
    expect(mine.datasets.map((d) => d.id)).toEqual(['nights'])
    expect(mine.datasets[0]).toMatchObject({ title: 'Nightly runs', fresh: '15m', fetchedAt: null })
    expect((await json<DatasetsResponse>(await ops('/v1/datasets'))).datasets.map((d) => d.id)).toEqual(['closed', 'nights'])
  })

  it('answers a query with its rows, each value read as its column, and is not asked again while its answer is fresh', async () => {
    const before = calls
    const first = await json<QueryResult>(await played(ada('/v1/query', post(spec()))))
    expect(first.columns.map((c) => c.title)).toEqual(['Pipeline', 'night', 'Passed', 'Failed'])
    expect(first.rows.map((r) => r.values)).toEqual([['api', '2026-11-17T00:00:00Z', 40, 0], ['api', '2026-11-18T00:00:00Z', 38, 2], ['ui', '2026-11-18T00:00:00Z', 10, 12]])
    expect(calls).toBe(before + 1)
    const again = await json<QueryResult>(await ada('/v1/query', post(spec())))
    expect(again.rows).toHaveLength(3)
    expect(calls).toBe(before + 1)
    expect((await json<DatasetsResponse>(await ada('/v1/datasets'))).datasets[0]!.fetchedAt).not.toBeNull()
  })

  it('is filtered, grouped, and added up by a query as a blueprint is', async () => {
    const narrowed = await json<QueryResult>(await ada('/v1/query', post({ sources: [{ blueprint: '$data:nights', clauses: [{ field: 'failed', op: 'gt', value: '0' }] }], columns: ['pipeline', 'failed'] })))
    expect(narrowed.rows.map((r) => r.values)).toEqual([['api', 2], ['ui', 12]])
    const shaped = await json<QueryAnswer>(await ada('/v1/query?shaped=true', post(spec({ group: ['pipeline'], totals: { passed: 'sum' }, sort: [{ column: 'pipeline' }] }))))
    expect(shaped.groups?.map((g) => [g.value, g.count, g.totals.passed])).toEqual([['api', 2, 78], ['ui', 1, 10]])
    // Each column says what it holds, so a caller shows the night as a time without reading the model.
    expect(shaped.columns.map((c) => c.kind)).toEqual(['string', 'datetime', 'number', 'number'])
    // A report takes that answer as the query shapes it: one row a group, with the totals as its numbers and its chart.
    const set = dataOfAnswer(shaped, { group: ['pipeline'], totals: { passed: 'sum' } })
    expect(set.columns.map((c) => c.id)).toEqual(['pipeline', 'rows', 'passed_sum'])
    expect(set.rows).toEqual([['api', 2, 78], ['ui', 1, 10]])
    expect(set.shape).toEqual({ totals: [{ name: 'passed', title: 'Passed', value: 88 }], chart: { x: 'pipeline', y: ['passed_sum'] } })
  })

  it('is left out of a shared query for a reader it is not open to, and refused when read by name', async () => {
    const saved = await json<SavedQuery>(await ops('/v1/queries', post({ title: 'Closed', shared: true, spec: { sources: [{ blueprint: '$data:closed', clauses: [] }], columns: [] } })))
    const theirs = await json<QueryResult>(await ada(`/v1/queries/${saved.id}/run`))
    expect(theirs.rows).toEqual([])
    expect((await ada('/v1/datasets/closed/refresh', post({}))).status).toBe(403)
  })

  it('is read again from its tool when asked afresh', async () => {
    const before = calls
    const res = await played(ada('/v1/datasets/nights/refresh', post({})))
    expect(res.status).toBe(200)
    expect(calls).toBe(before + 1)
  })

  it('takes a time range: its tool is called with the range rounded to whole steps, and each range is kept apart', async () => {
    const ranged = (extra: Record<string, unknown> = {}) => dataset({
      access: { everyone: true },
      inputs: { from: { type: 'string' }, to: { type: 'string' }, step: { type: 'string' } },
      backend: { type: 'runner', runner: 'lake-runner', command: ['nights', '{{ inputs.from }}', '{{ inputs.to }}', '{{ inputs.step }}'] },
      dataset: { ...dataset().dataset, range: { last: '7d', step: '1h' } },
      ...extra,
    })
    const unasked = await ops('/v1/actions/trend', put(ranged({ inputs: {} })))
    expect(unasked.status).toBe(400)
    expect(await unasked.text()).toContain('from')
    const badStep = await ops('/v1/actions/trend', put(ranged({ dataset: { ...dataset().dataset, range: { step: 'hourly' } } })))
    expect(badStep.status).toBe(400)
    expect((await ops('/v1/actions/trend', put(ranged()))).status).toBe(200)
    expect((await json<DatasetsResponse>(await ada('/v1/datasets'))).datasets.find((d: DatasetSummary) => d.id === 'trend')?.range).toEqual({ last: '7d', step: '1h' })

    const week = { sources: [{ blueprint: '$data:trend', clauses: [] }], columns: [], range: { from: '2026-11-10T00:20:00Z', to: '2026-11-17T00:00:00Z', step: '1h' } }
    const before = calls
    const first = await json<QueryResult>(await played(ada('/v1/query', post(week))))
    expect(commands.at(-1)).toEqual(['nights', '2026-11-10T00:00:00.000Z', '2026-11-17T00:00:00.000Z', '1h'])
    expect(first.ranges).toEqual({ '$data:trend': { from: '2026-11-10T00:00:00.000Z', to: '2026-11-17T00:00:00.000Z', step: '1h' } })
    // A range that rounds to the same bounds is the same answer, asked once.
    await played(ops('/v1/query', post({ ...week, range: { ...week.range, from: '2026-11-10T00:40:00Z' } })))
    expect(calls).toBe(before + 1)
    // Another range is asked for its own, named on the query's address or in its body.
    const day = await json<QueryResult>(await played(ada('/v1/query?from=2026-11-16T00:00:00Z&to=2026-11-17T00:00:00Z&step=15m', post(week))))
    expect(calls).toBe(before + 2)
    expect(day.ranges?.['$data:trend']).toEqual({ from: '2026-11-16T00:00:00.000Z', to: '2026-11-17T00:00:00.000Z', step: '15m' })
    expect((await ada('/v1/query?from=2026-11-17T00:00:00Z&to=2026-11-16T00:00:00Z', post(week))).status).toBe(400)
    expect((await ada('/v1/query?from=2026-01-01T00:00:00Z&to=2026-11-17T00:00:00Z&step=10s', post(week))).status).toBe(400)
    // Read for a report's period, as its Open query link opens it, it reads up to the period's end: from the query's own span back, else from the period's start.
    const trend = { sources: [{ blueprint: '$data:trend', clauses: [] }], columns: [] }
    const back = await json<QueryResult>(await played(ada('/v1/query?period=2026-11', post({ ...trend, range: { from: '7d', step: '1d' } }))))
    expect(back.ranges?.['$data:trend']).toEqual({ from: '2026-11-24T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', step: '1d' })
    const whole = await json<QueryResult>(await played(ada('/v1/query?period=2026-11', post({ ...trend, range: { step: '1d' } }))))
    expect(whole.ranges?.['$data:trend']).toEqual({ from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', step: '1d' })

    // A table too large for one call is read a week at a time: once for each whole Monday week from the one its span starts in to the last that ended by its end, joined in order, each week kept on its own.
    expect((await ops('/v1/actions/weeks', put(ranged({ dataset: { ...dataset().dataset, range: { each: 'step' } } })))).status).toBe(400)
    expect((await ops('/v1/actions/weeks', put(ranged({ dataset: { ...dataset().dataset, range: { last: '84d', step: '1w', each: 'step' } } })))).status).toBe(200)
    const weeks = { sources: [{ blueprint: '$data:weeks', clauses: [] }], columns: [], range: { from: '84d' } }
    const asked = commands.length
    const twelve = await json<QueryResult>(await played(ada('/v1/query?period=2026-11', post(weeks))))
    // Four weeks are read at once, so the calls arrive in any order.
    const called = commands.slice(asked).sort((a, b) => String(a[1]).localeCompare(String(b[1])))
    expect(called).toHaveLength(12)
    expect(called[0]).toEqual(['nights', '2026-09-07T00:00:00.000Z', '2026-09-14T00:00:00.000Z', '1w'])
    expect(called.at(-1)).toEqual(['nights', '2026-11-23T00:00:00.000Z', '2026-11-30T00:00:00.000Z', '1w'])
    expect(twelve.rows).toHaveLength(12 * NIGHTS.length)
    expect(twelve.ranges?.['$data:weeks']).toEqual({ from: '2026-09-07T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z', step: '1w' })
    await played(ada('/v1/query?period=2026-11', post(weeks)))
    expect(commands.length).toBe(asked + 12)
  })
})
