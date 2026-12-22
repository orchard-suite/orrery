import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BlueprintsResponse, ChangesResponse, EntitiesResponse, HoldsResponse, QueryResult, ScorecardResults, ScorecardTrend, SummaryResponse, TokenIssued } from '../shared/api.ts'
import type { Entity } from '../shared/model.ts'
import type { AccessPolicy } from '../shared/policy.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

// ORY-2005: a new entity of a held blueprint is seen only by its vetting audience until a person releases it.
// Its own database: these tests set the hub's audiences and holds, which every other test would then read.
const DATABASE_URL = (process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery') + '_holds'

let hub: Hub
let pusher = ''
let machineToken = ''
let agentKey = ''

const as = (email: string, groups = 'User') => (path: string, init?: RequestInit) =>
  hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' })
const machine = (token: string) => (path: string, init?: RequestInit) =>
  Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...init?.headers } }, { surface: 'machine' }))
const json = async <T = Record<string, unknown>>(r: Response | Promise<Response>): Promise<T> => (await (await r).json()) as T
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })

const admin = as('admin@example.org', 'Admin')
// In the vetting audience, with access.values: releases what waits.
const vetter = as('vetter@example.org')
// In the vetting audience, without access.values: sees what waits, releases nothing.
const looker = as('looker@example.org')
// In the readers audience: sees what is released to readers.
const reader = as('reader@example.org')
// In no audience.
const other = as('other@example.org')

const POLICY: AccessPolicy = {
  audiences: [
    { id: 'platform', title: 'Platform', people: ['vetter@example.org', 'looker@example.org'], grants: [], audiences: [] },
    { id: 'readers', title: 'Readers', people: ['reader@example.org'], grants: [], audiences: [] },
    { id: 'everyone-but', title: 'Everyone but other', people: ['vetter@example.org', 'looker@example.org', 'reader@example.org'], grants: [], audiences: [] },
  ],
  classes: [],
  edits: [],
  holds: [],
}

/** One answer from the agent door, as the tool's text read back as JSON. */
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const res = await machine(token)('/mcp', post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }))
  const sent = await res.text()
  const line = sent.split('\n').find((l) => l.startsWith('data:'))
  const rpc = JSON.parse(line ? line.slice(5) : sent) as { result: { content: { text: string }[] } }
  return JSON.parse(rpc.result.content[0]!.text) as unknown
}

/** Writes entities through the template pusher, as a source would. */
const push = async (entities: Record<string, unknown>[]) => {
  const run = await json<{ id: string }>(machine(pusher)('/v1/ingest/runs', post({ mode: 'incremental', scope: 'templates' })))
  expect((await machine(pusher)(`/v1/ingest/runs/${run.id}/entities`, put({ entities }))).status).toBe(200)
  expect((await machine(pusher)(`/v1/ingest/runs/${run.id}/commit`, post({}))).status).toBe(200)
}

const sees = async (who: typeof admin, key: string, blueprint = 'template') => (await who(`/v1/entities/${blueprint}/${key}`)).status === 200
const keysIn = async (who: typeof admin, blueprint = 'template') => (await json<EntitiesResponse>(who(`/v1/entities?blueprint=${blueprint}`))).entities.map((e) => e.key).sort()
const held = async () => (await hub.db.query<{ key: string }>(`SELECT key FROM entity_holds WHERE blueprint = 'template' AND released_at IS NULL ORDER BY key`)).rows.map((r) => r.key)

