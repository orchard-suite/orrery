import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WriteLog } from '../shared/api.ts'
import type { ChangeStatement, ChangeWritten } from '../shared/change.ts'
import type { ActionRun, Source } from '../shared/model.ts'
import { changeRecord } from './annals.ts'
import { eventOfRow } from './change-events.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { prefixes, writeKey, type WritesTaken } from './log-writes.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const EXAMPLES = join(import.meta.dirname, '..', 'shared', 'change', 'examples')
const statement = (JSON.parse(readFileSync(join(EXAMPLES, 'event-stated.json'), 'utf8')) as { statement: ChangeStatement }).statement
const SITE = '/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/acme/providers/Microsoft.Web/sites/acme-api'

let hub: Hub
let reader = ''
let other = ''
let run: ActionRun

const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const session = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'admin@example.com', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const machine = (bearer: string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...init?.headers } }, { surface: 'machine' }))
const post = (bearer: string, writes: unknown[], through = '2026-11-26T21:00:00Z') => machine(bearer)('/v1/ingest/writes', { method: 'POST', ...body({ read: { through }, writes }) })
const write = (ref: string, at: string, actor: { kind: 'person' | 'agent' | 'system'; id: string }, resource = `${SITE}/config/web`) => ({ ref, at, operation: 'Microsoft.Web/sites/config/write', resource, type: 'Microsoft.Web/sites', actor })
/** The event the hub kept for a ref of the reader's. */
const kept = async (ref: string): Promise<ChangeWritten | null> => {
  const r = await hub.db.query<{ detail: { event: ChangeWritten } }>(`SELECT detail FROM changes WHERE kind = 'change.written' AND detail->'event'->>'key' = $1`, [writeKey('cloud@acme', ref)])
  return r.rows[0]?.detail.event ?? null
}

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.com' })
  hub = await createHub(config, '9.9.9', { reset: true })
  expect((await session('/v1/blueprints/workload', { method: 'PUT', ...body({ title: 'Workload', fields: { resource_id: { type: 'string' } } }) })).status).toBeLessThan(300)
  expect((await session('/v1/sources/cluster', { method: 'PUT', ...body({ title: 'Cluster', class: 'pusher', blueprints: ['workload'] }) })).status).toBe(200)
  const cluster = (await hub.sources.issueToken('source', 'cluster', { source: 'cluster' })).token
  expect((await machine(cluster)('/v1/ingest/entities/workload/acme-api-prod', { method: 'PUT', ...body({ title: 'Acme API', fields: { resource_id: SITE } }) })).status).toBe(201)
  const log = { kind: 'azure-activity', things: [{ blueprint: 'workload', field: 'resource_id' }], appliers: [{ id: 'infra-runner', actions: ['apply_now'] }], slack: '5m' }
  expect((await session('/v1/sources/cloud@acme', { method: 'PUT', ...body({ title: 'Cloud activity', class: 'pusher', blueprints: [], cadence: '10m', log }) })).status).toBe(200)
  expect((await session('/v1/sources/other', { method: 'PUT', ...body({ title: 'Another', class: 'pusher', blueprints: [] }) })).status).toBe(200)
  reader = (await hub.sources.issueToken('source', 'reader', { source: 'cloud@acme' })).token
  other = (await hub.sources.issueToken('source', 'other', { source: 'other' })).token
  expect((await session('/v1/actions/apply_now', { method: 'PUT', ...body({ title: 'Apply', backend: { type: 'caller' }, inputs: { plan: { type: 'change', required: true } } }) })).status).toBe(200)
  run = await json<ActionRun>(await session('/v1/actions/apply_now/run', { method: 'POST', ...body({ inputs: { plan: statement } }) }))
  expect(run.statementDigest).toMatch(/^sha256:/)
  // The run applied from 20:10 to 20:20.
  await hub.db.query(`UPDATE action_runs SET started_at = '2026-11-26T20:10:00Z', finished_at = '2026-11-26T20:20:00Z' WHERE id = $1`, [run.id])
})

afterAll(async () => {
  await hub.close()
})

describe('the parts of a resource id', () => {
  it('are every leading part at a slash, longest first, without case', () => {
    expect(prefixes('/Subs/A/Sites/B/')).toEqual(['/subs/a/sites/b', '/subs/a/sites', '/subs/a', '/subs'])
    expect(prefixes('cluster/ns/name')).toEqual(['cluster/ns/name', 'cluster/ns', 'cluster'])
  })
})

