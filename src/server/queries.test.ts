import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BlueprintsResponse, EntitiesResponse, QueryAnswer, QueryAudiencesResponse, QueryResult, QuerySpec, SavedQueriesResponse, SavedQuery } from '../shared/api.ts'
import type { Blueprint, Permission } from '../shared/model.ts'
import { dayOf } from '../shared/day.ts'
import { loadConfig } from './config.ts'
import { loadFixtureCatalog } from './fixtures/load.ts'
import { createHub, type Hub } from './hub.ts'
import { QUERY_ROWS_MAX } from './queries.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let pusher = ''

// A reader is read once the keeper keeps everyone: what they own is then known, as on a hub in use.
const as = (email: string, groups: string) => async (path: string, init?: RequestInit) => {
  await hub.visibility.ownershipSettled()
  return hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' })
}
const admin = as('ops@example.org', 'Admin')
const ada = as('ada@example.org', 'Admin')
const machine = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}`, ...init?.headers } }, { surface: 'machine' }))
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T

/** The files of a zip, by name, each inflated. */
function unzip(bytes: Buffer): Map<string, string> {
  const out = new Map<string, string>()
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let at = bytes.readUInt32LE(end + 16)
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    const size = bytes.readUInt32LE(at + 20)
    const nameLength = bytes.readUInt16LE(at + 28)
    const local = bytes.readUInt32LE(at + 42)
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString()
    const data = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
    out.set(name, inflateRawSync(bytes.subarray(data, data + size)).toString())
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
  }
  return out
}

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  expect((await loadFixtureCatalog(hub)).errors).toEqual([])
  await hub.sources.save('k8s@home', { title: 'k8s home', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '3m' })
  pusher = (await hub.sources.issueToken('source', 'home pusher', { source: 'k8s@home' })).token
  for (const c of ['home', 'lab']) expect((await machine(`/v1/ingest/entities/k8s_cluster/${c}`, { method: 'PUT', ...body({ title: c }) })).status).toBeLessThan(300)
  for (const [n, cpu, cluster] of [['n1', 4, 'home'], ['n2', 16, 'home'], ['n3', 32, 'lab']] as const) {
    expect((await machine(`/v1/ingest/entities/k8s_node/${cluster}%2F${n}`, { method: 'PUT', ...body({ title: n, fields: { cpu, ready: true, health: 'green' }, relations: { cluster } }) })).status).toBeLessThan(300)
  }
  await hub.deriver.backfill()
})

afterAll(async () => {
  await hub.close()
})

const spec: QuerySpec = {
  sources: [{ blueprint: 'k8s_node', clauses: [{ field: 'cpu', op: 'gt', value: '8' }] }, { blueprint: 'k8s_cluster', clauses: [] }],
  columns: ['$type', 'title', 'cpu', 'r:cluster', 'nothing_has_this'],
}

describe('a query', () => {
  it('reads every match of each blueprint into one table, a column shared by its id', async () => {
    const res = await admin('/v1/query', { method: 'POST', ...body(spec) })
    expect(res.status).toBe(200)
    const out = await json<QueryResult>(res)
    expect(out.columns.map((c) => c.title)).toEqual(['Type', 'Title', 'CPU cores', 'Cluster'])
    expect(out.counts).toEqual({ k8s_node: 2, k8s_cluster: 2 })
    expect(out.truncated).toBe(false)
    const byKey = Object.fromEntries(out.rows.map((r) => [r.key, r.values]))
    expect(byKey['home/n2']).toEqual(['Kubernetes node', 'n2', 16, ['home']])
    expect(byKey['lab/n3']).toEqual(['Kubernetes node', 'n3', 32, ['lab']])
    expect(byKey['home']).toEqual(['Kubernetes cluster', 'home', null, null])
    expect(byKey['home/n1']).toBeUndefined()
    expect(out.columns.find((c) => c.id === 'cpu')?.from).toEqual({ k8s_node: 'cpu' })
    expect(out.columns.find((c) => c.id === 'title')?.from).toEqual({ k8s_node: 'title', k8s_cluster: 'title' })
  })

  it('reads its own field from each blueprint in a column that names them, and says which', async () => {
    const res = await admin('/v1/query', {
      method: 'POST',
      ...body({ sources: spec.sources, columns: ['title', 'version', { id: 'size', title: 'Size', from: { k8s_node: 'cpu', k8s_cluster: 'nodes' } }, { id: 'gone', title: 'Gone', from: { k8s_node: 'no_such_field' } }] }),
    })
    expect(res.status).toBe(200)
    const out = await json<QueryResult>(res)
    expect(out.columns).toEqual([
      { id: 'title', title: 'Title', from: { k8s_node: 'title', k8s_cluster: 'title' } },
      { id: 'version', title: 'Kubelet version', from: { k8s_node: 'version', k8s_cluster: 'version' } },
      { id: 'size', title: 'Size', from: { k8s_node: 'cpu', k8s_cluster: 'nodes' } },
      { id: 'gone', title: 'Gone', from: {} },
    ])
    const byKey = Object.fromEntries(out.rows.map((r) => [r.key, r.values]))
    expect(byKey['lab/n3']).toEqual(['n3', null, 32, null])
    expect(byKey['home']).toEqual(['home', null, 2, null])
  })

  it('refuses a blueprint the hub does not know', async () => {
    const res = await admin('/v1/query', { method: 'POST', ...body({ sources: [{ blueprint: 'no_such', clauses: [] }], columns: [] }) })
    expect(res.status).toBe(404)
  })

  it('exports as a workbook: every row on one sheet, and a sheet for each blueprint', async () => {
    const res = await admin('/v1/query/export', { method: 'POST', ...body({ spec, title: 'Big nodes' }) })
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Big nodes.xlsx"')
    const files = unzip(Buffer.from(await res.arrayBuffer()))
    expect(files.get('xl/workbook.xml')).toContain('name="Big nodes"')
    expect(files.get('xl/workbook.xml')).toContain('name="Kubernetes node"')
    const all = files.get('xl/worksheets/sheet1.xml')!
    expect(all).toContain('<t xml:space="preserve">CPU cores</t>')
    expect(all).toContain('<v>32</v>')
    expect(all).toContain('<autoFilter ref="A1:D5"/>')
  })

  it('exports money as the amount a person reads, with a money format', async () => {
    const usd = { kind: 'currency', currency: 'USD', minor: true }
    expect((await admin('/v1/blueprints/invoice', { method: 'PUT', ...body({ title: 'Invoice', fields: { total_cents: { type: 'number', format: usd } }, relations: {} }) })).status).toBe(200)
    expect((await machine('/v1/ingest/entities/invoice/march', { method: 'PUT', ...body({ title: 'March', fields: { total_cents: 2470277 } }) })).status).toBeLessThan(300)
    const res = await admin('/v1/query/export', { method: 'POST', ...body({ spec: { sources: [{ blueprint: 'invoice', clauses: [] }], columns: ['title', 'total_cents'] }, title: 'Invoices' }) })
    const files = unzip(Buffer.from(await res.arrayBuffer()))
    expect(files.get('xl/styles.xml')).toContain('formatCode="&quot;$&quot;#,##0.00;-&quot;$&quot;#,##0.00"')
    expect(files.get('xl/worksheets/sheet1.xml')).toContain('<c r="B2" s="2"><v>24702.77</v></c>')
  })

  it('reads a field named as a column every entity has as the field, and the entity’s own under its $ name', async () => {
    expect((await admin('/v1/blueprints/ticket', { method: 'PUT', ...body({ title: 'Ticket', fields: { state: { type: 'enum', title: 'Ticket state', values: ['open', 'closed'] } }, relations: {} }) })).status).toBe(200)
    expect((await machine('/v1/ingest/entities/ticket/t1', { method: 'PUT', ...body({ title: 'T1', fields: { state: 'open' } }) })).status).toBeLessThan(300)
    const out = await json<QueryResult>(await admin('/v1/query', { method: 'POST', ...body({ sources: [{ blueprint: 'ticket', clauses: [] }, { blueprint: 'k8s_cluster', clauses: [] }], columns: ['title', 'state', '$state'] }) }))
    expect(out.columns.map((c) => c.title)).toEqual(['Title', 'Ticket state', 'State'])
    const byKey = Object.fromEntries(out.rows.map((r) => [r.key, r.values]))
    expect(byKey['t1']).toEqual(['T1', 'open', 'active'])
    expect(byKey['home']).toEqual(['home', 'active', 'active'])
  })
})

describe('a saved query', () => {
  let saved: SavedQuery
  it('is kept by whoever saved it, and run and exported by its id', async () => {
    const res = await admin('/v1/queries', { method: 'POST', ...body({ title: 'Big nodes', spec }) })
    expect(res.status).toBe(201)
    saved = await json<SavedQuery>(res)
    expect(saved).toMatchObject({ title: 'Big nodes', owner: 'ops@example.org', shared: false, mine: true })
    expect((await json<QueryResult>(await admin(`/v1/queries/${saved.id}/run`))).counts).toEqual({ k8s_node: 2, k8s_cluster: 2 })
    expect((await admin(`/v1/queries/${saved.id}/export`)).headers.get('content-disposition')).toContain('Big nodes.xlsx')
  })

  it('is no one else’s until it is shared, and then only whoever saved it changes it', async () => {
    const other = as('bob@example.org', 'User')
    const first = await other('/v1/queries')
    expect(first.status, await first.clone().text()).toBe(200)
    expect((await json<SavedQueriesResponse>(first)).queries).toEqual([])
    expect((await other(`/v1/queries/${saved.id}`)).status).toBe(404)
    await admin(`/v1/queries/${saved.id}`, { method: 'PUT', ...body({ title: 'Big nodes', shared: true, spec }) })
    const seen = (await json<SavedQueriesResponse>(await other('/v1/queries'))).queries
    expect(seen.map((q) => [q.id, q.mine])).toEqual([[saved.id, false]])
    expect((await other(`/v1/queries/${saved.id}`, { method: 'PUT', ...body({ title: 'Mine now', spec }) })).status).toBe(403)
    expect((await other(`/v1/queries/${saved.id}`, { method: 'DELETE' })).status).toBe(403)
    // An admin may change anyone's.
    expect((await ada(`/v1/queries/${saved.id}`, { method: 'PUT', ...body({ title: 'Renamed', shared: true, spec }) })).status).toBe(200)
    expect((await admin(`/v1/queries/${saved.id}`, { method: 'DELETE' })).status).toBe(204)
  })
})

describe('a saved query read for a person', () => {
  it('lists and runs only what that person may open, to a machine token that holds queries.read', async () => {
    const saved = await json<SavedQuery>(await as('bob@example.org', 'User')('/v1/queries', { method: 'POST', ...body({ title: 'Bob nodes', spec }) }))
    await hub.access.saveRole('portal-queries', { title: 'Portal', permissions: ['queries.read'] }, { admin: true, permissions: [] })
    const portal = (await hub.sources.issueToken('access', 'portal-queries', { role: 'portal-queries' })).token
    const read = (path: string, token = portal) => Promise.resolve(hub.app.request(path, { headers: { authorization: `Bearer ${token}` } }, { surface: 'machine' }))
    expect((await json<SavedQueriesResponse>(await read('/v1/queries?for=bob@example.org'))).queries.map((q) => q.id)).toEqual([saved.id])
    expect((await json<QueryAnswer>(await read(`/v1/queries/${saved.id}/run?for=bob@example.org&shaped=true`))).counts).toEqual({ k8s_node: 2, k8s_cluster: 2 })
    // Someone else, even an admin, never opens it through the token: an admin is read as anyone else.
    expect((await json<SavedQueriesResponse>(await read('/v1/queries?for=ada@example.org'))).queries).toEqual([])
    expect((await read(`/v1/queries/${saved.id}/run?for=ada@example.org`)).status).toBe(404)
    const viewer = (await hub.sources.issueToken('access', 'bot-queries', { role: 'viewer' })).token
    expect((await read('/v1/queries?for=bob@example.org', viewer)).status).toBe(403)
    expect((await as('bob@example.org', 'User')(`/v1/queries?for=ada@example.org`)).status).toBe(403)
  })
})

describe('a query shared with an audience', () => {
  const bob = as('bob@example.org', 'User')
  const carol = as('carol@example.org', 'User')
  const dan = as('dan@example.org', 'User')
  beforeAll(async () => {
    await hub.visibility.setPolicy({ audiences: [{ id: 'readers', title: 'Readers', people: ['bob@example.org', 'carol@example.org'], grants: [], audiences: [] }, { id: 'others', title: 'Others', people: ['dan@example.org'], grants: [], audiences: [] }], classes: [], edits: [], holds: [] }, null)
  })
  afterAll(async () => {
    await hub.visibility.setPolicy({ audiences: [], classes: [], edits: [], holds: [] }, null)
  })

  it('lists only the audiences the caller is in', async () => {
    expect((await json<QueryAudiencesResponse>(await bob('/v1/queries/audiences'))).audiences).toEqual([{ id: 'readers', title: 'Readers', description: null }])
    expect((await json<QueryAudiencesResponse>(await admin('/v1/queries/audiences'))).audiences).toEqual([])
  })

  it('is shared only with an audience its owner is in, and seen only by its members', async () => {
    const refused = await bob('/v1/queries', { method: 'POST', ...body({ title: 'Theirs', audience: 'others', spec }) })
    expect(refused.status).toBe(403)
    expect((await admin('/v1/queries', { method: 'POST', ...body({ title: 'Not mine to share', audience: 'readers', spec }) })).status).toBe(403)
    const res = await bob('/v1/queries', { method: 'POST', ...body({ title: 'For readers', audience: 'readers', spec }) })
    expect(res.status).toBe(201)
    const saved = await json<SavedQuery>(res)
    expect(saved).toMatchObject({ shared: false, audience: { id: 'readers', title: 'Readers' }, mine: true })
    expect((await json<SavedQueriesResponse>(await carol('/v1/queries'))).queries.map((q) => [q.title, q.mine])).toEqual([['For readers', false]])
    expect((await carol(`/v1/queries/${saved.id}/run`)).status).toBe(200)
    expect((await json<SavedQueriesResponse>(await dan('/v1/queries'))).queries).toEqual([])
    expect((await dan(`/v1/queries/${saved.id}`)).status).toBe(404)
    // Shared with everyone, it names no audience.
    const opened = await json<SavedQuery>(await bob(`/v1/queries/${saved.id}`, { method: 'PUT', ...body({ title: 'For readers', shared: true, audience: 'readers', spec }) }))
    expect(opened).toMatchObject({ shared: true, audience: null })
    expect((await json<SavedQueriesResponse>(await dan('/v1/queries'))).queries.map((q) => q.title)).toEqual(['For readers'])
  })

  it('is read from its link by the agent of whoever may open it, and by nobody else', async () => {
    const saved = await json<SavedQuery>(await bob('/v1/queries', { method: 'POST', ...body({ title: 'Big nodes for readers', audience: 'readers', spec: { ...spec, view: { sort: [{ column: 'title', desc: true }] } } }) }))
    const agentOf = async (owner: string) => {
      const key = (await hub.sources.issueToken('personal', 'agent', { owner })).token
      return async (name: string, args: Record<string, unknown>) => {
        const res = await hub.app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }, { surface: 'machine' })
        const rpc = (await res.json()) as { result: { content: { text: string }[] } }
        return JSON.parse(rpc.result.content[0]!.text) as Record<string, unknown>
      }
    }
    const link = `http://localhost:8080/query/${saved.id}`
    // A member of the audience reads it as the page shows it: its rows, in its own order.
    const carols = await agentOf('carol@example.org')
    const read = await carols('open_link', { url: link })
    expect(read).toMatchObject({ page: 'query', url: link, query: { id: saved.id, title: 'Big nodes for readers' }, counts: { k8s_node: 2, k8s_cluster: 2 } })
    expect((read.rows as { values: unknown[] }[]).map((r) => r.values[1])).toEqual(['n3', 'n2', 'lab', 'home'])
    // Its path alone is the same link.
    expect((await carols('open_link', { url: `/query/${saved.id}` })).query).toEqual(read.query)
    // Someone it is not shared with is told there is no such query, as the page tells them.
    expect((await (await agentOf('dan@example.org'))('open_link', { url: link })).error).toBe(`Unknown query "${saved.id}"`)
    // A thing's link answers as get_entity, and a page another tool reads names that tool.
    expect(await carols('open_link', { url: 'http://localhost:8080/entities/k8s_cluster/lab' })).toEqual(await carols('get_entity', { id: 'k8s_cluster:lab' }))
    expect(await carols('open_link', { url: 'http://localhost:8080/inventory/k8s_node' })).toEqual({ page: 'inventory', url: 'http://localhost:8080/inventory/k8s_node', read: { tool: 'search_entities', args: { blueprint: 'k8s_node' } } })
    // A link to anywhere else is not this hub's to read.
    expect(await carols('open_link', { url: 'http://localhost:8080/nowhere/7' })).toMatchObject({ page: 'unknown', error: expect.stringContaining('names no page') })
    expect((await carols('open_link', { url: `https://elsewhere.example.org/query/${saved.id}` })).error).toContain('Not a link to this hub')
  })
})

