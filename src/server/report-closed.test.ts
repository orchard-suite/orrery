// A report closed to its home (ORY-2009): seen by its owner, its readers (its
// editions alone), and admins, and by nobody for seeing or owning its home.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { EntitiesResponse, QueryResult, ReportPage, ReportsResponse, SavedQuery, TokenIssued } from '../shared/api.ts'
import type { PostureResponse } from '../shared/posture.ts'
import { EDITION_BLUEPRINT, REPORT_BLUEPRINT, isFinished, type ActionRun, type Entity, type EntityDetail } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let pusher = ''
let query: SavedQuery
let key = ''

const as = (email: string, groups = 'User') => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const ops = as('ops@example.org', 'Admin')
// Ada owns the report's home, Bob sees the home and owns none of it, Lee owns the report, and Rae is its reader.
const ada = as('ada@example.org')
const bob = as('bob@example.org')
const lee = as('lee@example.org')
const rae = as('rae@example.org')
const machine = (path: string, init: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}`, ...init.headers } }, { surface: 'machine' }))
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T
const entity = () => ({ blueprint: REPORT_BLUEPRINT, key })
const report = async (): Promise<Entity> => (await hub.reader.get({ blueprint: REPORT_BLUEPRINT, key }))!

const LAYOUT = (queryId: string) => `---
data:
  crew: { query: ${queryId} }
---

# Crew hours

\`\`\`stats
data: crew
items:
  - { name: members, title: Members, of: count }
\`\`\`
`

/** Asks for a run and waits for it to end: a report run carries itself. */
async function carried(who: ReturnType<typeof as>, action: string, on: { blueprint: string; key: string } | null, inputs: Record<string, unknown> = {}): Promise<ActionRun> {
  const res = await who(`/v1/actions/${action}/run`, post({ ...(on ? { entity: on } : {}), inputs }))
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  const id = (await json<ActionRun>(res)).id
  for (let i = 0; i < 200; i++) {
    const run = (await hub.actions.getRun(id))!
    if (isFinished(run.state)) return run
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`run ${id} did not end`)
}

/** An agent of one person, calling one tool at the hub's /mcp. */
async function agentOf(who: ReturnType<typeof as>, name = 'agent'): Promise<(name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>> {
  const token = (await json<TokenIssued>(await who('/v1/me/tokens', post({ name })))).token
  return async (name, args) => {
    const res = await hub.app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }, { surface: 'machine' })
    const sent = await res.text()
    const line = sent.split('\n').find((l) => l.startsWith('data:'))
    const text = (JSON.parse(line ? line.slice(5) : sent) as { result: { content: { text: string }[] } }).result.content[0]!.text
    try {
      return JSON.parse(text) as Record<string, unknown>
    } catch {
      return { error: text }
    }
  }
}

/** Everything a person could reach the report through, and whether each shows it. */
async function reaches(who: ReturnType<typeof as>): Promise<Record<string, boolean>> {
  const titled = encodeURIComponent('Crew hours')
  const home = await json<EntityDetail>(await who('/v1/entities/crew/builders'))
  const answer = await json<QueryResult>(await who('/v1/query', post({ sources: [{ blueprint: REPORT_BLUEPRINT, clauses: [] }], columns: ['title'] })))
  const editions = await json<QueryResult>(await who('/v1/query', post({ sources: [{ blueprint: EDITION_BLUEPRINT, clauses: [] }], columns: ['title'] })))
  return {
    page: (await who(`/v1/reports/${key}`)).status === 200,
    list: (await json<ReportsResponse>(await who('/v1/reports'))).reports.some((r) => r.key === key),
    homeList: (await json<ReportsResponse>(await who(`/v1/reports?home=${encodeURIComponent('crew:builders')}`))).reports.some((r) => r.key === key),
    edition: (await who(`/v1/reports/${key}/editions/1`)).status === 200,
    record: (await who(`/v1/entities/${REPORT_BLUEPRINT}/${key}`)).status === 200,
    editionRecord: (await who(`/v1/entities/${EDITION_BLUEPRINT}/${encodeURIComponent(`${key}/0001`)}`)).status === 200,
    search: ((await json<Partial<EntitiesResponse>>(await who(`/v1/entities?q=${titled}`))).entities ?? []).some((e) => e.key === key),
    kind: ((await json<Partial<EntitiesResponse>>(await who(`/v1/entities?blueprint=${REPORT_BLUEPRINT}`))).entities ?? []).some((e) => e.key === key),
    query: answer.rows.some((r) => r.key === key),
    editionQuery: editions.rows.some((r) => r.key.startsWith(`${key}/`)),
    homeLinks: JSON.stringify(home.incoming ?? []).includes(`"${key}"`),
  }
}

