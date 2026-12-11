import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MyApprovals } from '../shared/api.ts'
import type { ActionRun } from '../shared/model.ts'
import type { AccessPolicy } from '../shared/policy.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

// ORY-2005: an entity that waits to be vetted is an approval in the estate's inbox, released by approving its record.
// Its own database: these tests set the hub's audiences, holds, and approvals blueprint.
const DATABASE_URL = (process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery') + '_hold_approvals'

let hub: Hub
let pusher = ''

const as = (email: string, groups = 'User') => (path: string, init?: RequestInit) =>
  hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' })
const json = async <T = Record<string, unknown>>(r: Response | Promise<Response>): Promise<T> => (await (await r).json()) as T
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })

const admin = as('admin@example.org', 'Admin')
// In the vetting audience, with access.values: releases what waits.
const vetter = as('vetter@example.org')
// In the vetting audience, without access.values: sees what waits, releases nothing.
const looker = as('looker@example.org')

const POLICY: AccessPolicy = {
  audiences: [
    { id: 'platform', title: 'Platform', people: ['vetter@example.org', 'looker@example.org'], grants: [], audiences: [] },
    { id: 'readers', title: 'Readers', people: ['reader@example.org'], grants: [], audiences: [] },
  ],
  classes: [],
  edits: [],
  holds: [{ blueprint: 'template', audience: 'platform' }],
}

