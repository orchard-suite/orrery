import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MergePlan, StarsResponse } from '../shared/api.ts'
import type { Action, Entity } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

// One group of people kept twice in one kind: Platform is a team at department level, under the key its ledger gives
// it, and a team of the same name under a key of its own. The two are made one. The hub derives nothing on the
// request, as on a hub whose kinds are too large for it, so every read here is of what the merge itself left.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let adminKey = ''

const body = (v: unknown) => ({ body: JSON.stringify(v) })
const put = (v: unknown) => ({ method: 'PUT', ...body(v) })
const post = (v: unknown) => ({ method: 'POST', ...body(v) })
const patch = (v: unknown) => ({ method: 'PATCH', ...body(v) })
const as = (email: string, groups: string) => (path: string, init?: RequestInit) =>
  Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const admin = as('ada@example.com', 'Admin')
const bob = as('bob@example.com', 'User')
const machine = (bearer: string, path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...init?.headers } }, { surface: 'machine' }))
const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const ok = async (r: Response | Promise<Response>, status = 200): Promise<void> => {
  const res = await r
  if (res.status !== status) throw new Error(`${res.status}: ${await res.text()}`)
}
const entity = async (id: string): Promise<Entity> => {
  const [blueprint, key] = id.split(':') as [string, string]
  const res = await admin(`/v1/entities/${blueprint}/${encodeURIComponent(key)}`)
  if (res.status !== 200) throw new Error(`${id}: ${res.status} ${await res.text()}`)
  return json(res)
}
const links = (e: Entity, relation: string): string[] => (e.relations[relation] ?? []).map((r) => `${r.blueprint}:${r.key}`).sort()
const linked = async (id: string, relation: string): Promise<string[]> => links(await entity(id), relation)
const list = async (query: string): Promise<{ total: number; entities: Entity[] }> => json(await admin(`/v1/entities?${query}`))
const merge = async (keys: Record<string, string>, preview = false, blueprint = 'team'): Promise<{ status: number; plan: MergePlan; error?: string }> => {
  const res = await admin(`/v1/entities/merge${preview ? '?preview=true' : ''}`, post({ blueprint, keys }))
  const said = await json<MergePlan & { error?: string }>(res)
  return { status: res.status, plan: said, ...(said.error ? { error: said.error } : {}) }
}
async function tool<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = await machine(adminKey, '/mcp', { method: 'POST', headers: { accept: 'application/json, text/event-stream' }, ...body({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  expect(res.status).toBe(200)
  return JSON.parse(((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as T
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8 && (await hub.deriver.depth()); i++) await hub.deriver.drain()
}

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', DERIVE_INLINE_MAX: '1' })
  hub = await createHub(config, 'test', { reset: true })
  await admin('/v1/whoami')
  adminKey = (await json<{ token: string }>(await admin('/v1/me/tokens', post({ name: 'merge' })))).token

  await ok(admin('/v1/blueprints/person', put({ title: 'Person', fields: {}, relations: {} })))
  await ok(
    admin(
      '/v1/blueprints/team',
      put({
        title: 'Team',
        fields: { level: { type: 'string' }, cost_center: { type: 'string' }, notes: { type: 'string' }, channel: { type: 'string' }, teams: { type: 'number', aggregation: { relation: '<-team:parent', fn: 'count' } } },
        relations: { lead: { target: 'person', many: false }, parent: { target: 'team', many: false }, members: { target: 'person', many: true } },
      }),
    ),
  )
  await ok(admin('/v1/blueprints/person', put({ title: 'Person', fields: { email: { type: 'string' } }, relations: { team: { target: 'team', many: false } } })))
  await ok(admin('/v1/blueprints/service', put({ title: 'Service', fields: {}, relations: { owner: { target: 'team', many: false }, support: { target: 'team', many: false, inherit: [{ target: 'platform' }] } } })))

  const make = (blueprint: string, key: string, title: string, fields: Record<string, unknown> = {}) => ok(admin('/v1/entities', post({ blueprint, key, title, fields })), 201)
  await make('person', 'cy', 'Cy', { email: 'bob@example.com' })
  await make('person', 'dee', 'Dee')
  await make('team', '1', 'Platform department', { level: 'department', cost_center: 'CC-1', notes: 'from the department' })
  await make('team', '2', 'Payments', { level: 'department', cost_center: 'CC-2' })
  await make('team', 'platform', 'Platform team', { level: 'team', notes: 'from the team', channel: '#platform' })
  await make('team', 'web', 'Web', { level: 'team' })
  await make('service', 'beacon', 'Beacon')
  await ok(admin('/v1/entities/team/1', patch({ relations: { lead: 'cy', members: ['cy'] } })))
  await ok(admin('/v1/entities/team/platform', patch({ relations: { lead: 'dee', parent: '1', members: ['cy', 'dee'] } })))
  await ok(admin('/v1/entities/team/web', patch({ relations: { parent: 'platform' } })))
  await ok(admin('/v1/entities/person/cy', patch({ relations: { team: 'platform' } })))
  await ok(admin('/v1/entities/service/beacon', patch({ relations: { owner: 'platform' } })))
  await ok(admin('/v1/actions/team_review', put({ title: 'Review', blueprint: 'team', home: 'team:platform', backend: { type: 'caller' }, inputs: {} })))

  await bob('/v1/whoami')
  await ok(bob('/v1/mine/stars/team/platform', { method: 'PUT' }))
  await hub.rules.evaluateAll()
  await settle()
})

afterAll(async () => {
  await hub.close()
})

describe('a merge that cannot be done', () => {
  it('names every reason, and moves nothing', async () => {
    expect((await merge({ platform: '1' }, true, 'nothing')).plan.problems).toEqual(['There is no blueprint "nothing"'])
    expect((await merge({ platform: 'gone' }, true)).plan.problems).toEqual(['"team" has no entity "gone"'])
    expect((await merge({ platform: 'platform' }, true)).plan.problems).toContain('"platform" is named as one thing with itself')
    expect((await merge({ platform: '1', '1': '2' }, true)).plan.problems).toContain('"1" both goes and is kept: merge one pair, then the next')
    expect((await merge({ platform: '1', web: '1' }, true)).plan.problems).toContain('"platform" and "web" would both become "1": merge one, then the other')
    expect((await merge({ a: 'b' }, true, 'orrery_source')).plan.problems).toContain("The hub's own entities are never merged")
    const refused = await merge({ platform: 'gone' })
    expect(refused.status).toBe(409)
    expect(refused.error).toMatch(/no entity "gone"/)
    expect((await entity('team:platform')).id).toBe('team:platform')
  })

  it('is an admin\'s alone, at the page and at the agent door', async () => {
    expect((await bob('/v1/entities/merge?preview=true', post({ blueprint: 'team', keys: { platform: '1' } }))).status).toBe(403)
    expect((await admin('/v1/entities/merge', post({ blueprint: 'team' }))).status).toBe(400)
  })

  it('refuses the kind a signed-in person is', async () => {
    await ok(admin('/v1/access/person', put({ blueprint: 'person', field: 'email' })))
    expect((await merge({ cy: 'dee' }, true, 'person')).plan.problems).toContain('"person" is the blueprint a signed-in person is: two of its entities are never merged')
  })
})

describe('two entities of one blueprint made one', () => {
  it('says what it would do first, through the agent door as through the page', async () => {
    const { status, plan } = await merge({ platform: '1' }, true)
    expect(status).toBe(200)
    // Both name a lead, and both hold a level, notes, and a title: the kept entity's stand. Four links point at the
    // one that goes, one of them inherited, and it points at the one kept, which no single thing does to itself.
    expect(plan).toEqual({ blueprint: 'team', problems: [], merged: [{ from: 'platform', into: '1' }], stands: [{ key: '1', fields: ['level', 'notes', 'title'], relations: ['lead'] }], pointed: 4, dropped: 1, between: ['parent'], rules: [] })
    const shown = await tool<{ applied: boolean; problems: string[]; merged: { count: number }; pointed: number }>('merge_entities', { blueprint: 'team', keys: { platform: '1' } })
    expect(shown).toMatchObject({ applied: false, problems: [], merged: { count: 1 }, pointed: 4 })
    expect((await entity('team:platform')).id).toBe('team:platform')
  })

  it('lists and links what it left right, from the moment it answers', async () => {
    const done = await merge({ platform: '1' })
    expect(done.status, JSON.stringify(done.plan)).toBe(200)
    // Nothing has been derived since: these are the rows the merge left.
    expect(await hub.deriver.depth()).toBeGreaterThan(0)
    const teams = await list('blueprint=team')
    expect(teams.entities.map((e) => e.id).sort()).toEqual(['team:1', 'team:2', 'team:web'])
    expect(teams.total).toBe(3)
    // A row that named the entity that went names the one kept, in a list as on its page.
    expect(links(teams.entities.find((e) => e.id === 'team:web')!, 'parent')).toEqual(['team:1'])
    expect(links((await list('blueprint=service')).entities[0]!, 'owner')).toEqual(['team:1'])
    expect(links((await list('blueprint=person')).entities.find((e) => e.id === 'person:cy')!, 'team')).toEqual(['team:1'])
    expect((await list(`blueprint=team&filter=${encodeURIComponent(JSON.stringify({ relation: 'parent', op: 'eq', value: 'team:1' }))}`)).entities.map((e) => e.id)).toEqual(['team:web'])
  })

  it('keeps what the kept entity held, and takes what it lacked', async () => {
    const platform = await entity('team:1')
    expect(platform.title).toBe('Platform department')
    expect(platform.fields).toMatchObject({ level: 'department', cost_center: 'CC-1', notes: 'from the department', channel: '#platform' })
    expect(links(platform, 'lead')).toEqual(['person:cy'])
    expect(links(platform, 'members')).toEqual(['person:cy', 'person:dee'])
    // What ran between the two is no link of one thing.
    expect(links(platform, 'parent')).toEqual([])
    expect((await hub.db.query(`SELECT 1 FROM relations WHERE blueprint = 'team' AND key = '1' AND target_blueprint = 'team' AND target_key = '1'`)).rowCount).toBe(0)
    expect((await hub.db.query(`SELECT 1 FROM entities WHERE blueprint = 'team' AND key = 'platform'`)).rowCount).toBe(0)
  })

  it('answers the key that went as the entity kept, on a read and on a write', async () => {
    expect((await entity('team:platform')).id).toBe('team:1')
    expect((await entity('team:1')).formerly).toEqual(['team:platform'])
    await ok(admin('/v1/entities/team/platform', patch({ fields: { channel: '#platform-team' } })))
    expect((await entity('team:1')).fields.channel).toBe('#platform-team')
    await ok(admin('/v1/entities/service/beacon', patch({ relations: { owner: 'platform' } })))
    expect(await linked('service:beacon', 'owner')).toEqual(['team:1'])
    expect((await tool<{ id: string }>('get_entity', { id: 'team:platform' })).id).toBe('team:1')
    await hub.sources.save('directory', { title: 'directory', class: 'pusher', blueprints: ['team'], deleteGrant: [], cadence: null })
    const { token } = await hub.sources.issueToken('source', 'directory', { source: 'directory' })
    await ok(machine(token, '/v1/ingest/entities/team/platform', patch({ fields: { cost_center: 'CC-10' } })))
    expect((await entity('team:1')).fields.cost_center).toBe('CC-10')
    expect((await hub.db.query(`SELECT 1 FROM entities WHERE blueprint = 'team' AND key = 'platform'`)).rowCount).toBe(0)
    const res = await admin('/v1/entities', post({ blueprint: 'team', key: 'platform', title: 'Again' }))
    expect(res.status).toBe(409)
  })

  it('carries the history, the timeline, the stars, and a home', async () => {
    const points = await hub.db.query<{ field: string; entry: { value: unknown } }>(`SELECT field, entry FROM value_history WHERE blueprint = 'team' AND key = '1' AND field IN ('channel', 'notes') ORDER BY field, at`)
    // A value it took has the history it had, then the moment it was taken; a value that stood has its own alone.
    expect(points.rows.map((r) => [r.field, r.entry.value]).slice(0, 3)).toEqual([['channel', '#platform'], ['channel', '#platform'], ['channel', '#platform-team']])
    expect(points.rows.filter((r) => r.field === 'notes').map((r) => r.entry.value)).toEqual(['from the department'])
    expect((await hub.db.query(`SELECT 1 FROM value_history WHERE blueprint = 'team' AND key = 'platform' UNION ALL SELECT 1 FROM relation_history WHERE (blueprint = 'team' AND key = 'platform') OR (target_blueprint = 'team' AND target_key = 'platform')`)).rowCount).toBe(0)
    const made = await hub.db.query<{ kind: string }>(`SELECT kind FROM changes WHERE blueprint = 'team' AND key = '1' AND kind = 'entity.created'`)
    expect(made.rowCount).toBe(2)
    const merged = await hub.db.query<{ actor: string; detail: { from: string; stands: { fields: string[]; relations: string[] } } }>(`SELECT actor, detail FROM changes WHERE kind = 'entity.merged' AND outcome = 'ok'`)
    expect(merged.rows).toMatchObject([{ actor: 'ada@example.com', detail: { from: 'platform', stands: { fields: ['level', 'notes', 'title'], relations: ['lead'] } } }])
    expect((await json<StarsResponse>(await bob('/v1/mine/stars'))).stars.map((s) => `${s.blueprint}:${s.key}`)).toEqual(['team:1'])
    expect((await json<Action>(await admin('/v1/actions/team_review'))).home).toBe('team:1')
  })

  it('reads the same once everything is derived again', async () => {
    await settle()
    expect(await hub.deriver.depth()).toBe(0)
    expect((await list('blueprint=team')).entities.map((e) => e.id).sort()).toEqual(['team:1', 'team:2', 'team:web'])
    expect(await linked('team:web', 'parent')).toEqual(['team:1'])
    // What counts who points at it counts them where they point now.
    expect((await entity('team:1')).fields.teams).toBe(1)
    const kept = await hub.db.query<{ blueprint: string; key: string; derived_at: Date; fingerprint: string | null; reads: string[] }>(`SELECT blueprint, key, derived_at, fingerprint, reads FROM derived ORDER BY blueprint, key`)
    for (const row of kept.rows) {
      expect(row.derived_at.getTime(), `${row.blueprint}:${row.key}`).toBeGreaterThan(0)
      expect(row.fingerprint, `${row.blueprint}:${row.key}`).not.toBeNull()
      expect(row.reads, `${row.blueprint}:${row.key}`).not.toContain('team:platform')
    }
    expect(kept.rows.some((r) => r.blueprint === 'team' && r.key === 'platform')).toBe(false)
  })

  it('reads a rule and a filter that name the key that went as naming the entity kept', async () => {
    // A vault's rule lets in the platform team by its key, and that key went: its people are still let in. A rule that
    // names another team lets them in no more than before.
    await ok(admin('/v1/blueprints/vault', put({ title: 'Vault', fields: {}, relations: {}, access: { grants: [{ path: 'team', values: ['platform'] }] } })))
    await ok(admin('/v1/blueprints/safe', put({ title: 'Safe', fields: {}, relations: {}, access: { grants: [{ path: 'team', values: ['web'] }] } })))
    await ok(admin('/v1/entities', post({ blueprint: 'vault', key: 'keys', title: 'Keys', fields: {} })), 201)
    await ok(admin('/v1/entities', post({ blueprint: 'safe', key: 'deeds', title: 'Deeds', fields: {} })), 201)
    await settle()
    const seen = async (blueprint: string) => (await bob(`/v1/entities?blueprint=${blueprint}`)).status
    expect(await seen('vault')).toBe(200)
    expect((await json<{ total: number }>(await bob('/v1/entities?blueprint=vault'))).total).toBe(1)
    expect(await seen('safe')).not.toBe(200)
    const owned = (target: string) => list(`blueprint=service&filter=${encodeURIComponent(JSON.stringify({ relation: 'owner', target }))}`)
    expect((await owned('platform')).entities.map((e) => e.id)).toEqual(['service:beacon'])
    expect((await owned('team:platform')).entities.map((e) => e.id)).toEqual(['service:beacon'])
    expect((await owned('1')).entities.map((e) => e.id)).toEqual(['service:beacon'])
    expect((await owned('web')).entities).toEqual([])
    expect((await list(`blueprint=service&filter=${encodeURIComponent(JSON.stringify({ not: { relation: 'owner', target: 'platform' } }))}`)).entities).toEqual([])
    // A plan names the rules a merge moves the reach of: the one that names the entity that would go, and the one
    // that names the entity kept, here by a key it had before.
    const next = (await merge({ web: '1' }, true)).plan
    expect(next.problems).toEqual([])
    expect(next.rules).toEqual([
      { path: 'team', value: 'platform' },
      { path: 'team', value: 'web' },
    ])
    expect(next.between).toEqual(['parent'])
  })

  it('keeps what a definition gives by the key that went', async () => {
    // The service's support falls to a team its blueprint names by key, and that key is the one that went.
    expect(await linked('service:beacon', 'support')).toEqual(['team:1'])
    await hub.rules.settled()
    await hub.rules.evaluateAll()
    await settle()
    expect(await linked('service:beacon', 'support')).toEqual(['team:1'])
    await ok(admin('/v1/entities', post({ blueprint: 'service', key: 'lantern', title: 'Lantern', fields: {} })), 201)
    await hub.rules.settled()
    await hub.rules.evaluateAll()
    await settle()
    expect(await linked('service:lantern', 'support')).toEqual(['team:1'])
  })

  it('refuses a kind the access policy holds for vetting', async () => {
    const desk = { id: 'desk', title: 'Desk', people: ['desk@example.org'], grants: [], audiences: [] }
    await ok(admin('/v1/posture/policy', post({ policy: { audiences: [desk], classes: [], edits: [], holds: [{ blueprint: 'team', audience: 'desk' }] }, save: true })))
    expect((await merge({ web: '1' }, true)).plan.problems).toEqual(['"team" is held for vetting in the access policy: take the hold off first'])
    await ok(admin('/v1/posture/policy', post({ policy: { audiences: [], classes: [], edits: [], holds: [] }, save: true })))
    expect((await merge({ web: '1' }, true)).plan.problems).toEqual([])
  })
})
