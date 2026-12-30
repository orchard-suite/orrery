import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ActionsTriggeredResponse, EventsTakenResponse } from '../shared/api.ts'
import { ACTION_TRIGGERS_MAX, checkAction } from '../shared/action-spec.ts'
import type { ActionRun, ActionView } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { inputsFrom, meets, type CloudEvent } from './triggers.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let broker = ''
let quiet = ''
let sender = ''
let reader = ''
let product = ''

const json = async <T>(r: Response): Promise<T> => (await r.json()) as T
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const as = (email: string, groups: string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const ada = as('ada@example.com', 'Admin')
const bob = as('bob@example.com', 'User')
const machine = (bearer: string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...init?.headers } }, { surface: 'machine' }))
const send = (bearer: string, events: unknown, type = 'application/cloudevents-batch+json') => machine(bearer)('/v1/ingest/events', { method: 'POST', body: JSON.stringify(events), headers: { 'content-type': type } })
const taken = async (r: Response) => {
  expect(r.status).toBe(202)
  return json<EventsTakenResponse>(r)
}
const runOf = async (id: string) => json<ActionRun>(await ada(`/v1/action-runs/${id}`))
const runsOf = async (action: string) => (await hub.db.query<{ n: number }>('SELECT count(*)::int AS n FROM action_runs WHERE action = $1', [action])).rows[0]!.n

let n = 0
/** A moved item, as a hub of work items says it: its own id each time unless one is given. */
const moved = (data: Record<string, unknown>, extra: Partial<CloudEvent> = {}): CloudEvent => ({ specversion: '1.0', id: `evt-${++n}`, source: 'https://work.example.com', type: 'com.example.item.moved', data, ...extra })

const triage = {
  title: 'Triage an item',
  description: 'Looks over an item that moved into doing.',
  access: { everyone: true },
  inputs: { item: { type: 'string', required: true }, event: { type: 'string' }, to: { type: 'string' }, lane: { type: 'string' } },
  backend: { type: 'caller' },
  on: [{ event: 'com.example.item.moved', where: { to: 'doing' }, as: 'bob@example.com' }],
}

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  const admin = { admin: true, permissions: [] as never[], kind: 'user' as const, name: 'local', roles: [] }
  // Both people are enrolled before anything is asked in their names.
  await ada('/v1/whoami')
  await bob('/v1/whoami')
  expect((await ada('/v1/sources/broker', { method: 'PUT', ...body({ title: 'Broker', class: 'event', blueprints: [], events: true }) })).status).toBe(200)
  expect((await ada('/v1/sources/quiet', { method: 'PUT', ...body({ title: 'Quiet', class: 'event', blueprints: [] }) })).status).toBe(200)
  broker = (await hub.sources.issueToken('source', 'broker', { source: 'broker' })).token
  quiet = (await hub.sources.issueToken('source', 'quiet', { source: 'quiet' })).token
  await hub.access.saveRole('sender', { title: 'Sender', permissions: ['events.send'] }, admin)
  await hub.access.saveRole('reader', { title: 'Reader', permissions: ['actions.report'] }, admin)
  await hub.access.saveRole('product', { title: 'Product', permissions: ['actions.manage', 'actions.ask', 'actions.list'] }, admin)
  await hub.access.saveRole('builder', { title: 'Builder', permissions: ['actions.manage'] }, admin)
  sender = (await hub.sources.issueToken('access', 'sender', { role: 'sender' })).token
  reader = (await hub.sources.issueToken('access', 'reader', { role: 'reader' })).token
  product = (await hub.sources.issueToken('access', 'product', { role: 'product' })).token
  await hub.access.setRoles('bob@example.com', ['builder'], admin)
  expect((await ada('/v1/actions/triage', { method: 'PUT', ...body(triage) })).status).toBe(200)
})

afterAll(async () => {
  await hub.close()
})