const NONE = { page: false, list: false, homeList: false, edition: false, record: false, editionRecord: false, search: false, kind: false, query: false, editionQuery: false, homeLinks: false }
const ALL = { page: true, list: true, homeList: true, edition: true, record: true, editionRecord: true, search: true, kind: true, query: true, editionQuery: true, homeLinks: true }

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.org' }), 'test', { reset: true })
  await hub.sources.save('estate', { title: 'Estate', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '3m' })
  pusher = (await hub.sources.issueToken('source', 'estate', { source: 'estate' })).token
  // The crew is seen by its three people; Rae sees nothing of it.
  expect((await ops('/v1/blueprints/crew', put({ title: 'Crew', fields: {}, relations: {}, access: { grants: [{ values: ['ada@example.org', 'bob@example.org', 'lee@example.org'] }] } }))).status).toBe(200)
  expect((await ops('/v1/blueprints/member', put({ title: 'Member', fields: { email: { type: 'email' } }, relations: { crews: { target: 'crew', many: true } } }))).status).toBe(200)
  expect((await ops('/v1/access/person', put({ blueprint: 'member', field: 'email', owns: [{ as: 'member', path: 'crews' }] }))).status).toBe(200)
  await machine('/v1/ingest/entities/crew/builders', put({ title: 'Builders' }))
  await machine('/v1/ingest/entities/member/ada', put({ title: 'ada', fields: { email: 'ada@example.org' }, relations: { crews: ['builders'] } }))
  for (const who of ['bob', 'lee', 'rae']) await machine(`/v1/ingest/entities/member/${who}`, put({ title: who, fields: { email: `${who}@example.org` }, relations: {} }))
  await hub.deriver.backfill()
  for (const who of [ada, bob, lee, rae, ops]) await who('/v1/whoami')
  query = await json<SavedQuery>(await lee('/v1/queries', post({ title: 'Members', spec: { sources: [{ blueprint: 'member', clauses: [] }], columns: ['title'] } })))
})

afterAll(async () => {
  await hub.close()
})