beforeAll(async () => {
  const pg = await import('pg').then(({ default: m }) => new m.Client({ connectionString: DATABASE_URL.replace(/\/[^/]+$/, '/postgres') }))
  await pg.connect()
  await pg.query(`DROP DATABASE IF EXISTS ${DATABASE_URL.split('/').pop()}`)
  await pg.query(`CREATE DATABASE ${DATABASE_URL.split('/').pop()}`)
  await pg.end()
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })

  const save = async (id: string, spec: Record<string, unknown>) => expect((await admin(`/v1/blueprints/${id}`, put({ id, ...spec }))).status).toBe(200)
  await save('person', { title: 'Person', fields: {}, relations: {} })
  await save('template', { title: 'Template', fields: { model: { type: 'string' }, budget_cents: { type: 'number', access: { grants: [{ values: ['admin@example.org'] }] } } }, relations: {} })
  await save('run', { title: 'Run', fields: { template_model: { type: 'string', mirror: 'template.model' } }, relations: { template: { target: 'template' } } })
  expect((await admin('/v1/access/person', put({ blueprint: 'person' }))).status).toBe(200)
  for (const email of ['vetter@example.org', 'looker@example.org', 'reader@example.org', 'other@example.org']) expect((await admin('/v1/entities', post({ blueprint: 'person', key: email, title: email }))).status).toBe(201)
  expect((await admin('/v1/posture/policy', post({ policy: POLICY, save: true }))).status).toBe(200)
  // A held blueprint whose own rule lets in only the audiences named: a release never widens past it.
  await save('tool', { title: 'Tool', fields: {}, relations: {}, access: { grants: [], audiences: ['everyone-but'] } })
  expect((await admin('/v1/roles/steward', put({ title: 'Steward', permissions: ['access.values', 'entities.edit'] }))).status).toBe(200)
  for (const who of [vetter, looker, reader, other]) await who('/v1/whoami')
  expect((await admin('/v1/users/vetter@example.org/roles', put({ roles: ['steward'] }))).status).toBe(200)

  await hub.sources.save('templates', { title: 'Templates', class: 'pusher', blueprints: ['template', 'run', 'tool'], deleteGrant: [], cadence: '5m', grace: { runs: 1, duration: '0' } })
  pusher = (await hub.sources.issueToken('source', 'templates pusher', { source: 'templates' })).token
  expect((await admin('/v1/roles/reader', put({ title: 'Reader', permissions: ['actions.ask'] }))).status).toBe(200)
  machineToken = (await json<TokenIssued>(admin('/v1/tokens', post({ kind: 'access', name: 'desk', role: 'reader' })))).token
  agentKey = (await json<TokenIssued>(other('/v1/me/tokens', post({ name: 'claude-code', host: 'laptop-1' })))).token

  // Written before the blueprint is held: counts as released.
  await push([{ blueprint: 'template', key: 'old', title: 'Old', fields: { model: 'small' } }])
})

afterAll(async () => {
  await hub.close()
})

describe('a blueprint is held only when an estate says so', () => {
  it('leaves every new entity open while no hold names its blueprint', async () => {
    await push([{ blueprint: 'template', key: 'early', title: 'Early' }])
    expect(await held()).toEqual([])
    expect(await sees(other, 'early')).toBe(true)
  })

  it('is marked by an admin alone, naming an audience that exists', async () => {
    expect((await vetter('/v1/access/holds', put({ holds: [{ blueprint: 'template', audience: 'platform' }] }))).status).toBe(403)
    expect((await admin('/v1/access/holds', put({ holds: [{ blueprint: 'template', audience: 'nobody' }] }))).status).toBe(400)
    expect((await admin('/v1/access/holds', put({ holds: [{ blueprint: 'orrery_source', audience: 'platform' }] }))).status).toBe(400)
    const saved = await admin('/v1/access/holds', put({ holds: [{ blueprint: 'template', audience: 'platform' }, { blueprint: 'tool', audience: 'platform' }] }))
    expect(saved.status).toBe(200)
    expect(hub.visibility.accessPolicy().holds.map((h) => h.blueprint)).toEqual(['template', 'tool'])
  })

  it('counts what existed before the mark as released', async () => {
    expect(await sees(other, 'old')).toBe(true)
    expect(await sees(other, 'early')).toBe(true)
  })
})

