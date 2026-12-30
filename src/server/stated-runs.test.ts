import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ChangeEvent, ChangeStatement } from '../shared/change.ts'
import type { ActionRun, Change } from '../shared/model.ts'
import { actorOf } from './change-events.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let source = ''
const judged: ChangeStatement[] = []

const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const session = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'admin@example.com', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const machine = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${source}`, ...init?.headers } }, { surface: 'machine' }))
const put = (id: string, spec: Record<string, unknown>) => session(`/v1/actions/${id}`, { method: 'PUT', ...body({ title: id, backend: { type: 'job', starter: 'jobs', template: 'rotate', image: 'registry.example.org/rotate:1' }, ...spec }) })
const stating = (effects: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ change: { type: 'change', title: 'The change', states: { effects }, ...extra } })
const rotate = { blueprint: 'key', inputs: stating([{ kind: 'cuts', path: 'in-place', undo: 'partial', each: 'holders' }]), judge: true }
const eventsOf = async (run: string): Promise<ChangeEvent[]> => {
  const rows = (await json<{ changes: Change[] }>(await session('/v1/changes?kind=change.stated,change.routed&limit=500'))).changes
  return rows
    .filter((c) => (c.detail as { run?: string }).run === run)
    .reverse()
    .map((c) => (c.detail as { event: ChangeEvent }).event)
}

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.com', JUDGE_URL: 'http://judge.test/', JUDGE_TOKEN: 'judge-token' })
  const judgeFetch: typeof fetch = async (_url, init) => {
    judged.push((JSON.parse(String(init?.body)) as { statement: ChangeStatement }).statement)
    return Response.json({ judge: { name: 'trellis', version: '7.0.0', pack: 'gate' }, route: { to: 'people', grants: [{ values: ['admin@example.com'] }], quorum: 1 }, reasons: [{ effect: 0, rule: 'cuts', proof: 'claimed' }] })
  }
  hub = await createHub(config, '9.9.9', { reset: true, judgeFetch })
  await hub.sources.save('jobs', { title: 'Jobs', class: 'runner', blueprints: [], deleteGrant: [], cadence: '1h' })
  await hub.sources.save('cluster', { title: 'Cluster', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '1h' })
  source = (await hub.sources.issueToken('source', 'cluster', { source: 'cluster' })).token
  expect((await session('/v1/blueprints/workload', { method: 'PUT', ...body({ title: 'Workload', fields: {}, relations: {} }) })).status).toBe(200)
  expect((await session('/v1/blueprints/key', { method: 'PUT', ...body({ title: 'Key', fields: {}, relations: { holders: { target: 'workload', many: true } } }) })).status).toBe(200)
  for (const w of ['acme-api', 'acme-web']) expect((await machine(`/v1/ingest/entities/workload/${w}`, { method: 'PUT', ...body({ title: w, fields: {} }) })).status).toBe(201)
  expect((await machine('/v1/ingest/entities/key/acme-token', { method: 'PUT', ...body({ title: 'acme-token', fields: {}, relations: { holders: ['acme-api', 'acme-web'] } }) })).status).toBe(201)
  expect((await machine('/v1/ingest/entities/key/lonely-token', { method: 'PUT', ...body({ title: 'lonely-token', fields: {} }) })).status).toBe(201)
})

afterAll(async () => {
  await hub.close()
})

describe('an action that states its own change', () => {
  it('is refused where the hub could not state it', async () => {
    const refused = async (spec: Record<string, unknown>) => {
      const r = await put('bad_states', spec)
      expect(r.status).toBe(400)
      return String((await json(r)).error)
    }
    expect(await refused({ ...rotate, blueprint: undefined, judge: undefined })).toContain('so the action runs on a blueprint')
    expect(await refused({ ...rotate, inputs: { note: { type: 'string', states: { effects: [{ kind: 'stops', path: 'rolling', undo: 'yes' }] } } }, judge: undefined })).toContain('only a change input states a change')
    expect(await refused({ ...rotate, inputs: stating([{ kind: 'cuts', path: 'in-place', undo: 'partial', each: 'owners' }]) })).toContain('key has no relation "owners"')
    expect(await refused({ ...rotate, inputs: stating([{ kind: 'stops', path: 'rolling', undo: 'yes' }], { required: true }) })).toContain('never asked and has no required')
    expect(await refused({ ...rotate, inputs: stating([{ kind: 'Stops', path: 'rolling', undo: 'yes' }]) })).toContain('an effect kind is lowercase')
  })

  it('states the change on each entity a relation reaches, as the hub holds it, whatever the asker sent', async () => {
    expect((await put('rotate_key', rotate)).status).toBe(200)
    const sent = { key: 'forged', writer: { name: 'evil', version: '1' }, actor: { kind: 'person', id: 'someone' }, things: [{ blueprint: 'key', key: 'acme-token' }], artifact: { kind: 'plan', digest: `sha256:${'0'.repeat(64)}` }, applier: 'hub' }
    const r = await session('/v1/actions/rotate_key/run', { method: 'POST', ...body({ entity: { blueprint: 'key', key: 'acme-token' }, inputs: { change: sent } }) })
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    const run = await json<ActionRun>(r)
    const statement = run.inputs.change as ChangeStatement
    expect(statement).toMatchObject({
      key: run.id,
      writer: { name: 'orrery', version: '9.9.9' },
      actor: { kind: 'person', id: 'admin@example.com' },
      applier: 'hub',
      things: [
        { blueprint: 'key', key: 'acme-token' },
        { blueprint: 'workload', key: 'acme-api' },
        { blueprint: 'workload', key: 'acme-web' },
      ],
      effects: [
        { kind: 'cuts', subject: { blueprint: 'workload', key: 'acme-api' }, path: 'in-place', undo: 'partial', claim: { from: 'writer', rule: 'rotate_key' } },
        { kind: 'cuts', subject: { blueprint: 'workload', key: 'acme-web' }, path: 'in-place', undo: 'partial', claim: { from: 'writer', rule: 'rotate_key' } },
      ],
    })
    expect(statement.artifact.kind).toBe('action-run')
    // The judge was asked with the hub's statement, and the run waits for the people it routed to.
    expect(judged.at(-1)).toEqual(statement)
    expect(run.state).toBe('awaiting')
    const [stated, routed] = await eventsOf(run.id)
    expect(stated).toMatchObject({ event: 'change.stated', key: `${run.id}.stated`, statement })
    expect(routed).toMatchObject({ event: 'change.routed', judge: { name: 'trellis' } })
  })

  it('states the change on the entity itself, and names only the entity when a relation reaches nothing', async () => {
    expect((await put('rotate_alone', { ...rotate, inputs: stating([{ kind: 'stops', path: 'rolling', undo: 'yes' }, { kind: 'cuts', path: 'in-place', undo: 'partial', each: 'holders' }]) })).status).toBe(200)
    const r = await session('/v1/actions/rotate_alone/run', { method: 'POST', ...body({ entity: { blueprint: 'key', key: 'lonely-token' }, inputs: {} }) })
    expect(r.status).toBe(201)
    const statement = (await json<ActionRun>(r)).inputs.change as ChangeStatement
    expect(statement.things).toEqual([{ blueprint: 'key', key: 'lonely-token' }])
    expect(statement.effects).toEqual([{ kind: 'stops', subject: { blueprint: 'key', key: 'lonely-token' }, path: 'rolling', undo: 'yes', claim: { from: 'writer', rule: 'rotate_alone' } }])
  })

  it('names a part it cannot name an effect for, on the entity, and refuses a statement of nothing', async () => {
    expect((await put('run_now', { ...rotate, inputs: stating([], { }) })).status).toBe(400)
    expect((await put('run_now', { ...rotate, approval: true, selfApproval: true, inputs: { change: { type: 'change', states: { unknown: [{ part: 'what the job does', why: 'unnamed' }] } } } })).status).toBe(200)
    const r = await session('/v1/actions/run_now/run', { method: 'POST', ...body({ entity: { blueprint: 'key', key: 'lonely-token' }, inputs: {} }) })
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    const statement = (await json<ActionRun>(r)).inputs.change as ChangeStatement
    expect(statement.effects).toBeUndefined()
    expect(statement.unknown).toEqual([{ thing: { blueprint: 'key', key: 'lonely-token' }, part: 'what the job does', why: 'unnamed' }])
  })

  it('gives a different artifact for a different ask', async () => {
    expect((await put('set_value', { ...rotate, judge: undefined, inputs: { value: { type: 'string', required: true }, ...stating([{ kind: 'stops', path: 'rolling', undo: 'yes' }]) } })).status).toBe(200)
    const digest = async (value: string) => {
      const r = await session('/v1/actions/set_value/run', { method: 'POST', ...body({ entity: { blueprint: 'key', key: 'lonely-token' }, inputs: { value } }) })
      expect(r.status).toBe(201)
      return ((await json<ActionRun>(r)).inputs.change as ChangeStatement).artifact.digest
    }
    const one = await digest('one')
    expect(await digest('two')).not.toBe(one)
  })
})

describe('who asks, as a statement names them', () => {
  it('is a person, an agent or a product for them, or a token for itself or for someone', () => {
    expect(actorOf({ kind: 'user', name: 'ada@example.org' })).toEqual({ kind: 'person', id: 'ada@example.org' })
    expect(actorOf({ kind: 'user', name: 'ada@example.org', agent: 'claude on laptop' })).toEqual({ kind: 'agent', id: 'claude on laptop', on_behalf_of: 'ada@example.org' })
    expect(actorOf({ kind: 'user', name: 'ada@example.org', through: 'desk' })).toEqual({ kind: 'system', id: 'desk', on_behalf_of: 'ada@example.org' })
    expect(actorOf({ kind: 'token', name: 'desk', requestedFor: 'ada@example.org' })).toEqual({ kind: 'system', id: 'desk', on_behalf_of: 'ada@example.org' })
    expect(actorOf({ kind: 'token', name: 'deploy' })).toEqual({ kind: 'system', id: 'deploy' })
    expect(actorOf({ kind: 'token', name: 'gate', agent: 'claude on laptop', requestedFor: 'ada@example.org' })).toEqual({ kind: 'agent', id: 'claude on laptop', on_behalf_of: 'ada@example.org' })
    expect(actorOf({ kind: 'token', name: 'gate', agent: 'claude on laptop' })).toEqual({ kind: 'agent', id: 'claude on laptop', on_behalf_of: 'gate' })
  })
})