describe('a report closed to its home', () => {
  it('is made closed, so it is never open for a moment, and its home sees nothing of it', async () => {
    const made = await carried(lee, 'orrery_report_new', null, { title: 'Crew hours', home: 'crew:builders', layout: LAYOUT(query.id), recipients: ['ada@example.org', 'bob@example.org', 'rae@example.org', 'lee@example.org'], closed: true })
    expect(made.state, made.log.map((l) => l.message).join('\n')).toBe('succeeded')
    key = (await hub.db.query<{ key: string }>(`SELECT key FROM entities WHERE blueprint = $1`, [REPORT_BLUEPRINT])).rows[0]!.key
    expect(made.summary).toBe(`created report ${key}, closed to its home`)
    // It keeps its home: closing changes who sees it, never where it belongs.
    expect((await report()).fields.closed).toBe(true)
    expect((await report()).relations.home_crew?.map((r) => r.key)).toEqual(['builders'])
    expect((await bob(`/v1/reports/${key}`)).status).toBe(404)
    expect((await ada(`/v1/reports/${key}`)).status).toBe(404)
  })

  it('is everything to its owner: read, edit, preview, publish, schedule, readers, and recipients', async () => {
    expect(await json<ReportPage>(await lee(`/v1/reports/${key}`))).toMatchObject({ canChange: true })
    expect((await json<ReportsResponse>(await lee('/v1/reports'))).reports).toEqual([expect.objectContaining({ key, yours: true })])
    const edited = await carried(lee, 'orrery_report_edit', entity(), { layout: `${LAYOUT(query.id)}\nA line.\n` })
    expect(edited.state, edited.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect((await carried(lee, 'orrery_report_preview', entity())).state).toBe('succeeded')
    expect((await carried(lee, 'orrery_report_readers', entity(), { readers: ['rae@example.org'] })).state).toBe('succeeded')
    const published = await carried(lee, 'orrery_report_publish', entity())
    expect(published.state, published.log.map((l) => l.message).join('\n')).toBe('succeeded')
    const scheduled = await lee('/v1/schedules', post({ action: 'orrery_report_publish', title: 'Weekly', inputs: {}, target: { entity: entity() }, cadence: { every: 'week', days: ['fri'], at: '08:00', tz: 'UTC' } }))
    expect(scheduled.status, await scheduled.clone().text()).toBeLessThan(300)
    expect((await json<ReportPage>(await lee(`/v1/reports/${key}`))).schedules).toHaveLength(1)
    expect((await carried(lee, 'orrery_report_recipients', entity(), { recipients: ['ada@example.org', 'bob@example.org', 'rae@example.org', 'lee@example.org'] })).state).toBe('succeeded')
    expect(await reaches(lee)).toEqual(ALL)
  })

  it('is refused everywhere to whoever sees its home and whoever owns it', async () => {
    expect(await reaches(bob)).toEqual(NONE)
    expect(await reaches(ada)).toEqual(NONE)
    // The person who owns its home cannot open it, nor run anything on it.
    expect((await ada('/v1/actions/orrery_report_close/run', post({ entity: entity(), inputs: { closed: false } }))).status).toBe(404)
    expect((await ada('/v1/actions/orrery_report_publish/run', post({ entity: entity(), inputs: {} }))).status).toBe(404)
    // Their agents read nothing of it.
    for (const who of [ada, bob]) {
      const tool = await agentOf(who)
      expect(String((await tool('get_report', { report: key })).error)).toContain('Unknown report')
      expect(JSON.stringify(await tool('search_entities', { q: 'Crew hours' }))).not.toContain(key)
      expect(JSON.stringify(await tool('open_link', { url: `https://hub.example.org/reports/${key}` }))).not.toContain('Crew hours')
      expect(JSON.stringify(await tool('get_entity', { entity: `${REPORT_BLUEPRINT}:${key}` }))).not.toContain('Crew hours')
    }
  })

  it('is mailed only to the recipients who are its owner or its readers', async () => {
    expect((await carried(lee, 'orrery_report_publish', entity())).state).toBe('succeeded')
    const told = (await hub.db.query<{ detail: { to: string[]; edition: number } }>(`SELECT detail FROM changes WHERE kind = 'report.published' ORDER BY id DESC LIMIT 1`)).rows[0]!.detail
    expect(told).toMatchObject({ edition: 2, to: ['rae@example.org', 'lee@example.org'] })
  })

  it('is read by its named reader as its editions and nothing else', async () => {
    expect(await json<ReportPage>(await rae(`/v1/reports/${key}`))).toMatchObject({ reader: true, canChange: false, versions: [], schedules: [] })
    expect((await rae(`/v1/reports/${key}/editions/1`)).status).toBe(200)
    expect((await json<ReportsResponse>(await rae('/v1/reports'))).reports).toEqual([expect.objectContaining({ key, reader: true })])
    expect((await rae(`/v1/entities/${REPORT_BLUEPRINT}/${key}`)).status).toBe(404)
    expect((await rae(`/v1/entities/${EDITION_BLUEPRINT}/${encodeURIComponent(`${key}/0001`)}`)).status).toBe(404)
    expect((await rae(`/v1/reports/${key}/versions/1`)).status).toBe(404)
    expect((await rae('/v1/actions/orrery_report_preview/run', post({ entity: entity(), inputs: {} }))).status).toBe(404)
  })

  it('is listed under its home to a reader who sees the home, and under none to one who does not', async () => {
    expect((await carried(lee, 'orrery_report_readers', entity(), { readers: ['rae@example.org', 'bob@example.org'] })).state).toBe('succeeded')
    // Bob sees the crew, so the report stands on its shelf for him, though he reads it only as a reader.
    expect((await json<ReportsResponse>(await bob('/v1/reports'))).reports).toEqual([expect.objectContaining({ key, reader: true, yours: false, home: expect.objectContaining({ id: 'crew:builders', title: 'Builders' }) })])
    expect((await json<ReportsResponse>(await bob(`/v1/reports?home=${encodeURIComponent('crew:builders')}`))).reports.map((r) => r.key)).toEqual([key])
    expect((await bob(`/v1/reports/${key}/versions/1`)).status).toBe(404)
    // Rae sees nothing of the crew, so nothing of it is named to her.
    expect((await json<ReportsResponse>(await rae('/v1/reports'))).reports).toEqual([expect.objectContaining({ key, reader: true, home: null })])
    expect((await json<ReportsResponse>(await rae(`/v1/reports?home=${encodeURIComponent('crew:builders')}`))).reports).toEqual([])
    expect((await carried(lee, 'orrery_report_readers', entity(), { readers: ['rae@example.org'] })).state).toBe('succeeded')
  })

  it('is seen and changed by an admin, and the access review counts it', async () => {
    expect(await json<ReportPage>(await ops(`/v1/reports/${key}`))).toMatchObject({ canChange: true })
    const posture = await json<PostureResponse>(await ops('/v1/posture'))
    const item = posture.items.find((i) => i.target.kind === 'blueprint' && i.target.id === REPORT_BLUEPRINT)!
    expect(item.sensitive).toEqual(expect.arrayContaining([expect.stringContaining('(1 closed today)'), expect.stringContaining('The people its owner names see it')]))
  })

  it('is handed over to someone who sees only its home, who then owns it alone', async () => {
    expect((await lee(`/v1/queries/${query.id}`, put({ title: 'Members', shared: true, spec: query.spec }))).status).toBe(200)
    const handed = await carried(lee, 'orrery_report_hand', entity(), { owner: 'bob@example.org' })
    expect(handed.state, handed.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect(await json<ReportPage>(await bob(`/v1/reports/${key}`))).toMatchObject({ canChange: true })
    expect((await lee(`/v1/reports/${key}`)).status).toBe(404)
    expect((await carried(bob, 'orrery_report_hand', entity(), { owner: 'lee@example.org' })).state).toBe('succeeded')
    expect((await bob(`/v1/reports/${key}`)).status).toBe(404)
  })

  it('must be told whether it is closed or open', async () => {
    const res = await lee('/v1/actions/orrery_report_close/run', post({ entity: entity(), inputs: {} }))
    expect(res.status).toBe(400)
    expect(await json<{ input?: string }>(res)).toMatchObject({ input: 'closed' })
  })

  it('opened again, gives its home back what it had, and keeps every change of it in its history', async () => {
    const opened = await carried(lee, 'orrery_report_close', entity(), { closed: false })
    expect(opened.state, opened.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect(opened.summary).toBe(`report ${key} is open to its home`)
    expect(await reaches(bob)).toEqual(ALL)
    expect(await reaches(ada)).toEqual(ALL)
    const tool = await agentOf(bob, 'agent again')
    expect(JSON.stringify(await tool('get_report', { report: key }))).toContain('"title":"Crew hours"')
    expect(JSON.stringify(await tool('search_entities', { q: 'Crew hours' }))).toContain(key)
    expect(JSON.stringify(await tool('open_link', { url: `https://hub.example.org/reports/${key}` }))).toContain('Crew hours')
    // Whoever owns its home changes an open report again, and may close it; then only its owner opens it.
    expect((await json<ReportsResponse>(await ada('/v1/reports'))).reports).toEqual([expect.objectContaining({ key, yours: true })])
    expect((await carried(ada, 'orrery_report_close', entity(), { closed: true })).state).toBe('succeeded')
    expect(await reaches(ada)).toEqual(NONE)
    expect((await carried(lee, 'orrery_report_close', entity(), { closed: true })).summary).toBe(`report ${key} was already closed to its home`)
    const history = (await hub.db.query<{ actor: string; kind: string; detail: { closed?: boolean } }>(`SELECT actor, kind, detail FROM changes WHERE kind IN ('report.created', 'report.changed') AND key = $1 AND detail ? 'closed' ORDER BY id`, [key])).rows
    expect(history.map((h) => [h.kind, h.actor, h.detail.closed])).toEqual([
      ['report.created', 'lee@example.org', true],
      ['report.changed', 'lee@example.org', false],
      ['report.changed', 'ada@example.org', true],
    ])
  })
})

describe('a rule that names people and closes', () => {
  const rule = { grants: [{ values: ['ada@example.org', 'bob@example.org'] }], named: ['steward'], closedBy: 'sealed' }

  it('is held to written user and boolean fields of the blueprint', async () => {
    const wrong = await ops('/v1/blueprints/ledger', put({ title: 'Ledger', fields: { steward: { type: 'string' }, sealed: { type: 'boolean' } }, relations: {}, access: rule }))
    expect(wrong.status).toBe(400)
    expect(await wrong.text()).toContain('not a written user field')
    const shut = await ops('/v1/blueprints/ledger', put({ title: 'Ledger', fields: { steward: { type: 'user' }, sealed: { type: 'string' } }, relations: {}, access: rule }))
    expect(shut.status).toBe(400)
    expect(await shut.text()).toContain('not a written boolean field')
  })

  it('opens an entity to whom it names, and keeps a closed one from everyone else the rule lets in', async () => {
    expect((await ops('/v1/blueprints/ledger', put({ title: 'Ledger', fields: { steward: { type: 'user' }, sealed: { type: 'boolean' } }, relations: {}, access: rule }))).status).toBe(200)
    await machine('/v1/ingest/entities/ledger/open', put({ title: 'Open', fields: { steward: 'rae@example.org' } }))
    await machine('/v1/ingest/entities/ledger/shut', put({ title: 'Shut', fields: { steward: 'rae@example.org', sealed: true } }))
    const keys = async (who: ReturnType<typeof as>) => ((await json<Partial<EntitiesResponse>>(await who('/v1/entities?blueprint=ledger'))).entities ?? []).map((e) => e.key).sort()
    expect(await keys(ada)).toEqual(['open'])
    expect((await ada('/v1/entities/ledger/shut')).status).toBe(404)
    // Rae is in no grant: the rule names her on both, closed or not.
    expect(await keys(rae)).toEqual(['open', 'shut'])
    expect(await keys(ops)).toEqual(['open', 'shut'])
    // Opened, it is everyone's the rule lets in again.
    await machine('/v1/ingest/entities/ledger/shut', put({ title: 'Shut', fields: { steward: 'rae@example.org', sealed: false } }))
    expect(await keys(bob)).toEqual(['open', 'shut'])
    // What opens and closes it is what access is decided from, which only an admin or the source that owns it changes.
    expect((await json<{ decides?: { names: string[] } }>(await ops('/v1/blueprints/ledger'))).decides?.names).toEqual(expect.arrayContaining(['steward', 'sealed']))
  })
})