describe('a new entity of a held blueprint', () => {
  beforeAll(async () => {
    await push([
      { blueprint: 'template', key: 'fresh', title: 'Fresh helper', fields: { model: 'large' } },
      { blueprint: 'run', key: 'r1', title: 'Run one', relations: { template: 'fresh' } },
    ])
    expect((await admin('/v1/entities', post({ blueprint: 'template', key: 'handmade', title: 'Handmade' }))).status).toBe(201)
  })

  it('starts held, whether a source or a person made it', async () => {
    expect(await held()).toEqual(['fresh', 'handmade'])
  })

  it('is seen by its vetting audience, admins, and machine access tokens', async () => {
    expect(await sees(vetter, 'fresh')).toBe(true)
    expect(await sees(looker, 'fresh')).toBe(true)
    expect(await sees(admin, 'fresh')).toBe(true)
    expect((await machine(machineToken)('/v1/entities/template/fresh')).status).toBe(200)
    expect(await keysIn(vetter)).toEqual(['early', 'fresh', 'handmade', 'old'])
  })

  it('is left out of everyone else\'s page, grid, and search', async () => {
    expect(await sees(other, 'fresh')).toBe(false)
    expect(await sees(reader, 'handmade')).toBe(false)
    expect(await keysIn(other)).toEqual(['early', 'old'])
    const searched = await json<EntitiesResponse>(other(`/v1/entities?filter=${encodeURIComponent(JSON.stringify({ search: 'helper' }))}`))
    expect(searched.entities.map((e) => e.key)).toEqual([])
    expect((await json<EntitiesResponse>(vetter(`/v1/entities?filter=${encodeURIComponent(JSON.stringify({ search: 'helper' }))}`))).entities.map((e) => e.key)).toEqual(['fresh'])
  })

  it('is left out of the counts: the catalog, the grid, and the summary', async () => {
    expect((await json<BlueprintsResponse>(other('/v1/blueprints'))).counts.template).toBe(2)
    expect((await json<BlueprintsResponse>(vetter('/v1/blueprints'))).counts.template).toBe(4)
    expect((await json<EntitiesResponse>(other('/v1/entities?blueprint=template'))).total).toBe(2)
    const summary = await json<SummaryResponse>(other('/v1/summary'))
    expect(summary.blueprints.find((b) => b.id === 'template')).toMatchObject({ active: 2 })
  })

  it('is left out of a query, an export, and a link or walk from what points at it', async () => {
    const answer = await json<QueryResult>(other('/v1/query', post({ sources: [{ blueprint: 'template' }], columns: ['title'] })))
    expect(answer.rows.map((r) => r.key).sort()).toEqual(['early', 'old'])
    const exported = await (await other('/v1/export?blueprint=template&scope=all')).text()
    expect(exported).not.toContain('fresh')
    expect(exported).toContain('old')
    const run = await json<Entity>(other('/v1/entities/run/r1'))
    expect(run.relations.template).toBeUndefined()
    // A field worked out through a blueprint something is held from them in is withheld with it.
    expect(run.fields.template_model).toBeUndefined()
    expect((await json<Entity>(vetter('/v1/entities/run/r1'))).fields.template_model).toBe('large')
    const walk = await json<{ nodes: Entity[]; edges: unknown[] }>(other('/v1/entities/run/r1/related?direction=out'))
    expect(walk.nodes.map((n) => n.key)).toEqual(['r1'])
    expect(walk.edges).toEqual([])
  })

  it('is left out of a scorecard\'s rows and counts, and of its kept past', async () => {
    expect((await admin('/v1/scorecards/has_model', put({ blueprint: 'template', title: 'Has a model', levels: [{ name: 'Set', rules: [{ id: 'model', title: 'Model', where: { field: 'model', op: 'exists' } }] }] }))).status).toBe(200)
    const theirs = await json<ScorecardResults>(other('/v1/scorecards/has_model/results'))
    expect(theirs.rows.map((r) => r.entity.key).sort()).toEqual(['early', 'old'])
    expect(theirs.counts.reduce((n, c) => n + c, 0)).toBe(2)
    expect((await json<ScorecardResults>(vetter('/v1/scorecards/has_model/results'))).rows.map((r) => r.entity.key).sort()).toEqual(['early', 'fresh', 'handmade', 'old'])
    expect((await json<ScorecardTrend>(other('/v1/scorecards/has_model/trend'))).days).toEqual([])
  })

  it('is left out of a filter that names it, and refused where a relation to it would tell', async () => {
    const byTarget = await other(`/v1/entities?blueprint=run&filter=${encodeURIComponent(JSON.stringify({ relation: 'template', target: 'template:fresh' }))}`)
    expect(byTarget.status).toBe(404)
    expect((await vetter(`/v1/entities?blueprint=run&filter=${encodeURIComponent(JSON.stringify({ relation: 'template', target: 'template:fresh' }))}`)).status).toBe(200)
  })

  it('is left out of the agent door', async () => {
    expect(await tool(agentKey, 'get_entity', { id: 'template:fresh' })).toMatchObject({ error: expect.stringContaining('template:fresh') })
    expect(JSON.stringify(await tool(agentKey, 'search_entities', { q: 'helper' }))).not.toContain('fresh')
  })

  it('is left out when a member asks whether a person sees it', async () => {
    const letsIn = async (address: string, entity: string) => (await json<{ letsIn: boolean }>(machine(machineToken)('/v1/access/lets-in', post({ address, entity })))).letsIn
    expect(await letsIn('other@example.org', 'template:fresh')).toBe(false)
    expect(await letsIn('vetter@example.org', 'template:fresh')).toBe(true)
    expect(await letsIn('other@example.org', 'template:old')).toBe(true)
  })

  it('cannot be changed or linked to by someone it is held from', async () => {
    expect((await other('/v1/entities/template/fresh', { method: 'PATCH', body: JSON.stringify({ fields: { model: 'x' } }) })).status).toBe(404)
  })

  it('is listed for its vetting audience to release, and for nobody else', async () => {
    const list = await json<HoldsResponse>(vetter('/v1/access/holds'))
    expect(list.waiting.map((w) => w.key)).toEqual(['fresh', 'handmade'])
    expect(list.waiting[0]).toMatchObject({ blueprint: 'template', title: 'Fresh helper', owner: 'templates' })
    expect(list.blueprints.find((b) => b.blueprint === 'template')).toMatchObject({ audience: 'platform', releases: true })
    expect((await json<HoldsResponse>(looker('/v1/access/holds'))).blueprints.find((b) => b.blueprint === 'template')?.releases).toBe(false)
    expect(await json<HoldsResponse>(other('/v1/access/holds'))).toMatchObject({ blueprints: [], waiting: [] })
  })
})