describe('a query with a home', () => {
  const bob = as('bob@example.org', 'User')
  const eve = as('eve@example.org', 'User')
  const carol = as('carol@example.org', 'User')
  const put = (bp: string, key: string, v: unknown) => machine(`/v1/ingest/entities/${bp}/${key}`, { method: 'PUT', ...body(v) })
  // What an earlier test shared with everyone has no home; only the homed queries are this one's.
  const listed = async (who: typeof bob, home?: string) => (await json<SavedQueriesResponse>(await who(`/v1/queries${home ? `?home=${home}` : ''}`))).queries.filter((q) => q.home || q.title === 'Filed by Carol')
  beforeAll(async () => {
    for (const [id, bp] of [
      ['crew', { title: 'Crew', fields: {}, relations: {} }],
      ['crew_member', { title: 'Crew member', fields: { email: { type: 'email' } }, relations: { crews: { target: 'crew', many: true } } }],
      ['squad', { title: 'Squad', fields: {}, relations: { member_crew: { target: 'crew' } } }],
    ] as const)
      expect((await admin(`/v1/blueprints/${id}`, { method: 'PUT', ...body(bp) })).status).toBe(200)
    // Bob and Eve are on the web crew, which is a member of Core. Carol is on no crew. Edge has no members.
    expect((await put('crew', 'web', { title: 'Web' })).status).toBeLessThan(300)
    for (const who of ['bob', 'eve']) expect((await put('crew_member', who, { title: who, fields: { email: `${who}@example.org` }, relations: { crews: ['web'] } })).status).toBeLessThan(300)
    expect((await put('crew_member', 'carol', { title: 'carol', fields: { email: 'carol@example.org' } })).status).toBeLessThan(300)
    expect((await put('squad', 'core', { title: 'Core', relations: { member_crew: 'web' } })).status).toBeLessThan(300)
    expect((await put('squad', 'edge', { title: 'Edge' })).status).toBeLessThan(300)
    expect((await admin('/v1/access/person', { method: 'PUT', ...body({ blueprint: 'crew_member', field: 'email', owns: [{ as: 'member', path: 'crews.<-squad:member_crew' }] }) })).status).toBe(200)
  })
  afterAll(async () => {
    await admin('/v1/access/person', { method: 'PUT', ...body(null) })
  })

  let core: SavedQuery
  it('belongs to an entity the person saving sees, and opens to its people only as one of them says so', async () => {
    expect((await bob('/v1/queries', { method: 'POST', ...body({ title: 'Nowhere', home: 'squad:nope', spec }) })).status).toBe(400)
    expect((await carol('/v1/queries', { method: 'POST', ...body({ title: 'Not hers to share', home: 'squad:core', homeShared: true, spec }) })).status).toBe(403)
    const filed = await carol('/v1/queries', { method: 'POST', ...body({ title: 'Filed by Carol', home: 'squad:core', spec }) })
    expect(filed.status).toBe(201)
    expect(await json<SavedQuery>(filed)).toMatchObject({ home: { id: 'squad:core', title: 'Core', yours: false }, homeShared: false })
    const res = await bob('/v1/queries', { method: 'POST', ...body({ title: 'Core health', home: 'squad:core', homeShared: true, spec }) })
    expect(res.status).toBe(201)
    core = await json<SavedQuery>(res)
    expect(core).toMatchObject({ owner: 'bob@example.org', shared: false, audience: null, home: { id: 'squad:core', entity: { blueprint: 'squad', key: 'core' }, title: 'Core', yours: true }, homeShared: true })
  })

  it('is seen by the people who own its home, and by nobody else', async () => {
    expect((await listed(eve)).map((q) => [q.title, q.home?.title, q.mine])).toEqual([['Core health', 'Core', false]])
    expect((await eve(`/v1/queries/${core.id}/run`)).status).toBe(200)
    expect((await listed(carol)).map((q) => q.title)).toEqual(['Filed by Carol'])
    expect((await carol(`/v1/queries/${core.id}`)).status).toBe(404)
  })

  it('lists one home’s collection when asked for it', async () => {
    expect((await admin('/v1/queries', { method: 'POST', ...body({ title: 'Edge, by an admin', home: 'squad:edge', homeShared: true, spec }) })).status).toBe(201)
    expect((await listed(admin, 'squad:core')).map((q) => q.title)).toEqual([])
    expect((await listed(bob, 'squad:core')).map((q) => q.title)).toEqual(['Core health'])
    expect((await listed(admin, 'squad:edge')).map((q) => q.title)).toEqual(['Edge, by an admin'])
  })

  it('keeps its home when a save leaves it out, and opens to everyone instead of its people when shared with everyone', async () => {
    const kept = await json<SavedQuery>(await bob(`/v1/queries/${core.id}`, { method: 'PUT', ...body({ title: 'Core health', homeShared: true, spec }) }))
    expect(kept).toMatchObject({ home: { id: 'squad:core' }, homeShared: true })
    const opened = await json<SavedQuery>(await bob(`/v1/queries/${core.id}`, { method: 'PUT', ...body({ title: 'Core health', shared: true, homeShared: true, spec }) }))
    expect(opened).toMatchObject({ shared: true, home: { id: 'squad:core' }, homeShared: false })
    const off = await json<SavedQuery>(await bob(`/v1/queries/${core.id}`, { method: 'PUT', ...body({ title: 'Core health', home: null, homeShared: true, spec }) }))
    expect(off).toMatchObject({ home: null, homeShared: false })
  })
})