const push = async (entities: Record<string, unknown>[]) => {
  const machine = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}` } }, { surface: 'machine' }))
  const run = await json<{ id: string }>(machine('/v1/ingest/runs', post({ mode: 'incremental', scope: 'templates' })))
  expect((await machine(`/v1/ingest/runs/${run.id}/entities`, put({ entities }))).status).toBe(200)
  expect((await machine(`/v1/ingest/runs/${run.id}/commit`, post({}))).status).toBe(200)
}

const KEY = (key: string) => `orrery/hold/${encodeURIComponent(`template:${key}`)}`
const record = async (key: string) => (await hub.reader.get({ blueprint: 'approval', key: KEY(key) }))!
const runOn = async (who: typeof admin, action: string, key: string, inputs: Record<string, unknown> = {}) => json<ActionRun>(who(`/v1/actions/${action}/run`, post({ entity: { blueprint: 'approval', key: KEY(key) }, inputs })))
const ended = async (run: ActionRun) => json<ActionRun>(admin(`/v1/action-runs/${run.id}`))
const waiting = async () => (await hub.db.query<{ key: string }>(`SELECT key FROM entity_holds WHERE blueprint = 'template' AND released_at IS NULL ORDER BY key`)).rows.map((r) => r.key)

beforeAll(async () => {
  const pg = await import('pg').then(({ default: m }) => new m.Client({ connectionString: DATABASE_URL.replace(/\/[^/]+$/, '/postgres') }))
  await pg.connect()
  await pg.query(`DROP DATABASE IF EXISTS ${DATABASE_URL.split('/').pop()}`)
  await pg.query(`CREATE DATABASE ${DATABASE_URL.split('/').pop()}`)
  await pg.end()
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })

  const save = async (id: string, spec: Record<string, unknown>) => { const r = await admin(`/v1/blueprints/${id}`, put({ id, ...spec })); expect([r.status, r.status === 200 ? '' : await r.text()]).toEqual([200, '']) }
  await save('person', { title: 'Person', fields: {}, relations: {} })
  await save('template', { title: 'Agent template', fields: {}, relations: {} })
  await save('approval', {
    title: 'Approval',
    fields: { decision: { type: 'enum', values: ['pending', 'approved', 'declined', 'expired'] }, source: { type: 'string' }, kind: { type: 'string' }, reason: { type: 'string' }, requested_by: { type: 'string' }, decided_by: { type: 'string' }, decision_note: { type: 'string' }, url: { type: 'url' } },
    relations: { requester: { target: 'person' }, approvers: { target: 'person', many: true }, template: { target: 'template' } },
  })
  expect((await admin('/v1/access/person', put({ blueprint: 'person' }))).status).toBe(200)
  for (const email of ['admin@example.org', 'vetter@example.org', 'looker@example.org']) expect((await admin('/v1/entities', post({ blueprint: 'person', key: email, title: email }))).status).toBe(201)
  expect((await admin('/v1/posture/policy', post({ policy: POLICY, save: true }))).status).toBe(200)
  expect((await admin('/v1/roles/steward', put({ title: 'Steward', permissions: ['access.values', 'actions.ask'] }))).status).toBe(200)
  expect((await admin('/v1/roles/asker', put({ title: 'Asker', permissions: ['actions.ask'] }))).status).toBe(200)
  for (const who of [vetter, looker]) await who('/v1/whoami')
  expect((await admin('/v1/users/vetter@example.org/roles', put({ roles: ['steward'] }))).status).toBe(200)
  expect((await admin('/v1/users/looker@example.org/roles', put({ roles: ['asker'] }))).status).toBe(200)
  expect((await admin('/v1/access/approvals', put({ blueprint: 'approval' }))).status).toBe(200)
  for (const [id, backend] of [['approve_it', { type: 'decide', verdict: 'approve' }], ['decline_it', { type: 'decide', verdict: 'decline' }], ['release_to', { type: 'decide', verdict: 'approve', to: '{{ inputs.to }}' }]] as const) {
    const inputs = id === 'release_to' ? { to: { type: 'string', required: true } } : {}
    expect((await admin(`/v1/actions/${id}`, put({ title: id, blueprint: 'approval', where: { field: 'decision', op: 'eq', value: 'pending' }, inputs, access: { everyone: true }, listed: false, backend }))).status).toBe(200)
  }
  await hub.sources.save('templates', { title: 'Templates', class: 'pusher', blueprints: ['template'], deleteGrant: [], cadence: '5m', grace: { runs: 1, duration: '0' } })
  pusher = (await hub.sources.issueToken('source', 'templates pusher', { source: 'templates' })).token
})

afterAll(async () => {
  await hub.close()
})

describe('a held entity in the approvals inbox', () => {
  it('waits as a pending record on whoever may release it, and on nobody else', async () => {
    await push([{ blueprint: 'template', key: 'office', title: 'Office' }])
    expect(await waiting()).toEqual(['office'])
    await hub.approvals.pass()
    const rec = await record('office')
    expect(rec.title).toBe('Vet Agent template: Office')
    expect(rec.fields).toMatchObject({ decision: 'pending', source: 'orrery', kind: 'held entry', requested_by: 'templates' })
    expect(rec.relations.approvers?.map((r) => r.key).sort()).toEqual(['admin@example.org', 'vetter@example.org'])
    expect(rec.relations.template?.map((r) => r.key)).toEqual(['office'])
    expect(await json<MyApprovals>(vetter('/v1/mine/approvals'))).toEqual({ blueprint: 'approval', waiting: 1 })
    expect(await json<MyApprovals>(looker('/v1/mine/approvals'))).toEqual({ blueprint: 'approval', waiting: 0 })
  })

  it('offers its approvers an approval and never a decline', async () => {
    const mine = await json<MyApprovals>(vetter('/v1/mine/approvals?rows=10'))
    const ids = mine.rows!.find((r) => r.key === KEY('office'))!.actions.map((a) => a.id).sort()
    expect(ids).toEqual(['approve_it', 'release_to'])
    // Asked anyway, a decline is refused and leaves it held.
    expect((await vetter('/v1/actions/decline_it/run', post({ entity: { blueprint: 'approval', key: KEY('office') }, inputs: {} }))).status).toBeGreaterThanOrEqual(400)
    expect(await waiting()).toEqual(['office'])
  })

  it('refuses a release from someone who may not make one, and keeps it held', async () => {
    const refused = await runOn(looker, 'approve_it', 'office')
    expect((await ended(refused)).state).toBe('failed')
    expect(await waiting()).toEqual(['office'])
  })

  it('releases it to everyone when approved, and the record says so', async () => {
    const done = await runOn(vetter, 'approve_it', 'office')
    expect((await ended(done)).state).toBe('succeeded')
    expect(await waiting()).toEqual([])
    await hub.approvals.pass()
    expect((await record('office')).fields).toMatchObject({ decision: 'approved', decided_by: 'vetter@example.org', decision_note: 'released to everyone it is open to' })
    expect(await json<MyApprovals>(vetter('/v1/mine/approvals'))).toEqual({ blueprint: 'approval', waiting: 0 })
  })

  it('releases it to the audiences an approval names', async () => {
    await push([{ blueprint: 'template', key: 'narrow', title: 'Narrow' }])
    await hub.approvals.pass()
    const done = await runOn(vetter, 'release_to', 'narrow', { to: 'readers' })
    expect((await ended(done)).state).toBe('succeeded')
    const row = (await hub.db.query<{ released_to: string[] | null }>(`SELECT released_to FROM entity_holds WHERE blueprint = 'template' AND key = 'narrow'`)).rows[0]!
    expect(row.released_to).toEqual(['readers'])
  })

  it('expires when the entity goes before anyone vets it', async () => {
    await push([{ blueprint: 'template', key: 'gone', title: 'Gone' }])
    await hub.approvals.pass()
    expect((await record('gone')).fields.decision).toBe('pending')
    await hub.entities.tombstone([{ blueprint: 'template', key: 'gone' }], 'templates', null, { reason: 'explicit delete' }, false)
    await hub.approvals.pass()
    expect((await record('gone')).fields.decision).toBe('expired')
  })

  it('writes a record for a hold that waited before the hub wrote holds here', async () => {
    await push([{ blueprint: 'template', key: 'early', title: 'Early' }])
    // As if held before this hub wrote holds as approvals: no change row names it.
    await hub.db.query(`DELETE FROM changes WHERE kind = 'entity.held' AND key = 'early'`)
    await hub.approvals.pass()
    expect((await record('early')).fields.decision).toBe('pending')
  })
})