describe('what an action names as what starts it', () => {
  const base = { title: 'T', inputs: {}, backend: { type: 'caller' } }
  const issues = (spec: Record<string, unknown>) => checkAction({ id: 't', ...base, ...spec }).issues.map((i) => i.message)

  it('takes a list of event types, each with what its data must hold and whom it asks for', () => {
    expect(issues({ on: [{ event: 'com.example.item.moved', where: { to: 'doing' }, as: 'ada@example.com' }] })).toEqual([])
    expect(issues({ on: [{ event: 'com.example.item.moved', as: 'not an address' }] })).toEqual([expect.stringContaining('sign-in address')])
    expect(issues({ on: [{ event: '', as: 'ada@example.com' }] })).toHaveLength(1)
    expect(issues({ on: Array.from({ length: ACTION_TRIGGERS_MAX + 1 }, () => ({ event: 'x', as: 'ada@example.com' })) })).toHaveLength(1)
  })

  it('is refused on an action that runs on a blueprint, or a tool', () => {
    expect(issues({ blueprint: 'repo', on: [{ event: 'x', as: 'ada@example.com' }] })).toEqual([expect.stringContaining('runs on nothing')])
    expect(issues({ tool: { tier: 'read' }, on: [{ event: 'x', as: 'ada@example.com' }] })).toContain('on: a tool is called, never started by an event')
  })

  it('is met by its type and every field it names, as text', () => {
    const t = { event: 'com.example.item.moved', where: { to: 'doing', points: '3' }, as: 'ada@example.com' }
    expect(meets(t, moved({ to: 'doing', points: 3 }))).toBe(true)
    expect(meets(t, moved({ to: 'done', points: 3 }))).toBe(false)
    expect(meets(t, moved({ to: 'doing' }))).toBe(false)
    expect(meets(t, moved({ to: 'doing', points: 3 }, { type: 'com.example.item.made' }))).toBe(false)
  })

  it('fills the inputs the action declares alone: item, else the subject; event; and any field of the data', () => {
    const action = { inputs: { item: { type: 'string' as const }, event: { type: 'string' as const }, to: { type: 'string' as const }, points: { type: 'string' as const }, absent: { type: 'string' as const } } }
    expect(inputsFrom(action, moved({ item: 'BEACON-12', to: 'doing', points: 3, from: 'next' }, { id: 'e-1' }))).toEqual({ item: 'BEACON-12', event: 'e-1', to: 'doing', points: '3' })
    expect(inputsFrom(action, moved({}, { id: 'e-2', subject: 'BEACON-7' }))).toEqual({ item: 'BEACON-7', event: 'e-2' })
  })
})

describe('the door for events', () => {
  it('starts a run of each action the event meets, asked for the person it names, with its inputs filled', async () => {
    const event = moved({ item: 'BEACON-12', to: 'doing', from: 'next' })
    const answer = await taken(await send(broker, [event]))
    expect(answer).toMatchObject({ events: 1, refused: [] })
    expect(answer.runs).toEqual([{ event: event.id, action: 'triage', run: expect.any(String) }])
    const run = await runOf(answer.runs[0]!.run)
    expect(run).toMatchObject({ action: 'triage', by: 'bob@example.com', inputs: { item: 'BEACON-12', event: event.id, to: 'doing' } })
    // The row is the person's, and names what carried the event.
    const { changes } = await json<{ changes: { actor: string; detail: Record<string, unknown> }[] }>(await ada('/v1/changes?kind=action.requested'))
    expect(changes.find((c) => c.detail.run === run.id)).toMatchObject({ actor: 'bob@example.com', detail: { via: 'broker' } })
  })

  it('starts nothing for an event whose data its where does not meet, or a type nothing names', async () => {
    const before = await runsOf('triage')
    expect(await taken(await send(broker, [moved({ item: 'BEACON-13', to: 'done' })]))).toEqual({ events: 1, runs: [], refused: [] })
    expect(await taken(await send(broker, [moved({ item: 'BEACON-13', to: 'doing' }, { type: 'com.example.item.renamed' })]))).toEqual({ events: 1, runs: [], refused: [] })
    expect(await runsOf('triage')).toBe(before)
  })

  it('acts once for an event delivered again, answering the run it started', async () => {
    const event = moved({ item: 'BEACON-14', to: 'doing' })
    const first = await taken(await send(broker, event, 'application/cloudevents+json'))
    const before = await runsOf('triage')
    const again = await taken(await send(broker, event, 'application/cloudevents+json'))
    expect(again.runs).toEqual([{ event: event.id, action: 'triage', run: first.runs[0]!.run, repeat: true }])
    // Twice in one post, and at once from two posts, it still starts nothing more.
    const twice = await taken(await send(broker, [event, event], 'application/json'))
    expect(twice.runs.every((r) => r.repeat && r.run === first.runs[0]!.run)).toBe(true)
    const fresh = moved({ item: 'BEACON-15', to: 'doing' })
    const both = await Promise.all([send(broker, [fresh]), send(broker, [fresh])].map(async (r) => taken(await r)))
    expect(new Set(both.map((b) => b.runs[0]!.run)).size).toBe(1)
    expect(both.filter((b) => b.runs[0]!.repeat)).toHaveLength(1)
    expect(await runsOf('triage')).toBe(before + 1)
  })

  it('judges the run as the person asking it, approvals included', async () => {
    expect((await ada('/v1/actions/review', { method: 'PUT', ...body({ ...triage, title: 'Review an item', approval: true, selfApproval: false, on: [{ event: 'com.example.item.moved', where: { to: 'review' }, as: 'bob@example.com' }] }) })).status).toBe(200)
    const answer = await taken(await send(broker, [moved({ item: 'BEACON-16', to: 'review' })]))
    expect((await runOf(answer.runs[0]!.run)).state).toBe('awaiting')
  })

  it('names what it could not start, keeps nothing for it, and tries again on the next delivery', async () => {
    expect((await ada('/v1/actions/welcome', { method: 'PUT', ...body({ ...triage, title: 'Welcome', on: [{ event: 'com.example.item.made', as: 'cy@example.com' }] }) })).status).toBe(200)
    const event = moved({ item: 'BEACON-17' }, { type: 'com.example.item.made' })
    const first = await taken(await send(broker, [event]))
    expect(first.runs).toEqual([])
    expect(first.refused).toEqual([{ event: event.id, action: 'welcome', error: expect.stringContaining('no longer signs in') }])
    expect((await taken(await send(broker, [event]))).refused).toHaveLength(1)
  })

  it('is refused to a caller without events.send, and to a source no admin gave the events grant', async () => {
    expect((await send(quiet, [moved({ to: 'doing' })])).status).toBe(403)
    expect((await send(reader, [moved({ to: 'doing' })])).status).toBe(403)
    expect((await send(sender, [moved({ item: 'BEACON-18', to: 'doing' })])).status).toBe(202)
    // The grant is an admin's alone to give.
    expect((await bob('/v1/sources/quiet', { method: 'PUT', ...body({ title: 'Quiet', class: 'event', blueprints: [], events: true }) })).status).toBe(403)
  })

  it('refuses a body that is not CloudEvents whole, naming the first event it cannot take', async () => {
    const before = await runsOf('triage')
    const r = await send(broker, [moved({ item: 'BEACON-19', to: 'doing' }), { id: 'x', type: 'com.example.item.moved' }])
    expect(r.status).toBe(400)
    expect(await json<{ index: number }>(r)).toMatchObject({ index: 1 })
    expect((await send(broker, [])).status).toBe(400)
    expect((await send(broker, [moved({ to: 'doing' })], 'text/plain')).status).toBe(415)
    expect(await runsOf('triage')).toBe(before)
  })
})