describe('a query read through relations', () => {
  const pat = as('pat@example.org', 'User')
  const sam = as('sam@example.org', 'User')
  const save = async (id: string, spec: Record<string, unknown>) => expect((await admin(`/v1/blueprints/${id}`, { method: 'PUT', ...body({ id, ...spec }) })).status).toBe(200)
  const create = async (blueprint: string, key: string, fields: Record<string, unknown> = {}, relations: Record<string, unknown> = {}) =>
    expect((await admin('/v1/entities', { method: 'POST', ...body({ blueprint, key, title: key, fields, relations }) })).status).toBe(201)
  const platform = { grants: [{ path: 'team', values: ['platform'] }] }
  beforeAll(async () => {
    await save('q_team', { title: 'Team', fields: {}, relations: {} })
    await save('q_person', { title: 'Person', fields: {}, relations: { team: { target: 'q_team', many: true } } })
    await save('q_site', { title: 'Site', fields: { region: { type: 'string', title: 'Region' }, budget: { type: 'number', title: 'Budget', access: platform } }, relations: {} })
    await save('q_vault', { title: 'Vault', fields: {}, relations: {}, access: platform })
    await save('q_rack', { title: 'Rack', fields: {}, relations: { site: { target: 'q_site', many: false, title: 'Stands in' }, vault: { target: 'q_vault', many: false, title: 'Keys in' } } })
    await save('q_server', { title: 'Server', fields: {}, relations: { rack: { target: 'q_rack', many: false, title: 'Racked in' } } })
    expect((await admin('/v1/access/person', { method: 'PUT', ...body({ blueprint: 'q_person' }) })).status).toBe(200)
    await create('q_team', 'platform')
    await create('q_team', 'sales')
    await create('q_person', 'pat@example.org', {}, { team: ['platform'] })
    await create('q_person', 'sam@example.org', {}, { team: ['sales'] })
    await create('q_site', 'dallas', { region: 'south', budget: 100 })
    await create('q_vault', 'cage-1')
    await create('q_rack', 'r1', {}, { site: 'dallas', vault: 'cage-1' })
    await create('q_server', 'srv1', {}, { rack: 'r1' })
    await create('q_server', 'srv2')
    await hub.deriver.backfill()
    await Promise.all([pat('/v1/whoami'), sam('/v1/whoami')])
  })

  const walk: QuerySpec = { sources: [{ blueprint: 'q_server', clauses: [] }], columns: ['title', 'r:rack.site@region', 'r:rack.site', 'r:rack.site@budget', 'r:rack.vault', 'r:rack.site@$status'] }

  it('reads a field two hops away, titled by each hop, as a list', async () => {
    const out = await json<QueryResult>(await admin('/v1/query', { method: 'POST', ...body(walk) }))
    expect(out.columns.map((c) => c.title)).toEqual(['Title', 'Racked in › Stands in › Region', 'Racked in › Stands in', 'Racked in › Stands in › Budget', 'Racked in › Keys in', 'Racked in › Stands in › Status'])
    const byKey = Object.fromEntries(out.rows.map((r) => [r.key, r.values]))
    expect(byKey['srv1']).toEqual(['srv1', ['south'], ['dallas'], [100], ['cage-1'], ['green']])
    expect(byKey['srv2']).toEqual(['srv2', null, null, null, null, null])
    expect(out.ms).toBeGreaterThanOrEqual(0)
  })

  it('reads only what the reader may see at the end of a path', async () => {
    const theirs = await json<QueryResult>(await pat('/v1/query', { method: 'POST', ...body(walk) }))
    expect(theirs.columns.map((c) => c.id)).toEqual(walk.columns)
    // A field the reader may not see is no column, and a hop to a blueprint they see none of fills nothing.
    const out = await json<QueryResult>(await sam('/v1/query', { method: 'POST', ...body(walk) }))
    expect(out.columns.map((c) => c.id)).toEqual(['title', 'r:rack.site@region', 'r:rack.site', 'r:rack.site@$status'])
    expect(out.rows.find((r) => r.key === 'srv1')?.values).toEqual(['srv1', ['south'], ['dallas'], ['green']])
    const named = await json<QueryResult>(await sam('/v1/query', { method: 'POST', ...body({ ...walk, columns: ['title', { id: 'money', title: 'Money', from: { q_server: 'r:rack.site@budget' } }, { id: 'keys', title: 'Keys', from: { q_server: 'r:rack.vault' } }] }) }))
    expect(named.columns.map((c) => [c.id, c.from])).toEqual([['title', { q_server: 'title' }], ['money', {}], ['keys', {}]])
    expect(named.rows.find((r) => r.key === 'srv1')?.values).toEqual(['srv1', null, null])
  })

  it('leaves out a blueprint the reader may not see, whether it is hidden or not there at all, and reads the rest', async () => {
    const both: QuerySpec = { sources: [{ blueprint: 'q_server', clauses: [] }, { blueprint: 'q_vault', clauses: [] }], columns: ['$type', 'title'] }
    const shared = await json<SavedQuery>(await pat('/v1/queries', { method: 'POST', ...body({ title: 'Servers and vaults', shared: true, spec: both }) }))
    expect((await json<QueryResult>(await pat(`/v1/queries/${shared.id}/run`))).counts).toEqual({ q_server: 2, q_vault: 1 })
    const res = await sam(`/v1/queries/${shared.id}/run`)
    expect(res.status).toBe(200)
    const theirs = await json<QueryResult>(res)
    expect(theirs.counts).toEqual({ q_server: 2 })
    expect(JSON.stringify(theirs)).not.toContain('q_vault')
    // Hidden or missing reads the same to them, so the answer says nothing of what exists.
    for (const blueprint of ['q_vault', 'no_such']) {
      const r = await sam('/v1/query', { method: 'POST', ...body({ sources: [{ blueprint, clauses: [] }], columns: [] }) })
      expect(r.status).toBe(200)
      expect((await json<QueryResult>(r)).rows).toEqual([])
    }
  })

  describe('read for a person a portal names (ORY-5021)', () => {
    const token = async (permissions: Permission[]) => {
      const role = `portal_${permissions.join('_').replaceAll('.', '_') || 'none'}`
      await hub.access.saveRole(role, { title: role, permissions }, { admin: true, permissions: [] })
      return (await hub.sources.issueToken('access', role, { role })).token
    }
    const read = (bearer: string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` } }, { surface: 'machine' }))

    it('lists a blueprint, reads an entity, and lists the blueprints as that person, only to a token that holds catalog.read', async () => {
      const portal = read(await token(['catalog.read']))
      const sites = await json<EntitiesResponse>(await portal('/v1/entities?blueprint=q_site&distribution=true&for=sam@example.org'))
      expect(sites.entities.map((e) => [e.key, e.fields])).toEqual([['dallas', { region: 'south' }]])
      expect(Object.keys(sites.distribution ?? {})).not.toContain('f:budget')
      expect((await json<EntitiesResponse>(await portal('/v1/entities?blueprint=q_site&distribution=true&for=pat@example.org'))).entities[0]!.fields).toMatchObject({ budget: 100 })
      // What the person may not see is not there for them, by the list, by its key, or among the blueprints.
      expect((await portal('/v1/entities?blueprint=q_vault&for=sam@example.org')).status).toBe(404)
      expect((await portal('/v1/entities/q_vault/cage-1?for=sam@example.org')).status).toBe(404)
      expect((await portal('/v1/entities/q_vault/cage-1?for=pat@example.org')).status).toBe(200)
      expect((await json<{ entities: { key: string }[] }>(await portal('/v1/entities?blueprint=q_server&q=srv1&fields=title&for=sam@example.org'))).entities.map((e) => e.key)).toEqual(['srv1'])
      const theirs = await json<BlueprintsResponse>(await portal('/v1/blueprints?for=sam@example.org'))
      expect(theirs.blueprints.map((b) => b.id)).not.toContain('q_vault')
      expect(Object.keys((await json<Blueprint>(await portal('/v1/blueprints/q_site?for=sam@example.org'))).fields)).toEqual(['region'])
      // A token without the scope, or a person, never names someone else.
      const other = read(await token(['queries.read']))
      for (const path of ['/v1/entities?blueprint=q_site', '/v1/entities/q_site/dallas', '/v1/blueprints', '/v1/blueprints/q_site']) {
        expect((await other(`${path}${path.includes('?') ? '&' : '?'}for=pat@example.org`)).status).toBe(403)
        expect((await sam(`${path}${path.includes('?') ? '&' : '?'}for=pat@example.org`)).status).toBe(403)
      }
    })

    it('runs a query sent whole as that person, only to a token that holds queries.read', async () => {
      const portal = read(await token(['queries.read']))
      const both = { sources: [{ blueprint: 'q_server', clauses: [] }, { blueprint: 'q_vault', clauses: [] }], columns: ['title', 'r:rack.site@budget'] }
      const theirs = await json<QueryAnswer>(await portal('/v1/query?for=sam@example.org&shaped=true', { method: 'POST', ...body(both) }))
      expect(theirs.counts).toEqual({ q_server: 2 })
      expect(theirs.columns.map((c) => c.id)).toEqual(['title'])
      expect((await json<QueryResult>(await portal('/v1/query?for=pat@example.org', { method: 'POST', ...body(both) }))).counts).toEqual({ q_server: 2, q_vault: 1 })
      expect((await portal('/v1/query/export?for=sam@example.org', { method: 'POST', ...body({ spec: both }) })).status).toBe(200)
      const other = read(await token(['catalog.read']))
      expect((await other('/v1/query?for=pat@example.org', { method: 'POST', ...body(both) })).status).toBe(403)
      expect((await other('/v1/query/export?for=pat@example.org', { method: 'POST', ...body({ spec: both }) })).status).toBe(403)
      expect((await sam('/v1/query?for=pat@example.org', { method: 'POST', ...body(both) })).status).toBe(403)
    })
  })

  it('a hop in reads who points at the row', async () => {
    const out = await json<QueryResult>(await admin('/v1/query', { method: 'POST', ...body({ sources: [{ blueprint: 'q_site', clauses: [] }], columns: ['title', 'r:<-q_rack:site', 'r:<-q_rack:site.<-q_server:rack@title'] }) }))
    expect(out.columns.map((c) => c.title)).toEqual(['Title', 'Rack', 'Rack › Server › Title'])
    expect(out.rows[0]!.values).toEqual(['dallas', ['r1'], ['srv1']])
  })
})

describe('an answer the database adds up', () => {
  const rae = as('rae@example.org', 'User')
  const save = async (id: string, spec: Record<string, unknown>) => expect((await admin(`/v1/blueprints/${id}`, { method: 'PUT', ...body({ id, ...spec }) })).status).toBe(200)
  // The same picks each run: a small generator with a fixed seed.
  let seed = 7
  const pick = <T,>(from: readonly T[]): T => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return from[Math.floor((seed / 2147483648) * from.length)]!
  }
  const some = <T,>(from: readonly T[], most: number): T[] => from.filter(() => pick([true, false])).slice(0, most)

  const derived = async () => {
    await hub.rules.settled()
    while (await hub.deriver.depth()) await hub.deriver.drain({ budgetMs: Infinity })
  }

  beforeAll(async () => {
    await save('a_region', { title: 'Region', fields: {}, relations: {} })
    await save('a_person', { title: 'Person', fields: {}, relations: { region: { target: 'a_region', many: false } } })
    expect((await admin('/v1/access/person', { method: 'PUT', ...body({ blueprint: 'a_person' }) })).status).toBe(200)
    await save('a_region', { title: 'Region', fields: { zone: { type: 'string' }, budget: { type: 'number', access: { grants: [{ path: 'region', values: ['r1'] }] } } }, relations: {} })
    await save('a_shop', { title: 'Shop', fields: { size: { type: 'number' } }, relations: { region: { target: 'a_region', many: false } } })
    await save('a_vault', { title: 'Vault', fields: {}, relations: {}, access: { grants: [{ path: 'region', values: ['r1'] }] } })
    const fields = { amount: { type: 'number' }, kind: { type: 'enum', values: ['new', 'used', 'Used 10', 'Used 9'] }, open: { type: 'boolean' }, tags: { type: 'array' }, at: { type: 'datetime' }, extra: { type: 'object' }, note: { type: 'string' }, twice: { type: 'number', calculation: 'amount * 2' }, cost: { type: 'number', access: { grants: [{ path: 'region', values: ['r1'] }] } } }
    const relations = { shop: { target: 'a_shop', many: false }, shops: { target: 'a_shop', many: true }, vault: { target: 'a_vault', many: false } }
    await save('a_sale', { title: 'Sale', fields, relations })
    await save('a_order', { title: 'Order', fields: { amount: { type: 'number' }, note: { type: 'string' }, tags: { type: 'array' } }, relations: { shop: { target: 'a_shop', many: false } } })
    const put = async (blueprint: string, entities: Record<string, unknown>[]) => {
      const run = await json<{ id: string }>(await machine('/v1/ingest/runs', { method: 'POST', ...body({ mode: 'snapshot', scope: blueprint }) }))
      const res = await machine(`/v1/ingest/runs/${run.id}/entities`, { method: 'PUT', ...body({ entities: entities.map((e) => ({ blueprint, ...e })) }) })
      expect(res.status).toBeLessThan(300)
      expect((await json<{ rejected?: unknown[] }>(res)).rejected ?? []).toEqual([])
      expect((await machine(`/v1/ingest/runs/${run.id}/commit`, { method: 'POST', ...body({}) })).status).toBeLessThan(300)
    }
    await put('a_region', [1, 2, 3].map((n) => ({ key: `r${n}`, title: `Region ${n}`, fields: { zone: n === 3 ? 'west' : 'east', budget: n * 100 } })))
    await put('a_person', [{ key: 'rae@example.org', title: 'Rae', relations: { region: 'r2' } }])
    // Two shops share a title, and one names no region.
    await put('a_shop', [1, 2, 3, 4, 5, 10].map((n) => ({ key: `s${n}`, title: n === 5 ? 'Shop 4' : `Shop ${n}`, fields: { size: n }, relations: n === 2 ? {} : { region: `r${(n % 3) + 1}` } })))
    await put('a_vault', [1, 2].map((n) => ({ key: `v${n}`, title: `Vault ${n}` })))
    const shops = ['s1', 's2', 's3', 's4', 's5', 's10']
    const values = () => ({
      amount: pick([null, 0, 3, 3, 12.5, 40, -7]),
      note: pick([null, '', 'item 9', 'item 10', 'Item 9', 'été', '12']),
      tags: pick([null, [], ['core'], ['edge', 'core'], ['core', 'edge'], ['core', 'core'], [9, 'x'], ['', 'late']]),
    })
    await put('a_sale', Array.from({ length: 90 }, (_, n) => ({
      key: `sale-${n}`,
      title: `Sale ${n % 80}`,
      fields: { ...values(), kind: pick([null, 'new', 'used', 'Used 10', 'Used 9']), open: pick([null, true, false]), at: pick([null, '2026-01-02T00:00:00Z', '2026-03-01T10:00:00Z', '2026-03-01T10:00:00+02:00']), extra: pick([null, { a: 1, b: 2 }, { b: 2, a: 1 }, {}]), cost: pick([null, 1, 2]) },
      relations: { shop: pick([null, ...shops]), shops: some(shops, 3), vault: pick([null, 'v1', 'v2']) },
    })))
    await put('a_order', Array.from({ length: 25 }, (_, n) => ({ key: `order-${n}`, title: `Order ${n}`, fields: values(), relations: { shop: pick([null, ...shops]) } })))
    await derived()
    await rae('/v1/whoami')
  })

  const columns = ['title', '$type', '$key', '$state', '$created', '$status', 'amount', 'kind', 'open', 'tags', 'at', 'extra', 'note', 'twice', 'cost', 'r:shop', 'r:shops', 'r:vault', 'r:shop@$key', 'r:shop@size', 'r:shops@size', 'r:shop.region', 'r:shop.region@zone', 'r:shop.region@budget', { id: 'mix', title: 'Mix', from: { a_sale: 'kind', a_order: 'r:shop' } }, { id: 'none', title: 'None', from: {} }]
  const names = columns.map((c) => (typeof c === 'string' ? c : c.id))

  /** What the rows themselves say, and what the database adds up to, for one question as one reader. */
  const both = async (spec: QuerySpec, person: string, limit = 7) => {
    const identity = hub.people().find((p) => p.name === person)!
    const view = await hub.visibility.view(identity)
    const rows = vi.spyOn(hub.queries, 'run')
    try {
      const sources = hub.queries.sources(spec, view)
      const added = await hub.queries.answer({ sources, columns: spec.columns, view, identity, shown: spec.view, limit })
      const whole = !rows.mock.calls.length
      return { added, whole, read: hub.queries.shown(await hub.queries.run(sources, spec.columns, view, identity), spec.view, limit) }
    } finally {
      rows.mockRestore()
    }
  }
  const same = ({ added, read }: Awaited<ReturnType<typeof both>>, about: unknown) => {
    const { ms: _a, ...mine } = added as QueryAnswer & { ms?: number }
    const { ms: _b, ...theirs } = read as QueryAnswer & { ms?: number }
    expect(mine, JSON.stringify(about)).toEqual(theirs)
  }

  it('says what the rows say, whatever it groups, adds up, keeps, and orders by', async () => {
    const tests: [string, string, string][] = [['amount', 'gt', '2'], ['note', 'contains', 'item'], ['tags', 'contains', 'core'], ['tags', 'eq', 'edge'], ['open', 'eq', 'true'], ['kind', 'neq', 'new'], ['kind', 'in', 'used, new'], ['at', 'gte', '2026-02-01'], ['r:shop', 'contains', '4'], ['r:shop@size', 'lt', '5'], ['r:shops', 'eq', 'Shop 3'], ['r:shop.region@zone', 'eq', 'east'], ['amount', 'exists', ''], ['r:shop', 'exists', ''], ['twice', 'lte', '24'], ['mix', 'neq', 'Shop 1'], ['$type', 'eq', 'Sale'], ['title', 'contains', '1']]
    const totals = ['count', 'distinct', 'filled', 'sum', 'avg', 'min', 'max'] as const
    for (let n = 0; n < 250; n++) {
      const depth = pick([0, 1, 1, 1, 2, 3])
      const group = [...new Set(Array.from({ length: depth }, () => pick(names)))]
      const view = {
        ...(group.length ? { group } : {}),
        totals: Object.fromEntries(Array.from({ length: pick([1, 2, 4]) }, () => [pick(names), pick(totals)])),
        sort: Array.from({ length: pick([0, 1, 2]) }, () => ({ column: pick(names), ...(pick([true, false]) ? { desc: true } : {}) })),
        where: Array.from({ length: pick([0, 0, 1, 2]) }, () => pick(tests)).map(([field, op, value]) => ({ field, op, value, ...(pick([true, false, false]) ? { not: true } : {}) })),
      }
      const spec = { sources: pick([[{ blueprint: 'a_sale', clauses: [] }], [{ blueprint: 'a_sale', clauses: [{ field: 'amount', op: 'gt', value: '0' }] }], [{ blueprint: 'a_sale', clauses: [] }, { blueprint: 'a_order', clauses: [] }]]), columns, view } as QuerySpec
      const out = await both(spec, pick(['ops@example.org', 'rae@example.org']), pick([0, 3, 500]))
      expect(out.whole, JSON.stringify(view)).toBe(true)
      same(out, view)
    }
  }, 120_000)

  it('reads the rows where the database cannot add them up: what points at a row', async () => {
    const out = await both({ sources: [{ blueprint: 'a_shop', clauses: [] }], columns: ['title', 'r:<-a_sale:shop'], view: { group: ['r:<-a_sale:shop'] } }, 'ops@example.org')
    expect(out.whole).toBe(false)
    same(out, 'a hop in')
  })

  it('reads rows that wait to be derived, and adds them up once they are', async () => {
    await save('a_late', { title: 'Late', fields: { n: { type: 'number' }, odd: { type: 'boolean', calculation: 'n % 2 == 1' } }, relations: {} })
    await hub.db.pool.query(`INSERT INTO entities (blueprint, key, title, owner, scope, pushed, created_at, updated_at, last_seen_at) SELECT 'a_late', 'l' || i, 'Late ' || i, 'k8s@home', 'late', jsonb_build_object('n', jsonb_build_object('value', i, 'source', 'k8s@home', 'at', '2026-01-01T00:00:00Z')), now(), now(), now() FROM generate_series(1, 70) i`)
    const spec = { sources: [{ blueprint: 'a_late', clauses: [] }], columns: ['odd'], view: { group: ['odd'] } }
    const counts = (a: QueryAnswer) => a.groups?.map((g) => [g.value, g.count])
    const before = await both(spec, 'ops@example.org')
    expect([before.whole, counts(before.added)]).toEqual([false, [['No', 35], ['Yes', 35]]])
    await derived()
    const after = await both(spec, 'ops@example.org')
    expect([after.whole, counts(after.added)]).toEqual([true, [['No', 35], ['Yes', 35]]])
  })

  it('counts every match and shows every group past the most rows an answer reads', async () => {
    await save('a_tick', { title: 'Tick', fields: { n: { type: 'number' } }, relations: { shop: { target: 'a_shop', many: false } } })
    const many = QUERY_ROWS_MAX + 1_000
    // Postgres last measured the tables before this kind arrived, and holds that it knows every kind (each has two rows or more
    // as it looks), so it expects one row of a new one. Keys this long make the index on the whole key a level taller than the
    // one on the kind alone, so a join that may choose reads the whole kind again for each row, and never ends.
    const long = `tick/${'k'.repeat(100)}/`
    await hub.db.tx(async (c) => {
      await c.query(`SET LOCAL session_replication_role = replica`)
      for (const table of ['entities', 'derived']) {
        await c.query(`INSERT INTO ${table} SELECT (jsonb_populate_record(t, jsonb_build_object('key', t.key || '~twin'))).* FROM ${table} t`)
        await c.query(`ANALYZE ${table}`)
        await c.query(`DELETE FROM ${table} WHERE key LIKE '%~twin'`)
      }
    })
    await hub.db.pool.query(`INSERT INTO entities (blueprint, key, title, owner, scope, pushed, created_at, updated_at, last_seen_at) SELECT 'a_tick', $2 || i, 'Tick ' || i, 'k8s@home', 'ticks', jsonb_build_object('n', jsonb_build_object('value', i, 'source', 'k8s@home', 'at', '2026-01-01T00:00:00Z')), now(), now(), now() FROM generate_series(1, $1::int) i`, [many, long])
    await hub.deriver.backfill()
    await derived()
    const res = await admin('/v1/query?shaped=true&limit=2', { method: 'POST', ...body({ sources: [{ blueprint: 'a_tick', clauses: [] }], columns: ['title', 'n'], view: { group: ['n'], totals: { n: 'max' }, sort: [{ column: 'n', desc: true }] } }) })
    const out = await json<QueryAnswer>(res)
    expect({ kept: out.kept, truncated: out.truncated, groups: out.groups!.length, counted: out.groups!.reduce((s, g) => s + g.count, 0), first: out.groups![0]!.value, max: out.totals }).toEqual({ kept: many, truncated: false, groups: many, counted: many, first: String(many), max: { n: many } })
    expect(out.rows.map((r) => r.key)).toEqual([`${long}${many}`, `${long}${many - 1}`])
  }, 120_000)
})

describe('a query’s view', () => {
  const shown: QuerySpec = { ...spec, view: { where: [{ field: '$type', op: 'eq', value: 'Kubernetes cluster' }], sort: [{ column: 'title', desc: true }] } }

  it('is kept by the export: the rows it keeps, in its order', async () => {
    const res = await admin('/v1/query/export', { method: 'POST', ...body({ spec: shown, title: 'Clusters' }) })
    expect(res.status).toBe(200)
    const sheet = unzip(Buffer.from(await res.arrayBuffer())).get('xl/worksheets/sheet1.xml')!
    expect(sheet).not.toContain('>n2<')
    expect(sheet.indexOf('>lab<')).toBeGreaterThan(0)
    expect(sheet.indexOf('>lab<')).toBeLessThan(sheet.indexOf('>home<'))
  })

  it('shapes the answer for a caller that asks for it shaped: the rows it keeps, in its order, up to the limit', async () => {
    const whole = await json<QueryResult>(await admin('/v1/query', { method: 'POST', ...body(shown) }))
    expect(whole.rows).toHaveLength(4)
    const out = await json<QueryAnswer>(await admin('/v1/query?shaped=true', { method: 'POST', ...body(shown) }))
    expect(out.rows.map((r) => r.key)).toEqual(['lab', 'home'])
    expect(out).toMatchObject({ kept: 2, shown: 2, counts: whole.counts, truncated: false })
    const one = await json<QueryAnswer>(await admin('/v1/query?shaped=true&limit=1', { method: 'POST', ...body(shown) }))
    expect(one).toMatchObject({ kept: 2, shown: 1 })
    expect(one.rows.map((r) => r.key)).toEqual(['lab'])
  })

  it('shapes a saved query the same way, with its groups and totals', async () => {
    const big = { ...spec, view: { where: [{ field: 'cpu', op: 'gt' as const, value: '8' }], group: ['$type'], totals: { cpu: 'sum' as const } } }
    const saved = await json<SavedQuery>(await admin('/v1/queries', { method: 'POST', ...body({ title: 'Shaped', spec: big }) }))
    const out = await json<QueryAnswer>(await admin(`/v1/queries/${saved.id}/run?shaped=true`))
    expect(out.rows.map((r) => r.key).sort()).toEqual(['home/n2', 'lab/n3'])
    expect(out.groups).toEqual([{ column: '$type', value: 'Kubernetes node', count: 2, totals: { cpu: 48 }, rows: [0, 1] }])
    expect(out.totals).toEqual({ cpu: 48 })
    expect((await admin(`/v1/queries/${saved.id}`, { method: 'DELETE' })).status).toBe(204)
  })

  it('is refused when it names a total no column adds up to, or groups too deep', async () => {
    expect((await admin('/v1/query', { method: 'POST', ...body({ ...spec, view: { totals: { cpu: 'median' } } }) })).status).toBe(400)
    expect((await admin('/v1/query', { method: 'POST', ...body({ ...spec, view: { group: ['a', 'b', 'c', 'd'] } }) })).status).toBe(400)
  })

  it('is kept with a saved query, and its export keeps the same rows', async () => {
    const big = { ...spec, view: { where: [{ field: 'cpu', op: 'gt' as const, value: '20' }], group: ['$type'], totals: { cpu: 'sum' as const }, widths: { title: 240 } } }
    const saved = await json<SavedQuery>(await admin('/v1/queries', { method: 'POST', ...body({ title: 'Big', spec: big }) }))
    expect(saved.spec.view).toEqual(big.view)
    const sheet = unzip(Buffer.from(await (await admin(`/v1/queries/${saved.id}/export`)).arrayBuffer())).get('xl/worksheets/sheet1.xml')!
    expect(sheet).toContain('>n3<')
    expect(sheet).not.toContain('>n2<')
    expect((await admin(`/v1/queries/${saved.id}`, { method: 'DELETE' })).status).toBe(204)
  })
})

describe('a query that names who asks', () => {
  const ZONE = 'Pacific/Kiritimati'
  const DAY = 86_400_000
  // On the reader's own clock, far from UTC: pods started the day before yesterday, yesterday, and today.
  const today = dayOf(new Date(), ZONE).startedAt.getTime()
  const yesterday = dayOf(new Date(today - 1), ZONE).startedAt.getTime()
  const days = { before: yesterday - DAY / 2, yesterday: yesterday + 60_000, late: today - 60_000, today: today + 60_000 }
  const day = [{ field: 'started_at', op: 'gte' as const, value: '@yesterday' }, { field: 'started_at', op: 'lt' as const, value: '@today' }]

  beforeAll(async () => {
    await hub.preferences.set('ops@example.org', 'timeZone', ZONE)
    for (const [key, at] of Object.entries(days)) expect((await machine(`/v1/ingest/entities/k8s_pod/asked%2F${key}`, { method: 'PUT', ...body({ title: `asked-${key}`, fields: { started_at: new Date(at).toISOString() } }) })).status).toBeLessThan(300)
    await hub.deriver.backfill()
  })

  const keys = (rows: { key: string }[]) => rows.map((r) => r.key).filter((k) => k.startsWith('asked/')).sort()

  it('fills the day names into a saved query’s conditions on the reader’s own clock, as an agent’s filter is', async () => {
    const saved = await json<SavedQuery>(await admin('/v1/queries', { method: 'POST', ...body({ title: 'Yesterday', spec: { sources: [{ blueprint: 'k8s_pod', clauses: day }], columns: ['title', 'started_at'] } }) }))
    const out = await json<QueryResult>(await admin(`/v1/queries/${saved.id}/run`))
    expect(keys(out.rows)).toEqual(['asked/late', 'asked/yesterday'])
    expect(out.asked).toMatchObject({ address: 'ops@example.org', times: { '@today': new Date(today).toISOString(), '@yesterday': new Date(yesterday).toISOString() } })
    const listed = await json<{ entities: { key: string }[] }>(await admin(`/v1/entities?blueprint=k8s_pod&filter=${encodeURIComponent(JSON.stringify({ and: day }))}`))
    expect(keys(listed.entities)).toEqual(['asked/late', 'asked/yesterday'])
    expect((await admin(`/v1/queries/${saved.id}`, { method: 'DELETE' })).status).toBe(204)
  })

  it('fills them into a query sent to the API, and into its view', async () => {
    const sent = await json<QueryResult>(await admin('/v1/query', { method: 'POST', ...body({ sources: [{ blueprint: 'k8s_pod', clauses: day }], columns: ['title', 'started_at'] }) }))
    expect(keys(sent.rows)).toEqual(['asked/late', 'asked/yesterday'])
    const viewed = await json<QueryAnswer>(await admin('/v1/query?shaped=true', { method: 'POST', ...body({ sources: [{ blueprint: 'k8s_pod', clauses: [] }], columns: ['title', 'started_at'], view: { where: day } }) }))
    expect(keys(viewed.rows)).toEqual(['asked/late', 'asked/yesterday'])
  })
})