describe('writes an activity log recorded, posted to the hub', () => {
  it('are refused to a source no admin gave a log, and only an admin gives one', async () => {
    expect((await post(other, [write('w-0', '2026-11-26T20:15:00Z', { kind: 'system', id: 'infra-runner' })])).status).toBe(403)
    const given = await session('/v1/sources/other', { method: 'PUT', ...body({ title: 'Another', class: 'pusher', blueprints: [], log: { kind: 'azure-activity' } }), headers: { 'x-forwarded-groups': '' } })
    expect(given.status).toBe(403)
  })

  it('match the run whose applier made them, on a thing its statement names, in its window', async () => {
    const r = await post(reader, [write('w-1', '2026-11-26T20:15:00Z', { kind: 'system', id: 'infra-runner' }), write('w-late', '2026-11-26T20:24:00Z', { kind: 'system', id: 'Infra-Runner' })])
    expect(r.status).toBe(200)
    expect(await json<WritesTaken>(r)).toEqual({ kept: 2, duplicate: 0, matched: 2, unstated: 0, unresolved: 0, refused: [] })
    const e = await kept('w-1')
    // The sub-resource it wrote resolves to the thing whose field holds the longest part of its id.
    expect(e).toMatchObject({ event: 'change.written', sender: 'orrery', of: { sender: 'orrery', key: `${run.id}.stated` }, digest: run.statementDigest, applier: true, thing: { blueprint: 'workload', key: 'acme-api-prod' }, log: { kind: 'azure-activity', name: 'cloud@acme', ref: 'w-1' } })
  })

  it('are a change nobody stated when anyone else made them, or the applier did outside its runs', async () => {
    const r = await post(reader, [
      write('w-2', '2026-11-26T20:15:00Z', { kind: 'person', id: 'user@example.com' }),
      write('w-3', '2026-11-26T21:00:00Z', { kind: 'system', id: 'infra-runner' }),
      write('w-4', '2026-11-26T20:15:00Z', { kind: 'system', id: 'infra-runner' }, '/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/elsewhere'),
    ])
    expect(await json<WritesTaken>(r)).toEqual({ kept: 3, duplicate: 0, matched: 0, unstated: 3, unresolved: 1, refused: [] })
    expect(await kept('w-2')).toMatchObject({ actor: { kind: 'person', id: 'user@example.com' }, thing: { blueprint: 'workload', key: 'acme-api-prod' } })
    expect((await kept('w-2'))?.of).toBeUndefined()
    expect(await kept('w-3')).toMatchObject({ applier: true })
    expect((await kept('w-3'))?.digest).toBeUndefined()
    // A resource nothing in the catalog holds is still a write, on no thing; it can match no run.
    expect((await kept('w-4'))?.thing).toBeUndefined()
  })

  it('are kept once for each ref, and a write that breaks the contract is refused alone', async () => {
    const r = await post(reader, [write('w-1', '2026-11-26T20:15:00Z', { kind: 'system', id: 'infra-runner' }), { ...write('w-5', '2026-11-26T20:15:00Z', { kind: 'system', id: 'x' }), operation: 'tags/write Owner=someone' }, write('w-6', '2026-11-26T22:00:00Z', { kind: 'system', id: 'other-tool' })])
    const taken = await json<WritesTaken>(r)
    expect(taken).toMatchObject({ kept: 1, duplicate: 1, unstated: 1 })
    expect(taken.refused).toEqual([{ index: 1, reason: expect.stringMatching(/^operation /) }])
  })

  it('say when the reader last read, and which things it watches for writes', async () => {
    await post(reader, [], '2026-11-26T23:00:00Z')
    const { source } = await json<{ source: Source }>(await session('/v1/sources/cloud@acme'))
    expect(source.lastRunAt).toBe('2026-11-26T23:00:00.000Z')
    expect(source.log).toMatchObject({ kind: 'azure-activity', slack: '5m' })
    const page = await json<{ writeLogs: WriteLog[] }>(await session('/v1/entities/workload/acme-api-prod'))
    expect(page.writeLogs).toEqual([{ source: 'cloud@acme', title: 'Cloud activity', kind: 'azure-activity', lastReadAt: '2026-11-26T23:00:00.000Z', status: 'green' }])
  })

  it('go on to Annals as a record of their run, or as a change of its own', async () => {
    const row = await hub.db.query<{ kind: string; detail: Record<string, unknown> }>(`SELECT kind, detail FROM changes WHERE kind = 'change.written' ORDER BY id`)
    const events = row.rows.map((r) => eventOfRow(r.kind, r.detail))
    expect(events.every((e) => e?.event === 'change.written')).toBe(true)
    const matched = changeRecord((await kept('w-1'))!)
    expect(matched).toMatchObject({ event_key: writeKey('cloud@acme', 'w-1'), cause: `${run.id}.stated`, cause_source: 'orrery', action: { verb: 'change.written', target: { kind: 'change', id: `${run.id}.stated` } }, change: { after_hash: run.statementDigest }, actor: { kind: 'system', id: 'infra-runner' } })
    expect(matched.labels.unstated).toBeUndefined()
    const unstated = changeRecord((await kept('w-2'))!)
    expect(unstated).toMatchObject({ action: { target: { kind: 'change', id: writeKey('cloud@acme', 'w-2') } }, actor: { kind: 'person', id: 'user@example.com' }, items: [{ system: 'catalog', kind: 'workload', id: 'acme-api-prod' }], labels: { unstated: 'true', log: 'azure-activity', operation: 'Microsoft.Web/sites/config/write' } })
    expect(unstated.cause).toBeUndefined()
    expect(unstated.change).toBeUndefined()
  })
})