describe('a release', () => {
  it('is a person\'s: never an agent, never someone outside the vetting audience, never one without access.values', async () => {
    expect((await machine(agentKey)('/v1/access/holds/template/fresh/release', post({}))).status).toBe(403)
    expect((await other('/v1/access/holds/template/fresh/release', post({}))).status).toBe(404)
    expect((await looker('/v1/access/holds/template/fresh/release', post({}))).status).toBe(403)
    expect(await held()).toEqual(['fresh', 'handmade'])
  })

  it('opens it to the audiences named, and no one else', async () => {
    const res = await vetter('/v1/access/holds/template/fresh/release', post({ to: ['readers'] }))
    expect(res.status).toBe(200)
    expect(await sees(reader, 'fresh')).toBe(true)
    expect(await sees(other, 'fresh')).toBe(false)
    expect(await held()).toEqual(['handmade'])
  })

  it('opens it to everyone its blueprint lets in, as one recorded act', async () => {
    expect((await vetter('/v1/access/holds/template/fresh/release', post({}))).status).toBe(200)
    expect(await sees(other, 'fresh')).toBe(true)
    expect((await json<Entity>(other('/v1/entities/run/r1'))).relations.template).toBeDefined()
    const rows = (await json<ChangesResponse>(admin('/v1/changes?kind=access.released'))).changes
    expect(rows.map((r) => ({ key: r.key, actor: r.actor, to: (r.detail as { to: unknown }).to }))).toEqual([
      { key: 'fresh', actor: 'vetter@example.org', to: 'everyone' },
      { key: 'fresh', actor: 'vetter@example.org', to: ['readers'] },
    ])
  })

  it('never widens past the blueprint\'s own rule, and field rules still hold', async () => {
    // The field rule on budget_cents lets in an admin alone, released or not.
    await push([{ blueprint: 'template', key: 'priced', title: 'Priced', fields: { budget_cents: 900 } }])
    expect((await admin('/v1/access/holds/template/priced/release', post({}))).status).toBe(200)
    expect((await json<Entity>(other('/v1/entities/template/priced'))).fields.budget_cents).toBeUndefined()
    await push([{ blueprint: 'tool', key: 'hammer', title: 'Hammer' }])
    expect(await sees(reader, 'hammer', 'tool')).toBe(false)
    expect((await admin('/v1/access/holds/tool/hammer/release', post({}))).status).toBe(200)
    expect(await sees(reader, 'hammer', 'tool')).toBe(true)
    expect(await sees(other, 'hammer', 'tool')).toBe(false)
  })
})

