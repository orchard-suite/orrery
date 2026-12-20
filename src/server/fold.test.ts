import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FoldPlan, SavedQuery, StarsResponse } from '../shared/api.ts'
import type { Action, Blueprint, Entity } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

// One group of people kept as two kinds, a department and a team, folded into one. The estate's own names: Platform
// is a department and a team of the same name, Payments a department alone, Web a team alone.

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
const linked = async (id: string, relation: string): Promise<string[]> => ((await entity(id)).relations[relation] ?? []).map((r) => `${r.blueprint}:${r.key}`).sort()
const fold = async (req: unknown, preview = false): Promise<{ status: number; plan: FoldPlan; error?: string }> => {
  const res = await admin(`/v1/model/fold${preview ? '?preview=true' : ''}`, post(req))
  const said = await json<FoldPlan & { error?: string }>(res)
  return { status: res.status, plan: said, ...(said.error ? { error: said.error } : {}) }
}
async function tool<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = await machine(adminKey, '/mcp', { method: 'POST', headers: { accept: 'application/json, text/event-stream' }, ...body({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  expect(res.status).toBe(200)
  return JSON.parse(((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text) as T
}

const MARK = { field: 'level', value: 'department' }
const ASKED = { from: 'department', into: 'team', keys: { '1': 'platform', '2': 'payments' }, mark: MARK }

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' })
  hub = await createHub(config, 'test', { reset: true })
  await admin('/v1/whoami')
  adminKey = (await json<{ token: string }>(await admin('/v1/me/tokens', post({ name: 'fold' })))).token

  await ok(admin('/v1/blueprints/person', put({ title: 'Person', fields: {}, relations: {} })))
  await ok(admin('/v1/blueprints/department', put({ title: 'Department', fields: { level: { type: 'string' }, cost_center: { type: 'string' }, notes: { type: 'string' } }, relations: { lead: { target: 'person', many: false } } })))
  await ok(admin('/v1/blueprints/team', put({ title: 'Team', fields: { level: { type: 'string' }, notes: { type: 'string' } }, relations: { lead: { target: 'person', many: false }, department: { target: 'department', many: false } } })))
  await ok(admin('/v1/blueprints/person', put({ title: 'Person', fields: {}, relations: { department: { target: 'department', many: false }, team: { target: 'team', many: false } } })))
  await ok(admin('/v1/blueprints/service', put({ title: 'Service', fields: {}, relations: { sponsor: { target: 'department', many: false }, owner: { target: 'team', many: false } } })))

  const make = (blueprint: string, key: string, title: string, fields: Record<string, unknown> = {}) => ok(admin('/v1/entities', post({ blueprint, key, title, fields })), 201)
  await make('person', 'cy', 'Cy')
  await make('person', 'dee', 'Dee')
  await make('department', '1', 'Platform', { level: 'department', cost_center: 'CC-1', notes: 'from the department' })
  await make('department', '2', 'Payments', { level: 'department', cost_center: 'CC-2' })
  await make('team', 'platform', 'Platform team', { level: 'team', notes: 'from the team' })
  await make('team', 'web', 'Web', { level: 'team' })
  await make('service', 'beacon', 'Beacon')
  await ok(admin('/v1/entities/department/1', patch({ relations: { lead: 'cy' } })))
  await ok(admin('/v1/entities/department/2', patch({ relations: { lead: 'cy' } })))
  await ok(admin('/v1/entities/team/platform', patch({ relations: { lead: 'dee', department: '1' } })))
  await ok(admin('/v1/entities/team/web', patch({ relations: { department: '2' } })))
  await ok(admin('/v1/entities/person/cy', patch({ relations: { department: '1', team: 'platform' } })))
  await ok(admin('/v1/entities/person/dee', patch({ relations: { department: '2' } })))
  await ok(admin('/v1/entities/service/beacon', patch({ relations: { sponsor: '1', owner: 'platform' } })))

  await bob('/v1/whoami')
  await ok(bob('/v1/mine/stars/department/2', { method: 'PUT' }))
})

afterAll(async () => {
  await hub.close()
})

describe('a fold that cannot be done', () => {
  it('names what the target lacks, and moves nothing', async () => {
    const { status, plan } = await fold(ASKED, true)
    expect(status).toBe(200)
    expect(plan.problems).toEqual(['"team" has no field "cost_center": add it there, or take it off "department"'])
    const refused = await fold(ASKED)
    expect(refused.status).toBe(409)
    expect(refused.error).toMatch(/no field "cost_center"/)
    expect((await entity('department:1')).blueprint).toBe('department')
    await ok(admin('/v1/blueprints/team', patch({ fields: { cost_center: { type: 'string' } } })))
    expect((await fold(ASKED, true)).plan.problems).toEqual([])
  })

  it('refuses a fold into itself, of nothing, of the hub, and by anyone but an admin', async () => {
    expect((await fold({ from: 'team', into: 'team' }, true)).plan.problems).toEqual(['A blueprint cannot be folded into itself'])
    expect((await fold({ from: 'nothing', into: 'team' }, true)).plan.problems).toEqual(['There is no blueprint "nothing"'])
    expect((await fold({ from: 'orrery_source', into: 'team' }, true)).plan.problems).toContain("The hub's own blueprints are never folded")
    expect((await bob('/v1/model/fold?preview=true', post(ASKED))).status).toBe(403)
  })

  it('refuses a kind the access policy opens by an edit rule, or holds for vetting', async () => {
    // Folded, an edit rule on departments would open every team, and a hold on them would hold none: an admin moves each first.
    const desk = { id: 'desk', title: 'Desk', people: ['desk@example.org'], grants: [], audiences: [] }
    const policy = { audiences: [desk], classes: [], edits: [{ id: 'notes', title: 'Notes', blueprints: ['department'], fields: ['cost_center'], relations: [], audiences: ['desk'] }], holds: [{ blueprint: 'department', audience: 'desk' }] }
    await ok(admin('/v1/posture/policy', post({ policy, save: true })))
    const { problems } = (await fold(ASKED, true)).plan
    expect(problems).toContainEqual(expect.stringContaining('An edit rule of the access policy names "department"'))
    expect(problems).toContain('"department" is held for vetting in the access policy: take the hold off first')
    await ok(admin('/v1/posture/policy', post({ policy: { audiences: [], classes: [], edits: [], holds: [] }, save: true })))
    expect((await fold(ASKED, true)).plan.problems).toEqual([])
  })

  it('refuses two entities under one key, and a key that would answer for two', async () => {
    expect((await fold({ ...ASKED, keys: { '1': 'platform', '2': 'platform' } }, true)).plan.problems).toContain('"1" and "2" would both become "platform"')
    // Left unnamed, a key the target holds is no merge: the caller says so.
    await ok(admin('/v1/entities', post({ blueprint: 'team', key: '2', title: 'Two' })), 201)
    expect((await fold({ ...ASKED, keys: { '1': 'platform' } }, true)).plan.problems).toContain('"team" already holds an entity "2": name it in keys to say the two are one thing, or give "2" another key')
    expect((await fold(ASKED, true)).plan.problems).toContain('"2" changes its key, and "team" holds another entity "2": the old key could not answer for both')
    await ok(admin('/v1/entities/team/2', { method: 'DELETE' }))
    await hub.db.query(`DELETE FROM entities WHERE blueprint = 'team' AND key = '2'`)
    expect((await fold(ASKED, true)).plan.problems).toEqual([])
  })

  it('asks for a mark where something reads every entity of the kind', async () => {
    const action: Partial<Action> = { title: 'Review a department', blueprint: 'department', backend: { type: 'caller' }, inputs: { other: { type: 'entity', blueprint: 'department', title: 'Another' } }, access: { everyone: true } }
    await ok(admin('/v1/actions/department_review', put(action)))
    await ok(admin('/v1/scorecards/department_ready', put({ title: 'Ready', blueprint: 'department', levels: [{ name: 'Bronze', rules: [{ id: 'led', title: 'Has a lead', where: { relation: 'lead', op: 'exists' } }] }] })))
    const saved = await json<SavedQuery>(await admin('/v1/queries', post({ title: 'Departments', shared: true, home: 'department:2', spec: { sources: [{ blueprint: 'department', clauses: [] }], columns: ['title'] } })))
    expect(saved.id).toBeTruthy()
    const { plan } = await fold({ from: 'department', into: 'team', keys: ASKED.keys }, true)
    expect(plan.problems).toHaveLength(1)
    // The id itself is one of them: whoever lists departments from outside the hub asks for every one.
    expect(plan.problems[0]).toMatch(/^5 things ask for every entity of "department" .*reads of department.*give the fold a mark/)
    // A mark tells the folded from the rest, so every one of them holds it and no other does.
    expect((await fold({ ...ASKED, mark: { field: 'level', value: 'team' } }, true)).plan.problems.join('\n')).toMatch(/2 of "department" do not hold "team" in "level"[\s\S]*1 of "team" already hold "team" in "level" \(web\)/)
  })
})

describe('a fold', () => {
  let plan: FoldPlan

  it('says what it will do before it does it', async () => {
    plan = (await fold(ASKED, true)).plan
    expect(plan).toMatchObject({
      problems: [],
      moved: 1,
      merged: [{ from: '1', into: 'platform' }],
      rekeyed: 2,
      retargeted: ['orrery_schedule.on_department', 'person.department', 'service.sponsor', 'team.department'],
      narrowed: ['action department_review', 'input department_review.other', 'scorecard department_ready', expect.stringMatching(/^query /), 'reads of department'],
    })
    expect(plan.stands).toEqual([{ key: 'platform', fields: ['notes', 'title'] }])
    expect((await entity('department:2')).id).toBe('department:2')
  })

  it('moves every entity, through the agent door as through the page', async () => {
    const shown = await tool<{ applied: boolean; problems: string[]; merged: { count: number } }>('fold_blueprint', ASKED)
    expect(shown).toMatchObject({ applied: false, problems: [], merged: { count: 1 } })
    const done = await fold(ASKED)
    expect(done.status).toBe(200)
    expect(done.plan).toMatchObject({ moved: 1, rekeyed: 2 })
    expect((await admin('/v1/blueprints/department')).status).toBe(200)
    const team = await json<Blueprint>(await admin('/v1/blueprints/team'))
    expect(team.formerly).toContain('department')
    expect((await json<{ blueprints: { id: string }[] }>(await admin('/v1/blueprints'))).blueprints.map((b) => b.id)).not.toContain('department')
  })

  it('keeps what a moved entity held, under the key it was given', async () => {
    const payments = await entity('team:payments')
    expect(payments).toMatchObject({ id: 'team:payments', title: 'Payments', fields: { level: 'department', cost_center: 'CC-2' } })
    expect(await linked('team:payments', 'lead')).toEqual(['person:cy'])
  })

  it('makes two records of one group one: the team keeps its own, and takes what it lacked', async () => {
    const platform = await entity('team:platform')
    expect(platform.title).toBe('Platform team')
    expect(platform.fields).toMatchObject({ level: 'department', cost_center: 'CC-1', notes: 'from the team' })
    expect(await linked('team:platform', 'lead')).toEqual(['person:dee'])
    // What it took is a change of it, and its history says so after the history that came with it; what it kept has the history it had.
    const points = await hub.db.query<{ field: string; entry: { value: unknown } }>(`SELECT field, entry FROM value_history WHERE blueprint = 'team' AND key = 'platform' AND field IN ('cost_center', 'level', 'notes') ORDER BY field, at`)
    expect(points.rows.map((r) => [r.field, r.entry.value])).toEqual([['cost_center', 'CC-1'], ['cost_center', 'CC-1'], ['level', 'team'], ['level', 'department'], ['notes', 'from the team']])
  })

  it('points every link at what the department became', async () => {
    expect(await linked('person:cy', 'department')).toEqual(['team:platform'])
    expect(await linked('person:cy', 'team')).toEqual(['team:platform'])
    expect(await linked('person:dee', 'department')).toEqual(['team:payments'])
    expect(await linked('service:beacon', 'sponsor')).toEqual(['team:platform'])
    expect(await linked('team:web', 'department')).toEqual(['team:payments'])
  })

  it("renames the hub's own relation to the kind that went", async () => {
    const schedule = await json<Blueprint>(await admin('/v1/blueprints/orrery_schedule'))
    expect(Object.keys(schedule.relations)).toContain('on_team')
    expect(Object.keys(schedule.relations)).not.toContain('on_department')
    expect(schedule.relations.on_team).toMatchObject({ target: 'team' })
  })

  it('answers every old id as the entity it became, on a read and on a write', async () => {
    expect((await entity('department:2')).id).toBe('team:payments')
    expect((await entity('department:1')).id).toBe('team:platform')
    expect((await entity('team:1')).id).toBe('team:platform')
    // Each entity names every other id it answers to, so whatever stored one can follow it.
    expect((await entity('team:platform')).formerly?.sort()).toEqual(['department:1', 'department:platform', 'team:1'])
    expect((await entity('team:payments')).formerly?.sort()).toEqual(['department:2', 'department:payments', 'team:2'])
    await ok(admin('/v1/entities/department/2', patch({ fields: { notes: 'by its old id' } })))
    expect((await entity('team:payments')).fields.notes).toBe('by its old id')
    // A link written by the old key lands on what it became.
    await ok(admin('/v1/entities/service/beacon', patch({ relations: { sponsor: '2' } })))
    expect(await linked('service:beacon', 'sponsor')).toEqual(['team:payments'])
    await ok(admin('/v1/entities/service/beacon', patch({ relations: { sponsor: 'department:1' } })))
    expect(await linked('service:beacon', 'sponsor')).toEqual(['team:platform'])
    expect((await tool<{ id: string }>('get_entity', { id: 'department:2' })).id).toBe('team:payments')
    const found = await json<{ entities: { id: string }[] }>(await admin(`/v1/entities?blueprint=person&filter=${encodeURIComponent(JSON.stringify({ relatedTo: 'department:2' }))}`))
    // Cy leads it and Dee is in it.
    expect(found.entities.map((e) => e.id).sort()).toEqual(['person:cy', 'person:dee'])
  })

  it('lets a source that still writes the old kind write what it became', async () => {
    await hub.sources.save('directory', { title: 'directory', class: 'pusher', blueprints: ['department'], deleteGrant: [], cadence: null })
    const { token } = await hub.sources.issueToken('source', 'directory', { source: 'directory' })
    await ok(machine(token, '/v1/ingest/entities/department/2', patch({ fields: { cost_center: 'CC-20' } })))
    expect((await entity('team:payments')).fields.cost_center).toBe('CC-20')
    expect((await hub.db.query(`SELECT 1 FROM entities WHERE blueprint = 'department' OR (blueprint = 'team' AND key IN ('1', '2'))`)).rowCount).toBe(0)
  })

  it('never gives a former key to a new entity', async () => {
    const res = await admin('/v1/entities', post({ blueprint: 'team', key: '2', title: 'Two' }))
    expect(res.status).toBe(409)
    expect((await json<{ error: string }>(res)).error).toMatch(/"2" is a key team:payments was known by before/)
  })

  it('narrows what asked for every department to the teams that hold the mark', async () => {
    const leaf = { field: 'level', op: 'eq', value: 'department' }
    const action = await json<Action>(await admin('/v1/actions/department_review'))
    expect(action).toMatchObject({ blueprint: 'team', where: leaf, inputs: { other: { blueprint: 'team', where: leaf } } })
    const card = (await json<{ scorecards: { id: string; blueprint: string; where?: unknown }[] }>(await admin('/v1/scorecards'))).scorecards.find((s) => s.id === 'department_ready')!
    expect(card).toMatchObject({ blueprint: 'team', where: leaf })
    const query = (await json<{ queries: SavedQuery[] }>(await admin('/v1/queries'))).queries.find((q) => q.title === 'Departments')!
    expect(query.home).toMatchObject({ id: 'team:payments' })
    expect(query.spec.sources).toEqual([{ blueprint: 'team', clauses: [leaf] }])
    const rows = await json<{ rows: { values: unknown[] }[] }>(await admin(`/v1/queries/${query.id}/run`))
    expect(rows.rows.map((r) => r.values[0]).sort()).toEqual(['Payments', 'Platform team'])
  })

  it('reads the old id as the teams that hold the mark, and the new one as every team', async () => {
    expect((await json<Blueprint>(await admin('/v1/blueprints/team'))).folded).toEqual({ department: [MARK] })
    const listed = async (ask: typeof admin, query: string): Promise<string[]> => (await json<{ entities: { id: string }[] }>(await ask(`/v1/entities?${query}`))).entities.map((e) => e.id).sort()
    expect(await listed(admin, 'blueprint=department')).toEqual(['team:payments', 'team:platform'])
    expect(await listed(bob, 'blueprint=department')).toEqual(['team:payments', 'team:platform'])
    expect(await listed(admin, 'blueprint=team')).toEqual(['team:payments', 'team:platform', 'team:web'])
    // A caller's own filter narrows it further, and the count is of what it names.
    expect(await listed(admin, `blueprint=department&filter=${encodeURIComponent(JSON.stringify({ field: 'cost_center', op: 'eq', value: 'CC-20' }))}`)).toEqual(['team:payments'])
    expect((await json<{ total: number }>(await admin('/v1/entities?blueprint=department&limit=1'))).total).toBe(2)
    // An agent, and a query that names the old kind, read the same.
    expect((await tool<{ total: number }>('search_entities', { blueprint: 'department' })).total).toBe(2)
    expect((await tool<{ total: number }>('search_entities', { blueprint: 'team' })).total).toBe(3)
    const rows = await json<{ rows: { key: string }[] }>(await admin('/v1/query', post({ sources: [{ blueprint: 'department', clauses: [] }], columns: ['title'] })))
    expect(rows.rows.map((r) => r.key).sort()).toEqual(['payments', 'platform'])
  })

  it('holds a read by the old id to what the reader may see', async () => {
    const team = await json<Blueprint>(await admin('/v1/blueprints/team'))
    const hidden = { access: { grants: [{ values: ['ada@example.com'] }] } }
    await ok(admin('/v1/blueprints/team', put({ ...team, fields: { ...team.fields, cost_center: { ...team.fields.cost_center, ...hidden } } })))
    const probe = encodeURIComponent(JSON.stringify({ field: 'cost_center', op: 'eq', value: 'CC-20' }))
    expect((await bob(`/v1/entities?blueprint=team&filter=${probe}`)).status).toBe(404)
    expect((await bob(`/v1/entities?blueprint=department&filter=${probe}`)).status).toBe(404)
    expect((await bob('/v1/query', post({ sources: [{ blueprint: 'department', clauses: [{ field: 'cost_center', op: 'eq', value: 'CC-20' }] }], columns: ['title'] }))).status).toBe(403)
    // The mark is a condition like any other: a reader who may not see its field is not told which teams hold it.
    await ok(admin('/v1/blueprints/team', put({ ...team, fields: { ...team.fields, level: { ...team.fields.level, ...hidden } } })))
    expect((await bob('/v1/entities?blueprint=department')).status).toBe(404)
    expect((await bob('/v1/entities?blueprint=team')).status).toBe(200)
    await ok(admin('/v1/blueprints/team', put(team)))
    expect((await bob('/v1/entities?blueprint=department')).status).toBe(200)
  })

  it('keeps what an old id names through a save, and lets it go when asked', async () => {
    const team = await json<Blueprint>(await admin('/v1/blueprints/team'))
    const { folded: _folded, ...plain } = team
    // A writer that never heard of the fold says nothing of it, and it stands.
    await ok(admin('/v1/blueprints/team', put(plain)))
    expect((await json<Blueprint>(await admin('/v1/blueprints/team'))).folded).toEqual({ department: [MARK] })
    const refused = async (folded: unknown): Promise<string> => {
      const res = await admin('/v1/blueprints/team', put({ ...plain, folded }))
      expect(res.status).toBe(400)
      return (await json<{ error: string }>(res)).error
    }
    expect(await refused({ squad: [MARK] })).toMatch(/"folded" names "squad", which "team" was never known by/)
    expect(await refused({ department: [{ field: 'headcount', value: 'department' }] })).toMatch(/a mark is a stored field of "team"/)
    // An empty list lets it go, and the old id names every team again.
    await ok(admin('/v1/blueprints/team', put({ ...plain, folded: { department: [] } })))
    expect((await json<Blueprint>(await admin('/v1/blueprints/team'))).folded).toBeUndefined()
    expect((await json<{ total: number }>(await admin('/v1/entities?blueprint=department&limit=1'))).total).toBe(3)
    await ok(admin('/v1/blueprints/team', put({ ...plain, folded: { department: [MARK] } })))
    expect((await json<{ total: number }>(await admin('/v1/entities?blueprint=department&limit=1'))).total).toBe(2)
  })

  it('carries the history, the timeline, and the stars', async () => {
    const points = await hub.db.query<{ n: string }>(`SELECT count(*) AS n FROM value_history WHERE blueprint = 'team' AND key = 'payments' AND field = 'cost_center'`)
    expect(Number(points.rows[0]!.n)).toBeGreaterThanOrEqual(2)
    expect((await hub.db.query(`SELECT 1 FROM value_history WHERE blueprint = 'department' UNION ALL SELECT 1 FROM relation_history WHERE blueprint = 'department' OR target_blueprint = 'department'`)).rowCount).toBe(0)
    const created = await hub.db.query<{ kind: string }>(`SELECT kind FROM changes WHERE blueprint = 'team' AND key = 'payments' AND kind = 'entity.created'`)
    expect(created.rowCount).toBe(1)
    expect((await json<StarsResponse>(await bob('/v1/mine/stars'))).stars.map((s) => `${s.blueprint}:${s.key}`)).toEqual(['team:payments'])
    const folded = await hub.db.query<{ detail: { foldedFrom: string; moved: number } }>(`SELECT detail FROM changes WHERE kind = 'blueprint.changed' AND detail ? 'foldedFrom'`)
    expect(folded.rows.map((r) => r.detail)).toMatchObject([{ foldedFrom: 'department', moved: 1, rekeyed: 2 }])
  })

  it('reads the same after the hub reads everything again', async () => {
    await hub.blueprints.load()
    expect(hub.blueprints.refOf({ blueprint: 'department', key: '1' })).toEqual({ blueprint: 'team', key: 'platform' })
    expect(hub.blueprints.parse('team:web')).toEqual({ blueprint: 'team', key: 'web' })
    expect([...hub.blueprints.formerKeysOf('department')]).toEqual([['1', 'platform'], ['2', 'payments']])
  })
})
