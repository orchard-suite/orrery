import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MyApprovals } from '../shared/api.ts'
import { readStatement, type ChangeEvent, type ChangeStatement } from '../shared/change.ts'
import type { ActionRun } from '../shared/model.ts'
import { artifactOf, digestOf } from './change-events.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let pusher = ''
// What the judge answers: a route to the admin, starting an hour from now, unless a test says otherwise.
let route: Record<string, unknown> = {}
const later = () => ({ to: 'people', grants: [{ values: ['admin@example.org'] }], quorum: 1, start: new Date(Date.now() + 3_600_000).toISOString() })

const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const session = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'admin@example.org', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const push = (path: string, v: unknown) => Promise.resolve(hub.app.request(path, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}` }, ...body(v) }, { surface: 'machine' }))
const put = (id: string, spec: Record<string, unknown>) => session(`/v1/actions/${id}`, { method: 'PUT', ...body({ title: id, ...spec }) })
const states = { change: { type: 'change', title: 'The change', states: { effects: [{ kind: 'cuts', path: 'in-place', undo: 'yes' }] } } }
const ask = async (action: string, entity: { blueprint: string; key: string }, inputs: Record<string, unknown> = {}) => {
  const r = await session(`/v1/actions/${action}/run`, { method: 'POST', ...body({ entity, inputs }) })
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
  return json<ActionRun>(r)
}
const approve = (id: string, yes: Record<string, unknown> = {}) => session(`/v1/action-runs/${id}/approve`, { method: 'POST', ...body(yes) })
const runOf = async (id: string) => json<ActionRun>(await session(`/v1/action-runs/${id}`))
const eventsOf = async (run: string): Promise<ChangeEvent[]> => (await hub.db.query<{ event: ChangeEvent }>(`SELECT detail->'event' AS event FROM changes WHERE kind LIKE 'change.%' AND detail->>'run' = $1 ORDER BY id`, [run])).rows.map((r) => r.event)
// The start its route names has come: the run is handed on, as the leader's pass hands it.
const due = async (id: string) => {
  await hub.db.query(`UPDATE action_runs SET retry_at = now() - interval '1 second' WHERE id = $1`, [id])
  await hub.actions.retryDue()
  return runOf(id)
}

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.org', JUDGE_URL: 'http://judge.test/', JUDGE_TOKEN: 'judge-token' })
  const judgeFetch: typeof fetch = async () => Response.json({ judge: { name: 'trellis', version: '7.0.0', pack: 'gate' }, route, reasons: [{ effect: 0, rule: 'cuts', proof: 'claimed' }] })
  hub = await createHub(config, '9.9.9', { reset: true, judgeFetch })
  await hub.sources.save('flags', { title: 'Flags', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '1h' })
  pusher = (await hub.sources.issueToken('source', 'flags', { source: 'flags' })).token
  const blueprint = (id: string, fields: Record<string, unknown>, relations: Record<string, unknown> = {}) => session(`/v1/blueprints/${id}`, { method: 'PUT', ...body({ title: id, fields, relations }) })
  expect((await blueprint('feature_flag', { enabled: { type: 'boolean' } })).status).toBeLessThan(300)
  expect((await blueprint('setting', { value: { type: 'string' } })).status).toBeLessThan(300)
  expect((await blueprint('person', { email: { type: 'email' } })).status).toBeLessThan(300)
  expect((await session('/v1/access/person', { method: 'PUT', ...body({ blueprint: 'person', field: 'email' }) })).status).toBe(200)
  expect((await push('/v1/ingest/entities/person/admin', { title: 'admin', fields: { email: 'admin@example.org' } })).status).toBe(201)
  const approval = { decision: { type: 'enum', values: ['pending', 'approved', 'declined', 'expired'] }, reason: { type: 'markdown' }, reason_parts: { type: 'array' } }
  expect((await blueprint('approval', approval, { requester: { target: 'person' }, approvers: { target: 'person', many: true } })).status).toBeLessThan(300)
  expect((await session('/v1/access/approvals', { method: 'PUT', ...body({ blueprint: 'approval' }) })).status).toBe(200)
  expect((await put('approve_record', { blueprint: 'approval', inputs: { why: { type: 'string', title: 'Why' } }, access: { everyone: true }, backend: { type: 'decide', verdict: 'approve' } })).status).toBe(200)
  for (const key of ['acme-checkout', 'acme-search']) expect((await push(`/v1/ingest/entities/feature_flag/${key}`, { title: key, fields: { enabled: false } })).status).toBe(201)
  for (const key of ['acme-region', 'acme-theme', 'acme-limit']) expect((await push(`/v1/ingest/entities/setting/${key}`, { title: key, fields: { value: 'old' } })).status).toBe(201)
  // A feature flag turned on or off, and a configuration value the approver types: each states its change, and the judge routes it.
  expect((await put('flip_flag', { blueprint: 'feature_flag', judge: true, inputs: { enabled: { type: 'boolean', title: 'Turn it on' }, ...states }, backend: { type: 'record', source: 'flags', blueprint: 'feature_flag', key: '{{ entity.key }}', mode: 'enrich', fields: { enabled: '{{ inputs.enabled }}' } } })).status).toBe(200)
  expect((await put('set_setting', { blueprint: 'setting', judge: true, inputs: { value: { type: 'string', title: 'The value', from: 'approver', required: true, maxLength: 20 }, ...states }, backend: { type: 'record', source: 'flags', blueprint: 'setting', key: '{{ entity.key }}', mode: 'enrich', fields: { value: '{{ inputs.value }}' } } })).status).toBe(200)
})

afterAll(async () => {
  await hub.close()
})

describe('an input asked of whoever approves', () => {
  it('is refused where no approver could give it, or where it could not be given after the run is asked', async () => {
    const refused = async (inputs: Record<string, unknown>, extra: Record<string, unknown> = { approval: true }) => {
      const r = await put('bad_approver', { blueprint: 'setting', inputs, backend: { type: 'caller' }, ...extra })
      expect(r.status).toBe(400)
      return String((await json(r)).error)
    }
    const value = { type: 'string', from: 'approver' }
    expect(await refused({ value }, {})).toContain('the action waits for approval')
    expect(await refused({ plan: { type: 'change', from: 'approver' } })).toContain('never a change statement')
    expect(await refused({ value: { ...value, value: '"x"' } })).toContain('given, never worked out')
    expect(await refused({ value: { ...value, many: true, current: '{{ entity.fields.value }}' } })).toContain('never changes a list the entity holds')
    expect(await refused({ value: { ...value, when: { field: 'other', op: 'eq', value: 'x' } }, other: { type: 'string' } })).toContain('has no when')
    expect(await refused({ value, shout: { type: 'string', value: 'value' } })).toContain('which whoever approves gives after the run is asked')
    expect(await refused({ value, plan: { type: 'change' } })).toContain('a tool sends could not cover what the approver gives')
    expect((await put('fine_approver', { blueprint: 'setting', inputs: { value }, backend: { type: 'caller' }, access: { rules: [{ grants: [{ values: ['admin@example.org'] }], approval: true }] } })).status).toBe(200)
  })

  it('is dropped from the ask, and a required one must come with the yes that lets the run start', async () => {
    route = later()
    const run = await ask('set_setting', { blueprint: 'setting', key: 'acme-region' }, { value: 'from the asker' })
    expect(run.state).toBe('awaiting')
    expect(run.inputs.value).toBeNull()
    // Nothing is stated until the values are in.
    expect(await eventsOf(run.id)).toEqual([])
    const refused = await approve(run.id)
    expect(refused.status).toBe(400)
    expect(await json(refused)).toMatchObject({ input: 'value', error: expect.stringContaining('Input "value" is given by whoever approves this run') })
    expect((await approve(run.id, { inputs: { value: 'x'.repeat(21) } })).status).toBe(400)
    expect((await approve(run.id, { inputs: { other: 'x' } })).status).toBe(400)
    expect((await runOf(run.id)).state).toBe('awaiting')
  })

  it('joins the inputs with the yes, says who gave it, and states the change over it, which the yes binds to', async () => {
    route = later()
    const run = await ask('set_setting', { blueprint: 'setting', key: 'acme-theme' })
    const approved = await json<ActionRun>(await approve(run.id, { inputs: { value: 'blue' }, digest: run.statementDigest }))
    expect(approved.state).toBe('queued')
    expect(approved.inputs.value).toBe('blue')
    const statement = approved.inputs.change as ChangeStatement
    expect(readStatement(statement).ok).toBe(true)
    expect(statement.artifact).toEqual(artifactOf('set_setting', { blueprint: 'setting', key: 'acme-theme' }, { value: 'blue' }))
    expect(statement.artifact).not.toEqual((run.inputs.change as ChangeStatement).artifact)
    expect(approved.statementDigest).toBe(digestOf(statement))
    expect(approved.approvedBy).toMatchObject([{ by: 'admin@example.org', digest: approved.statementDigest, gave: ['value'] }])
    expect(approved.log.map((l) => l.message).join('\n')).toContain('admin@example.org gave The value')
    const activity = await hub.db.query<{ detail: { gave?: string[] } }>(`SELECT detail FROM changes WHERE kind = 'action.approved' AND detail->>'run' = $1`, [run.id])
    expect(activity.rows[0]!.detail.gave).toEqual(['value'])
    // One change, stated as the values came in, routed and decided against that one statement.
    const events = await eventsOf(run.id)
    expect(events.map((e) => e.event)).toEqual(['change.stated', 'change.routed', 'change.decided'])
    expect(events.every((e) => e.digest === approved.statementDigest)).toBe(true)
    expect(events[0]).toMatchObject({ key: `${run.id}.stated`, statement })
    const done = await due(run.id)
    expect(done.state).toBe('succeeded')
    expect(done.outputs).toMatchObject({ statement_check: 'matched' })
    expect((await hub.reader.get({ blueprint: 'setting', key: 'acme-theme' }))!.fields.value).toBe('blue')
    expect((await eventsOf(run.id)).at(-1)).toMatchObject({ event: 'change.ended', outcome: 'ok', check: 'matched' })
  })

  it('is refused when what would run is not what was approved', async () => {
    route = later()
    const run = await ask('set_setting', { blueprint: 'setting', key: 'acme-limit' })
    expect((await json<ActionRun>(await approve(run.id, { inputs: { value: 'blue' } }))).state).toBe('queued')
    await hub.db.query(`UPDATE action_runs SET inputs = jsonb_set(inputs, '{value}', '"red"') WHERE id = $1`, [run.id])
    const done = await due(run.id)
    expect(done.state).toBe('failed')
    expect(done.outputs).toMatchObject({ statement_check: 'differed', statement_differs: 'artifact' })
    expect((await hub.reader.get({ blueprint: 'setting', key: 'acme-limit' }))!.fields.value).toBe('old')
    expect((await eventsOf(run.id)).at(-1)).toMatchObject({ event: 'change.ended', outcome: 'refused', check: 'differed', differs: ['artifact'] })
  })

  it('states the change as it was asked when the run is declined without it', async () => {
    route = later()
    const run = await ask('set_setting', { blueprint: 'setting', key: 'acme-region' })
    expect((await session(`/v1/action-runs/${run.id}/decline`, { method: 'POST', ...body({ reason: 'not now' }) })).status).toBe(200)
    const events = await eventsOf(run.id)
    expect(events.map((e) => e.event)).toEqual(['change.stated', 'change.routed', 'change.decided', 'change.ended'])
    expect(events.every((e) => e.digest === run.statementDigest)).toBe(true)
    expect(events.at(-1)).toMatchObject({ outcome: 'refused' })
  })

  it('makes a run wait for its asker\'s own yes when nothing else would hold it', async () => {
    route = { to: 'no_one' }
    const run = await ask('set_setting', { blueprint: 'setting', key: 'acme-region' })
    expect(run).toMatchObject({ state: 'awaiting', heldFor: 'self' })
    route = later()
  })

  it('is asked on the approvals record\'s Approve, which hands it to the run', async () => {
    route = later()
    const run = await ask('set_setting', { blueprint: 'setting', key: 'acme-theme' })
    await hub.approvals.pass()
    const record = await hub.reader.get({ blueprint: 'approval', key: `orrery/run/${run.id}` })
    expect(record!.fields.reason_parts).toContain('Whoever approves gives: The value (required)')
    const mine = await json<MyApprovals>(await session('/v1/mine/approvals?rows=50'))
    const row = mine.rows!.find((r) => r.key === `orrery/run/${run.id}`)!
    expect(Object.keys(row.actions.find((a) => a.id === 'approve_record')!.inputs)).toEqual(['value', 'why'])
    const pressed = (inputs: Record<string, unknown>) => session('/v1/actions/approve_record/run', { method: 'POST', ...body({ entity: { blueprint: 'approval', key: `orrery/run/${run.id}` }, inputs }) })
    const missing = await pressed({})
    expect(missing.status).toBe(400)
    expect(await json(missing)).toMatchObject({ input: 'value' })
    const decided = await pressed({ value: 'green' })
    expect(decided.status).toBe(201)
    expect((await json<ActionRun>(decided)).state).toBe('succeeded')
    expect(await runOf(run.id)).toMatchObject({ state: 'queued', inputs: { value: 'green' } })
  })
})

describe('a feature flag that states its change', () => {
  it('writes its statement when asked, and runs once what runs is proven to be what was approved', async () => {
    route = later()
    const run = await ask('flip_flag', { blueprint: 'feature_flag', key: 'acme-checkout' }, { enabled: true })
    const statement = run.inputs.change as ChangeStatement
    expect(statement).toMatchObject({ writer: { name: 'orrery' }, applier: 'hub', things: [{ blueprint: 'feature_flag', key: 'acme-checkout' }], effects: [{ kind: 'cuts', path: 'in-place', undo: 'yes', subject: { blueprint: 'feature_flag', key: 'acme-checkout' } }] })
    expect(statement.artifact).toEqual(artifactOf('flip_flag', { blueprint: 'feature_flag', key: 'acme-checkout' }, { enabled: true }))
    expect((await eventsOf(run.id)).map((e) => e.event)).toEqual(['change.stated', 'change.routed'])
    expect((await json<ActionRun>(await approve(run.id, { digest: run.statementDigest }))).state).toBe('queued')
    const done = await due(run.id)
    expect(done.state).toBe('succeeded')
    expect(done.outputs).toMatchObject({ statement_check: 'matched' })
    expect((await hub.reader.get({ blueprint: 'feature_flag', key: 'acme-checkout' }))!.fields.enabled).toBe(true)
  })

  it('is refused when what would run is not what was approved', async () => {
    route = later()
    const run = await ask('flip_flag', { blueprint: 'feature_flag', key: 'acme-search' }, { enabled: true })
    expect((await json<ActionRun>(await approve(run.id))).state).toBe('queued')
    await hub.db.query(`UPDATE action_runs SET inputs = jsonb_set(inputs, '{enabled}', 'false') WHERE id = $1`, [run.id])
    const done = await due(run.id)
    expect(done).toMatchObject({ state: 'failed', outputs: { statement_check: 'differed', statement_differs: 'artifact' } })
    expect(done.log.at(-1)!.message).toContain('its backend was not called')
    expect((await hub.reader.get({ blueprint: 'feature_flag', key: 'acme-search' }))!.fields.enabled).toBe(false)
    expect((await eventsOf(run.id)).at(-1)).toMatchObject({ event: 'change.ended', outcome: 'refused', differs: ['artifact'] })
  })
})