describe('a change a source marks to vet again', () => {
  it('holds the entity again until it is released', async () => {
    await push([{ blueprint: 'template', key: 'old', title: 'Old', fields: { model: 'medium' } }])
    expect(await sees(other, 'old')).toBe(true)
    await push([{ blueprint: 'template', key: 'old', title: 'Old', fields: { model: 'large' }, vet: true }])
    expect(await sees(other, 'old')).toBe(false)
    expect(await sees(vetter, 'old')).toBe(true)
    expect((await vetter('/v1/access/holds/template/old/release', post({}))).status).toBe(200)
    expect(await sees(other, 'old')).toBe(true)
  })

  it('keeps serving the version released before while the new one waits (ORY-2005 point 5)', async () => {
    const ask = async (address: string) => json<{ letsIn: boolean; released?: { values: Record<string, unknown> | null } }>(machine(machineToken)('/v1/access/lets-in', post({ address, entity: 'template:old' })))
    await push([{ blueprint: 'template', key: 'old', title: 'Old', fields: { model: 'huge' }, vet: true }])
    // The new version stays kept from them; the one released before is still theirs, with the values a person released.
    expect(await sees(other, 'old')).toBe(false)
    expect(await ask('other@example.org')).toMatchObject({ letsIn: false, released: { values: { model: 'large' } } })
    // Held again while it waits, it still serves that same version, never the unreleased one between.
    await push([{ blueprint: 'template', key: 'old', title: 'Old', fields: { model: 'giant' }, vet: true }])
    expect(await ask('other@example.org')).toMatchObject({ letsIn: false, released: { values: { model: 'large' } } })
    expect(await ask('vetter@example.org')).toEqual({ letsIn: true })
    expect((await vetter('/v1/access/holds/template/old/release', post({ to: ['readers'] }))).status).toBe(200)
    // Released to readers alone, then held again: the version before serves readers, and nobody else.
    await push([{ blueprint: 'template', key: 'old', title: 'Old', fields: { model: 'vast' }, vet: true }])
    expect(await ask('reader@example.org')).toMatchObject({ letsIn: false, released: { values: { model: 'giant' } } })
    expect(await ask('other@example.org')).toEqual({ letsIn: false })
    expect((await vetter('/v1/access/holds/template/old/release', post({}))).status).toBe(200)
  })

  it('changes nothing on a blueprint nobody holds', async () => {
    await push([{ blueprint: 'run', key: 'r2', title: 'Run two', vet: true }])
    expect(await sees(other, 'r2', 'run')).toBe(true)
  })
})

describe('a blueprint no longer held', () => {
  it('keeps nothing back', async () => {
    expect(await sees(other, 'handmade')).toBe(false)
    expect((await admin('/v1/access/holds', put({ holds: [] }))).status).toBe(200)
    expect(await sees(other, 'handmade')).toBe(true)
  })
})