describe('a run a product asks for an event of its own', () => {
  const ask = (event: string | undefined, more: Record<string, unknown> = {}) => machine(product)('/v1/actions/triage/run', { method: 'POST', ...body({ inputs: { item: 'BEACON-30' }, for: 'bob@example.com', event, ...more }) })

  it('starts one run however often it is asked, even at once, and a new one for a new event', async () => {
    const before = await runsOf('triage')
    const both = await Promise.all([ask('accept:1'), ask('accept:1')])
    expect(both.map((r) => r.status).sort()).toEqual([200, 201])
    const runs = await Promise.all(both.map((r) => json<ActionRun>(r)))
    expect(runs[0]!.id).toBe(runs[1]!.id)
    expect(runs[0]).toMatchObject({ action: 'triage', by: 'bob@example.com' })
    expect((await json<ActionRun>(await ask('accept:2'))).id).not.toBe(runs[0]!.id)
    expect(await runsOf('triage')).toBe(before + 2)
  })

  it('keeps nothing for an ask it refused, so the same event asked right starts its run', async () => {
    expect((await ask('accept:3', { inputs: {} })).status).toBe(400)
    expect((await ask('accept:3')).status).toBe(201)
  })

  it('is refused on a run nobody is named for', async () => {
    expect((await ask('accept:4', { for: undefined })).status).toBe(400)
  })
})

describe('the actions an event starts', () => {
  it('lists each with only the entries of that type, and where it is defined', async () => {
    await hub.actions.save({ id: 'retro', title: 'Retro', inputs: {}, backend: { type: 'caller' }, on: [{ event: 'com.example.item.closed', as: 'ada@example.com' }, { event: 'com.example.item.moved', where: { to: 'done' }, as: 'ada@example.com' }] }, { kind: 'git', source: 'catalog', file: 'actions/retro.yaml' })
    const { actions } = await json<ActionsTriggeredResponse>(await machine(product)('/v1/actions?on=com.example.item.closed'))
    expect(actions).toEqual([{ id: 'retro', title: 'Retro', on: [{ event: 'com.example.item.closed', as: 'ada@example.com' }], defined: 'git' }])
    const moving = await json<ActionsTriggeredResponse>(await ada('/v1/actions?on=com.example.item.moved'))
    expect(moving.actions.map((a) => [a.id, a.defined]).sort()).toEqual([['retro', 'git'], ['review', 'desk'], ['triage', 'desk']])
    expect(moving.actions.find((a) => a.id === 'triage')).toMatchObject({ description: triage.description, on: triage.on })
    expect((await machine(reader)('/v1/actions?on=com.example.item.moved')).status).toBe(403)
  })

  it('takes a trigger put back on an action, and refuses one over an action git defines', async () => {
    const a = await json<ActionView>(await ada('/v1/actions/review'))
    const on = [...(a.on ?? []), { event: 'com.example.item.closed', as: 'bob@example.com' }]
    expect((await machine(product)('/v1/actions/review', { method: 'PUT', ...body({ ...triage, title: a.title, approval: true, selfApproval: false, on }) })).status).toBe(200)
    expect((await json<ActionView>(await ada('/v1/actions/review'))).on).toEqual(on)
    const git = await ada('/v1/actions/retro', { method: 'PUT', ...body({ title: 'Retro', inputs: {}, backend: { type: 'caller' }, on: [{ event: 'com.example.item.made', as: 'ada@example.com' }] }) })
    expect(git.status).toBe(409)
    expect((await json<{ error: string }>(git)).error).toMatch(/defined in git \(actions\/retro\.yaml\); edit it there/)
  })

  it('adds and takes away one entry alone, keeping the action as it was', async () => {
    const before = hub.actions.get('triage')!
    const entry = { event: 'com.example.item.moved', where: { kind: 'beacon/bug', from: 'next', to: 'doing' }, as: 'ada@example.com' }
    const attach = (who: (path: string, init?: RequestInit) => Promise<Response>, e: unknown, method = 'POST') => who('/v1/actions/triage/on', { method, ...body(e) })
    const added = await attach(machine(product), entry)
    expect(added.status).toBe(200)
    expect(await json(added)).toEqual({ action: { id: 'triage', title: triage.title }, on: [...triage.on, entry], added: true })
    expect(await json(await attach(machine(product), entry))).toMatchObject({ added: false, on: [...triage.on, entry] })
    const after = hub.actions.get('triage')!
    expect(after.origin).toEqual(before.origin)
    expect({ ...after, on: undefined, updatedAt: undefined }).toEqual({ ...before, on: undefined, updatedAt: undefined })
    const { changes } = await json<{ changes: { detail: Record<string, unknown> }[] }>(await ada('/v1/changes?kind=action.changed'))
    expect(changes.some((c) => c.detail.action === 'triage' && (c.detail.triggerAdded as { as?: string })?.as === 'ada@example.com')).toBe(true)
    // A person names themselves alone, needs no permission to, and names only someone who may run it and has signed in.
    expect((await attach(bob, { ...entry, as: 'bob@example.com' })).status).toBe(200)
    expect((await attach(bob, { ...entry, as: 'dee@example.com' })).status).toBe(403)
    expect((await attach(machine(product), { ...entry, as: 'dee@example.com' })).status).toBe(409)
    expect((await attach(machine(product), { ...entry, event: 'x' }, 'POST').then((r) => r.status))).toBe(200)
    expect(await json(await attach(machine(product), { ...entry, event: 'x' }, 'DELETE'))).toMatchObject({ removed: true })
    expect(await json(await attach(machine(product), { ...entry, event: 'x' }, 'DELETE'))).toMatchObject({ removed: false })
    // An action git defines keeps what starts it in its file.
    expect((await machine(product)('/v1/actions/retro/on', { method: 'POST', ...body(entry) })).status).toBe(409)
    // The entry it added starts its run, asked for the person it names.
    const answer = await taken(await send(broker, [moved({ item: 'BEACON-20', kind: 'beacon/bug', from: 'next', to: 'doing' })]))
    expect(answer.runs).toHaveLength(1)
    expect((await runOf(answer.runs[0]!.run)).by).toBe('bob@example.com')
  })

  it('lets a person name only themselves, and an admin or a holder of actions.ask anyone', async () => {
    const mine = { title: 'Mine', inputs: {}, backend: { type: 'caller' } }
    expect((await bob('/v1/actions/mine', { method: 'PUT', ...body({ ...mine, on: [{ event: 'com.example.item.made', as: 'bob@example.com' }] }) })).status).toBe(200)
    const other = await bob('/v1/actions/mine', { method: 'PUT', ...body({ ...mine, on: [{ event: 'com.example.item.made', as: 'bob@example.com' }, { event: 'com.example.item.made', as: 'ada@example.com' }] }) })
    expect(other.status).toBe(403)
    expect((await json<{ error: string }>(other)).error).toContain('ada@example.com')
    expect((await ada('/v1/actions/mine', { method: 'PUT', ...body({ ...mine, on: [{ event: 'com.example.item.made', as: 'bob@example.com' }, { event: 'com.example.item.made', as: 'ada@example.com' }] }) })).status).toBe(200)
    // An entry the action already holds stays when the person saves it again.
    expect((await bob('/v1/actions/mine', { method: 'PUT', ...body({ ...mine, title: 'Mine again', on: [{ event: 'com.example.item.made', as: 'bob@example.com' }, { event: 'com.example.item.made', as: 'ada@example.com' }] }) })).status).toBe(200)
  })
})
