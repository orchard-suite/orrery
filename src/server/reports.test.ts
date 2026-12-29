import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ActionReport, QueryAnswer, ReportEditionRead, ReportPage, ReportSectionRead, ReportsResponse, RunnerJob, SavedQuery, TokenIssued } from '../shared/api.ts'
import { EDITION_BLUEPRINT, REPORT_BLUEPRINT, isFinished, type ActionRun, type Entity } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { createLogger } from './log.ts'
import { NoticeForwarder, type NoticeEvent } from './notices.ts'
import { dataOfAnswer, keptWorkbook, summaryOf } from './reports.ts'
import { capped } from '../shared/report.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let pusher = ''
let query: SavedQuery

const as = (email: string, groups = 'User') => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' }))
const ops = as('ops@example.org', 'Admin')
const ada = as('ada@example.org')
const bob = as('bob@example.org')
const machine = (path: string, init: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}`, ...init.headers } }, { surface: 'machine' }))
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T

const LAYOUT = (queryId: string) => `---
writer: write_prose
data:
  crew: { query: ${queryId} }
  counts: { tool: count_things }
---

# Weekly crew

A note that is always here.

\`\`\`stats
data: crew
items:
  - { name: members, title: Members, of: count, better: up }
  - { name: total, title: Things, of: sum, column: things }
\`\`\`

\`\`\`table
data: counts
limit: 5
\`\`\`

\`\`\`narrative
data: [crew, counts]
instruction: Say how the week went in two sentences.
\`\`\`
`

/** The writer and the data tool, as a runner answers them: the prose a model would write, and a table. */
const answering = (job: RunnerJob): string[] => (job.action === 'write_prose' ? ['The crew grew. Nothing broke.'] : [JSON.stringify([{ thing: 'a', things: 2 }, { thing: 'b', things: 5 }])])

/** How the runner answers a job: as `answering` says, on stdout alone, unless a test plays it another way. */
let play = (job: RunnerJob): ActionReport => ({ state: 'succeeded', log: answering(job) })

/** Asks for a run, then plays the runner until the run ends: a publish waits on its tools. */
async function carried(who: ReturnType<typeof as>, action: string, entity: { blueprint: string; key: string } | null, inputs: Record<string, unknown> = {}): Promise<ActionRun> {
  const res = await who(`/v1/actions/${action}/run`, post({ ...(entity ? { entity } : {}), inputs }))
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  return playedOut((await json<ActionRun>(res)).id)
}

/** Plays the runner until the run ends. */
async function playedOut(id: string): Promise<ActionRun> {
  for (let i = 0; i < 200; i++) {
    const run = (await hub.actions.getRun(id))!
    if (isFinished(run.state)) return run
    for (const job of await hub.actions.claim('report-runner')) await hub.actions.report(job.run, play(job), { kind: 'runner', source: 'report-runner' })
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`run ${id} did not end`)
}

/** One sheet of a workbook, its cells as text, row by row: the header first. */
function sheetOf(bytes: Buffer, n: number): string[][] {
  const xml = partOf(bytes, `xl/worksheets/sheet${n}.xml`)
  return [...xml.matchAll(/<row [^>]*>(.*?)<\/row>/g)].map((r) => [...r[1]!.matchAll(/<c [^>]*>(?:<v>([^<]*)<\/v>|<is><t[^>]*>([^<]*)<\/t><\/is>)<\/c>/g)].map((c) => c[1] ?? c[2] ?? ''))
}

/** One file of a workbook, as its text. */
function partOf(bytes: Buffer, file: string): string {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let at = bytes.readUInt32LE(end + 16)
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    const nameLength = bytes.readUInt16LE(at + 28)
    if (bytes.subarray(at + 46, at + 46 + nameLength).toString() === file) {
      const local = bytes.readUInt32LE(at + 42)
      const data = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
      return inflateRawSync(bytes.subarray(data, data + bytes.readUInt32LE(at + 20))).toString()
    }
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
  }
  throw new Error(`no ${file}`)
}

const report = async (key: string): Promise<Entity> => (await hub.reader.get({ blueprint: REPORT_BLUEPRINT, key }, { includeDeleted: true }))!

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.org' }), 'test', { reset: true })
  await hub.sources.save('estate', { title: 'Estate', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '3m' })
  pusher = (await hub.sources.issueToken('source', 'estate', { source: 'estate' })).token
  await hub.sources.save('report-runner', { title: 'Report runner', class: 'runner', blueprints: [], deleteGrant: [], cadence: '5m', serves: { tiers: ['read'] } })
  expect((await ops('/v1/blueprints/crew', put({ title: 'Crew', fields: {}, relations: {} }))).status).toBe(200)
  expect((await ops('/v1/blueprints/member', put({ title: 'Member', fields: { email: { type: 'email' }, things: { type: 'number' } }, relations: { crews: { target: 'crew', many: true } } }))).status).toBe(200)
  expect((await ops('/v1/access/person', put({ blueprint: 'member', field: 'email', owns: [{ as: 'member', path: 'crews' }] }))).status).toBe(200)
  await machine('/v1/ingest/entities/crew/builders', put({ title: 'Builders' }))
  for (const [who, things] of [['ada', 3], ['eve', 4]] as const) await machine(`/v1/ingest/entities/member/${who}`, put({ title: who, fields: { email: `${who}@example.org`, things }, relations: { crews: ['builders'] } }))
  await machine('/v1/ingest/entities/member/bob', put({ title: 'bob', fields: { email: 'bob@example.org', things: 1 }, relations: {} }))
  await hub.deriver.backfill()
  for (const who of [ada, bob, ops]) await who('/v1/whoami')
  // The estate's report actions: whoever may publish a report holds the read tier on it, which its writer and its data tool need.
  const actions: Record<string, unknown> = {
    new_report: { title: 'New report', access: { everyone: true }, inputs: { title: { type: 'string', required: true }, home: { type: 'entity', blueprint: 'crew', required: true }, layout: { type: 'markdown', required: true }, recipients: { type: 'email', many: true } }, backend: { type: 'report', verb: 'create' } },
    edit_report: { title: 'Edit report', blueprint: REPORT_BLUEPRINT, listed: false, access: { everyone: true }, inputs: { layout: { type: 'markdown', default: '{{ entity.fields.layout }}' }, version: { type: 'number' }, note: { type: 'string' } }, backend: { type: 'report', verb: 'edit' } },
    publish_report: { title: 'Publish report', blueprint: REPORT_BLUEPRINT, listed: false, schedule: { min: '1d' }, access: { everyone: true, tiers: ['read'] }, inputs: {}, backend: { type: 'report', verb: 'publish' } },
    preview_report: { title: 'Preview report', blueprint: REPORT_BLUEPRINT, listed: false, access: { everyone: true, tiers: ['read'] }, inputs: {}, backend: { type: 'report', verb: 'preview' } },
    report_recipients: { title: 'Change recipients', blueprint: REPORT_BLUEPRINT, listed: false, access: { everyone: true }, inputs: { recipients: { type: 'email', many: true, required: true } }, backend: { type: 'report', verb: 'recipients' } },
    remove_report: { title: 'Remove report', blueprint: REPORT_BLUEPRINT, listed: false, access: { everyone: true }, inputs: {}, backend: { type: 'report', verb: 'remove' } },
    write_prose: { title: 'Write prose', blueprint: REPORT_BLUEPRINT, inputs: { instruction: { type: 'text', required: true }, data: { type: 'attachment', required: true } }, backend: { type: 'runner', runner: 'report-runner', command: ['write', '{{ inputs.instruction }}'] }, tool: { tier: 'read' } },
    count_things: { title: 'Count things', blueprint: REPORT_BLUEPRINT, inputs: {}, backend: { type: 'runner', runner: 'report-runner', command: ['count'] }, tool: { tier: 'read' } },
  }
  for (const [id, spec] of Object.entries(actions)) {
    const res = await ops(`/v1/actions/${id}`, put(spec))
    expect(res.status, `${id}: ${await res.clone().text()}`).toBe(200)
  }
  query = await json<SavedQuery>(await ada('/v1/queries', post({ title: 'Members', spec: { sources: [{ blueprint: 'member', clauses: [] }], columns: ['title', 'things'] } })))
})

afterAll(async () => {
  await hub.close()
})

describe('a saved query as a data set', () => {
  const usd = { kind: 'currency' as const, currency: 'USD', minor: true }
  const answer: QueryAnswer = {
    counts: { bill: 2 },
    columns: [{ id: 'title', title: 'Title', from: { bill: 'title' } }, { id: 'cost', title: 'Cost', from: { bill: 'cost' }, format: usd }],
    kept: 2,
    rows: [{ blueprint: 'bill', key: 'a', values: ['A', 1250] }, { blueprint: 'bill', key: 'b', values: ['B', 300] }],
    shown: 2,
    truncated: false,
  }

  it('keeps a column shown as money as money, in its rows and in a total that is an amount of it', () => {
    expect(dataOfAnswer(answer, undefined).columns).toEqual([{ id: 'title', title: 'Title' }, { id: 'cost', title: 'Cost', format: usd }])
    const grouped = dataOfAnswer({ ...answer, groups: [{ column: 'title', value: 'A', count: 1, totals: { cost: 1250 } }] }, { group: ['title'], totals: { cost: 'sum' } })
    expect(grouped.columns).toEqual([{ id: 'title', title: 'Title' }, { id: 'rows', title: 'Rows' }, { id: 'cost_sum', title: 'Cost', format: usd }])
    const counted = dataOfAnswer({ ...answer, groups: [{ column: 'title', value: 'A', count: 1, totals: { cost: 1 } }] }, { group: ['title'], totals: { cost: 'count' } })
    expect(counted.columns.at(-1)).toEqual({ id: 'cost_count', title: 'Cost (count)' })
    expect(grouped.shape?.totals).toEqual([{ name: 'cost', title: 'Cost', value: null, format: usd }])
    const totalled = dataOfAnswer({ ...answer, totals: { cost: 1550 } }, { totals: { cost: 'sum' } })
    expect(totalled.shape?.totals).toEqual([{ name: 'cost', title: 'Cost', value: 1550, format: usd }])
    expect(counted.shape?.totals).toEqual([{ name: 'cost', title: 'Cost (count)', value: null }])
  })
})

describe('a data set\'s download', () => {
  it('says so when the edition kept only its first rows', () => {
    const set = capped([{ id: 'n', title: 'N' }], Array.from({ length: 6000 }, (_v, i) => [i]))
    const bytes = keptWorkbook({ title: 'Big', number: 4, publishedAt: '2026-11-18T12:00:00Z', blocks: [] }, set, 'big', ['n'], 'Big rows', false)
    expect(sheetOf(bytes, 1)).toHaveLength(5001)
    expect(sheetOf(bytes, 2)).toEqual(expect.arrayContaining([['Rows', '5000'], ['Truncated', 'The edition kept the first 5,000 of 6,000 rows. The rest were not kept, so this sheet cannot hold them.']]))
  })
})

describe('a table\'s totals in its download', () => {
  it('stand as the last row: the title first, then each total as a number', () => {
    const set = capped([{ id: 'suite', title: 'Suite' }, { id: 'passed', title: 'Passed' }, { id: 'rate', title: 'Rate' }], [['a', 8, 80], ['b', 2, 40]])
    const bytes = keptWorkbook({ title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z', blocks: [] }, set, 'runs', ['suite', 'passed', 'rate'], 'Runs', false, { cells: ['All suites', '10', '66.7%'], values: [null, 10, 66.67] })
    const rows = sheetOf(bytes, 1)
    expect(rows).toHaveLength(4)
    expect(rows[3]).toEqual(['All suites', '10', '66.67'])
    expect(partOf(bytes, 'xl/styles.xml')).not.toContain('<numFmts')
  })

  it('read as the edition says them where a column names its places and unit, the totals row too', () => {
    const set = capped([{ id: 'suite', title: 'Suite' }, { id: 'rate', title: 'Rate', unit: '%', decimals: 0 }, { id: 'ms', title: 'Time', unit: ' ms' }], [['a', 96.4, 120], ['b', 45.2, 80]])
    const bytes = keptWorkbook({ title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z', blocks: [] }, set, 'runs', ['suite', 'rate', 'ms'], 'Runs', false, { cells: ['All suites', '71%', '100 ms'], values: [null, 70.833, 100] })
    const styles = partOf(bytes, 'xl/styles.xml')
    expect(styles).toContain('formatCode="#,##0&quot;%&quot;"')
    expect(styles).toContain('formatCode="General&quot; ms&quot;"')
    const sheet = partOf(bytes, 'xl/worksheets/sheet1.xml')
    expect(sheet).toMatch(/<c r="B4" s="2"><v>70.833<\/v><\/c>/)
    expect(sheet).toMatch(/<c r="C4" s="3"><v>100<\/v><\/c>/)
    expect(sheet).toMatch(/<c r="B2" s="2"><v>96.4<\/v><\/c>/)
  })
})

describe('a grouped table\'s download', () => {
  it('holds the rows the table shows, in its order, its heading first, and says how many it left out', () => {
    const set = capped([{ id: 'part', title: 'Part' }, { id: 'pillar', title: 'Pillar' }], [['a', 'x'], ['b', 'y'], ['c', 'x']])
    const bytes = keptWorkbook({ title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z', blocks: [] }, set, 'parts', ['part'], 'Parts', false, undefined, { rows: [2, 0], group: { title: 'Pillar', names: ['Ex', 'Ex'] } })
    expect(sheetOf(bytes, 1)).toEqual([['Pillar', 'Part'], ['Ex', 'c'], ['Ex', 'a']])
    expect(sheetOf(bytes, 2)).toEqual(expect.arrayContaining([['Rows', '2'], ['Left out', '1 rows the table does not show']]))
  })
})

describe('a data set\'s moments', () => {
  const at = { title: 'Joined', number: 2, publishedAt: '2026-12-01T12:00:00Z', zone: 'America/Chicago', blocks: [] }
  const set = capped([{ id: 'title', title: 'Title' }, { id: 'joined', title: 'Joined', time: true }], [['A', '2026-11-30T15:09:57.0000000Z'], ['B', null]])

  it('keeps a datetime column of a query as moments, in its rows and where rows are grouped by it', () => {
    const answer: QueryAnswer = { counts: {}, columns: [{ id: 'title', title: 'Title', from: {} }, { id: 'joined', title: 'Joined', from: {}, kind: 'datetime' }], kept: 1, rows: [{ blueprint: 'crew', key: 'a', values: ['A', '2026-11-30T15:09:57Z'] }], shown: 1, truncated: false }
    expect(dataOfAnswer(answer, undefined).columns).toEqual([{ id: 'title', title: 'Title' }, { id: 'joined', title: 'Joined', time: true }])
    const grouped = dataOfAnswer({ ...answer, groups: [{ column: 'joined', value: '2026-11-30T15:09:57Z', count: 1, totals: {} }] }, { group: ['joined'] })
    expect(grouped.columns[0]).toEqual({ id: 'joined', title: 'Joined', time: true })
  })

  it('writes a moment as a date-time on the report\'s clock, and says which clock', () => {
    const bytes = keptWorkbook(at, set, 'joined', ['title', 'joined'], 'Joined', false)
    // 9:09:57 AM in Chicago on Nov 30, 2026: day 46,356 of Excel's count, and that share of the day.
    const serial = Number(sheetOf(bytes, 1)[1]![1])
    expect(Math.floor(serial)).toBe(46356)
    expect(Math.round((serial % 1) * 86_400)).toBe(9 * 3600 + 9 * 60 + 57)
    expect(sheetOf(bytes, 1)[2]).toEqual(['B'])
    expect(sheetOf(bytes, 2)).toEqual(expect.arrayContaining([['Times', 'on the clock of America/Chicago, as the edition says them']]))
    const styles = partOf(bytes, 'xl/styles.xml')
    expect(styles).toContain('formatCode="mmm d, yyyy h:mm AM/PM"')
  })
})

describe('an edition\'s one line', () => {
  it('is the first sentence a writer wrote, without the marks it may use', () => {
    const said = (text: string) => summaryOf({ title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z', blocks: [{ kind: 'narrative', text }] })
    expect(said('## How the week went\n\nBoth **API** pipelines held, see [the runs](https://ci.example.org). More.\n\n- one')).toBe('Both API pipelines held, see the runs.')
    expect(said('- only a list\n- of things')).toBe('only a list')
    expect(said('1. **The hours agree.** The percentage does not.\n2. The next point.')).toBe('The hours agree.')
    expect(said('## Ships today\nNothing ships today.')).toBe('Nothing ships today.')
    expect(said('# Week 50\n## Ships today\nTwo builds ship. One waits.')).toBe('Two builds ship.')
  })
  it('is the author\'s first words for an edition of tables and text, and its own name only with neither', () => {
    const of = (blocks: Parameters<typeof summaryOf>[0]['blocks']) => summaryOf({ title: 'T', number: 3, publishedAt: '2026-11-18T12:00:00Z', blocks })
    expect(of([{ kind: 'heading', level: 1, text: 'T' }, { kind: 'text', text: 'How the gate did. More here.' }])).toBe('How the gate did.')
    expect(of([{ kind: 'heading', level: 1, text: 'T' }])).toBe('T, edition 3')
  })
})

describe('a report backend', () => {
  it('is refused on an action that does not run on reports, or lacks the inputs its verb reads', async () => {
    const wrong = await ops('/v1/actions/bad_edit', put({ title: 'Bad', blueprint: 'crew', inputs: {}, backend: { type: 'report', verb: 'edit' } }))
    expect(wrong.status).toBe(400)
    const text = await wrong.text()
    expect(text).toContain(`the action's blueprint is ${REPORT_BLUEPRINT}`)
    expect(text).toContain('reads the input')
  })
})

describe('a report', () => {
  const key = 'weekly-crew'

  it('refuses a layout that does not read, naming each problem with its line, before anything runs', async () => {
    const res = await ada('/v1/actions/new_report/run', post({ inputs: { title: 'Weekly crew', home: 'crew:builders', layout: '```stats\ndata: nope\nitems: [{ name: n, of: count }]\n```\n```pie\n```' } }))
    expect(res.status).toBe(400)
    const body = await json<{ error: string; input: string }>(res)
    expect(body.input).toBe('layout')
    expect(body.error).toContain('line 1: stats reads data set "nope"')
    expect(body.error).toContain('line 5: unknown block "pie"')
    expect((await hub.db.query(`SELECT 1 FROM action_runs WHERE action = 'new_report'`)).rowCount).toBe(0)
  })

  it('is made by a run, owned by whoever ran it, at its first version, linked to its home', async () => {
    const run = await carried(ada, 'new_report', null, { title: 'Weekly crew', home: 'crew:builders', layout: LAYOUT(query.id), recipients: ['eve@example.org', 'nobody@example.org'] })
    expect(run.state, run.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect(run.summary).toBe(`created report ${key}`)
    const r = await report(key)
    expect(r.fields).toMatchObject({ owner: 'ada@example.org', version: 1, editions: 0, status: 'grey', writer: 'write_prose', data_sets: [`crew: query ${query.id}`, 'counts: tool count_things'] })
    expect(r.relations.home_crew?.map((x) => x.key)).toEqual(['builders'])
  })

  it('is changed only by its owner, those who own its home, or an admin', async () => {
    const refused = await carried(bob, 'edit_report', { blueprint: REPORT_BLUEPRINT, key }, { layout: LAYOUT(query.id).replace('Weekly crew', 'Bob was here'), note: 'mine now' })
    expect(refused.state).toBe('failed')
    expect(refused.log.at(-1)?.message).toContain('Only the owner')
    // Eve owns its home, the crew, and may change it.
    await as('eve@example.org')('/v1/whoami')
    const edited = await carried(as('eve@example.org'), 'edit_report', { blueprint: REPORT_BLUEPRINT, key }, { layout: LAYOUT(query.id).replace('# Weekly crew', '# Weekly crew, edited'), note: 'a better heading' })
    expect(edited.state).toBe('succeeded')
    expect((await report(key)).fields.version).toBe(2)
  })

  it('puts an older version back as the next version', async () => {
    const run = await carried(ada, 'edit_report', { blueprint: REPORT_BLUEPRINT, key }, { layout: '', version: 1 })
    expect(run.state, run.log.map((l) => l.message).join('\n')).toBe('succeeded')
    const r = await report(key)
    expect(r.fields.version).toBe(3)
    expect(r.fields.layout).toBe(LAYOUT(query.id))
    const page = await json<ReportPage>(await ada(`/v1/reports/${key}`))
    expect(page.versions.map((v) => [v.version, v.restoredFrom])).toEqual([[3, 1], [2, null], [1, null]])
  })

  it('previews from the newest data, keeping the drawing with the run and publishing nothing', async () => {
    const run = await carried(ada, 'preview_report', { blueprint: REPORT_BLUEPRINT, key })
    expect(run.state, run.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect(run.outputs).toMatchObject({ members: 3, total: 8 })
    expect(run.steps.map((s) => s.name)).toEqual(['Gather', 'Write', 'Draw'])
    expect(run.link).toBe(`https://hub.example.org/reports/${key}?preview=${run.id}`)
    const shown = await json<ReportEditionRead>(await bob(`/v1/reports/${key}/previews/${run.id}`))
    expect(shown.content.blocks.find((b) => b.kind === 'narrative')).toMatchObject({ text: 'The crew grew. Nothing broke.' })
    expect((await hub.db.query(`SELECT 1 FROM entities WHERE blueprint = $1`, [EDITION_BLUEPRINT])).rowCount).toBe(0)
    expect((await report(key)).fields.editions).toBe(0)
  })

  /** The newest run of the report's writer. */
  const writerRun = async (): Promise<ActionRun> => (await hub.actions.getRun((await hub.db.query<{ id: string }>(`SELECT id FROM action_runs WHERE action = 'write_prose' ORDER BY created_at DESC LIMIT 1`)).rows[0]!.id))!

  /** Plays the runner one way for the length of a test. */
  async function playing<T>(how: typeof play, then: () => Promise<T>): Promise<T> {
    const was = play
    play = how
    try {
      return await then()
    } finally {
      play = was
    }
  }

  it('writes its narrative from what the writer said on stdout, and keeps its stderr notes in the run\'s log alone', async () => {
    const note = 'dropped, cites what the data does not hold: the crew doubled'
    const run = await playing(
      (job) => (job.action === 'write_prose' ? { state: 'succeeded', lines: [{ text: 'The crew grew.', stream: 'stdout' }, { text: note, stream: 'stderr' }, { text: 'Nothing broke.' }] } : { state: 'succeeded', log: answering(job) }),
      () => carried(ada, 'preview_report', { blueprint: REPORT_BLUEPRINT, key }),
    )
    expect(run.state, run.log.map((l) => l.message).join('\n')).toBe('succeeded')
    const shown = await json<ReportEditionRead>(await ada(`/v1/reports/${key}/previews/${run.id}`))
    expect(shown.content.blocks.find((b) => b.kind === 'narrative')).toMatchObject({ text: 'The crew grew.\nNothing broke.' })
    expect(JSON.stringify(shown.content)).not.toContain('dropped')
    const wrote = await writerRun()
    expect(wrote.log.filter((l) => l.stream === 'stderr').map((l) => l.message)).toEqual([note])
    expect(wrote.log.find((l) => l.message === 'The crew grew.')?.stream).toBeUndefined()
  })

  it('says its narrative has no prose, and never what the writer wrote to stderr, when the writer fails with stderr alone', async () => {
    const note = 'no data to write from'
    const run = await playing(
      (job) => (job.action === 'write_prose' ? { state: 'failed', lines: [{ text: note, stream: 'stderr' }] } : { state: 'succeeded', log: answering(job) }),
      () => carried(ada, 'preview_report', { blueprint: REPORT_BLUEPRINT, key }),
    )
    expect(run.state, run.log.map((l) => l.message).join('\n')).toBe('succeeded')
    const shown = await json<ReportEditionRead>(await ada(`/v1/reports/${key}/previews/${run.id}`))
    const narrative = shown.content.blocks.find((b) => b.kind === 'narrative')
    expect(narrative).toMatchObject({ text: null })
    expect(narrative && 'gap' in narrative ? narrative.gap : '').toContain('tool write_prose failed')
    expect(JSON.stringify(shown.content)).not.toContain(note)
    const wrote = await writerRun()
    expect(wrote.state).toBe('failed')
    expect(wrote.log.filter((l) => l.stream === 'stderr').map((l) => l.message)).toEqual([note])
  })

  it('refuses a report that carries its lines both as log and as lines', async () => {
    await expect(hub.actions.report((await writerRun()).id, { log: ['a'], lines: [{ text: 'b' }] }, { kind: 'runner', source: 'report-runner' })).rejects.toThrow(/never both/)
  })

  it('publishes an edition read as its owner, keeps it, and tells only the recipients who may see it', async () => {
    const run = await carried(bob, 'publish_report', { blueprint: REPORT_BLUEPRINT, key })
    expect(run.state).toBe('failed')
    // Its home opens to four people by name. One of them never signed in: the rule lets them in, so they are sent it; someone it names nowhere is not.
    expect((await ops('/v1/blueprints/crew', put({ title: 'Crew', fields: {}, relations: {}, access: { grants: [{ values: ['ada@example.org', 'bob@example.org', 'eve@example.org', 'zed@example.org'] }] } }))).status).toBe(200)
    expect((await carried(ada, 'report_recipients', { blueprint: REPORT_BLUEPRINT, key }, { recipients: ['eve@example.org', 'nobody@example.org', 'zed@example.org'] })).state).toBe('succeeded')
    expect(hub.access.find('zed@example.org')).toBeNull()
    const done = await carried(ada, 'publish_report', { blueprint: REPORT_BLUEPRINT, key })
    expect(done.state, done.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect(done.steps.map((s) => s.name)).toEqual(['Gather', 'Write', 'Draw', 'Publish', 'Deliver', 'Verify'])
    const edition = (await hub.reader.get({ blueprint: EDITION_BLUEPRINT, key: `${key}/0001` }))!
    expect(edition.fields).toMatchObject({ number: 1, summary: 'The crew grew.', headline: { members: 3, total: 8 }, layout_version: 3, started_by: 'ada@example.org', run: done.id })
    expect(edition.relations.report?.map((r) => r.key)).toEqual([key])
    expect((await report(key)).fields).toMatchObject({ editions: 1, status: 'green', headline: { members: 3, total: 8 } })
    const told = (await hub.db.query<{ detail: { to: string[]; edition: number } }>(`SELECT detail FROM changes WHERE kind = 'report.published'`)).rows
    expect(told.map((r) => r.detail)).toEqual([expect.objectContaining({ edition: 1, to: ['eve@example.org', 'zed@example.org'] })])
    const sent: NoticeEvent[] = []
    const forwarder = new NoticeForwarder({ db: hub.db, actions: hub.actions, batches: hub.batches, sets: hub.changeSets, schedules: hub.schedules, people: hub.people, reader: hub.reader, blueprints: hub.blueprints, mailOf: (r, n) => hub.reports.mailOf(r, n), log: createLogger('notices') }, { url: 'https://desk.example.org', token: 't', publicUrl: 'https://hub.example.org', remindHours: 0 }, async (_url, init) => {
      const event = JSON.parse(String(init?.body)) as NoticeEvent
      // A desk that takes no page refuses the first send: the notice alone follows.
      if (event.kind && event.page !== undefined && !sent.some((e) => e.page !== undefined)) {
        sent.push(event)
        return new Response('the body must be one event as JSON', { status: 400 })
      }
      if (event.kind) sent.push(event)
      return new Response(JSON.stringify({}), { status: 200 })
    })
    await forwarder.pass()
    const [published, plain] = sent.filter((e) => e.kind === 'report.published')
    expect(published).toMatchObject({ title: 'Weekly crew: edition 1', text: 'The crew grew.', to: [{ person: 'eve@example.org' }, { person: 'zed@example.org' }], weight: 'notify', entity: { blueprint: REPORT_BLUEPRINT, key } })
    // The letter is the edition itself, drawn for mail.
    expect(published!.page).toContain('<!doctype html>')
    expect(published!.page).toContain('The crew grew.')
    expect(published!.page).toContain('>Builders</p>')
    expect(plain).toEqual({ ...published, page: undefined, pictures: undefined })
    expect(published!.facts).toEqual([{ name: 'Members', value: '3' }, { name: 'Things', value: '8' }])
  })

  it('says what changed since the edition before', async () => {
    await machine('/v1/ingest/entities/member/zoe', put({ title: 'zoe', fields: { email: 'zoe@example.org', things: 2 }, relations: { crews: ['builders'] } }))
    await hub.deriver.backfill()
    expect((await carried(ada, 'publish_report', { blueprint: REPORT_BLUEPRINT, key })).state).toBe('succeeded')
    const two = await json<ReportEditionRead>(await ada(`/v1/reports/${key}/editions/2`))
    const stats = two.content.blocks.find((b) => b.kind === 'stats')
    expect(stats).toMatchObject({ items: [{ name: 'members', value: 4, was: 3 }, { name: 'total', value: 10, was: 8 }] })
    const page = await json<ReportPage>(await bob(`/v1/reports/${key}`))
    expect(page).toMatchObject({ canChange: false, editions: [{ number: 2 }, { number: 1 }] })
    // The list carries every headline number with its trend across the editions, oldest first.
    const line = (await json<ReportsResponse>(await ada('/v1/reports'))).reports.find((r) => r.key === key)
    expect(line?.latest).toMatchObject({ number: 2, stats: [{ name: 'members' }, { name: 'total' }], trends: { members: [3, 4], total: [8, 10] } })
  })

  it('downloads each table as a workbook of the rows its edition kept, however the estate moved since', async () => {
    const one = await json<ReportEditionRead>(await ada(`/v1/reports/${key}/editions/1`))
    const table = one.content.blocks.findIndex((b) => b.kind === 'table')
    expect(one.content.blocks[table]).toMatchObject({ kind: 'table', data: 'counts', ids: ['thing', 'things'] })
    const download = async (who: ReturnType<typeof as>, path: string) => {
      const res = await who(path)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type')).toContain('spreadsheetml')
      return { name: res.headers.get('content-disposition'), bytes: Buffer.from(await res.arrayBuffer()) }
    }
    const kept = one.data.crew!.rows.map((r) => r.map((v) => String(v ?? '')))
    const before = await download(ada, `/v1/reports/${key}/editions/1/data/crew/export`)
    expect(before.name).toBe('attachment; filename="Weekly crew - edition 1 - crew.xlsx"')
    expect(sheetOf(before.bytes, 1)).toEqual([one.data.crew!.columns.map((c) => c.title), ...kept])

    // The estate moves: a member's number changes and another joins. The edition's download does not.
    await machine('/v1/ingest/entities/member/ada', put({ title: 'ada', fields: { email: 'ada@example.org', things: 99 }, relations: { crews: ['builders'] } }))
    await machine('/v1/ingest/entities/member/max', put({ title: 'max', fields: { email: 'max@example.org', things: 7 }, relations: { crews: ['builders'] } }))
    await hub.deriver.backfill()
    const after = await download(ada, `/v1/reports/${key}/editions/1/data/crew/export`)
    expect(sheetOf(after.bytes, 1)).toEqual(sheetOf(before.bytes, 1))
    expect(sheetOf(after.bytes, 1).flat()).not.toContain('99')

    // A table's download is its columns, in its order and with its titles; the About sheet says what it is.
    const shown = await download(ada, `/v1/reports/${key}/editions/1/data/counts/export?table=${table}`)
    expect(sheetOf(shown.bytes, 1)).toEqual([['thing', 'things'], ['a', '2'], ['b', '5']])
    const about = sheetOf(shown.bytes, 2)
    expect(about).toEqual(expect.arrayContaining([['Report', 'Weekly crew'], ['Edition', '1'], ['Data set', 'counts'], ['Rows', '2']]))
    expect(about.flat().join(' ')).not.toContain('Truncated')

    // Nobody who may not read the edition downloads it, and what it did not keep is unknown.
    const kim = as('kim@example.org')
    await kim('/v1/whoami')
    expect((await kim(`/v1/reports/${key}/editions/1/data/crew/export`)).status).toBe(404)
    expect((await ada(`/v1/reports/${key}/editions/1/data/nope/export`)).status).toBe(404)
    expect((await ada(`/v1/reports/${key}/editions/1/data/crew/export?table=${table}`)).status).toBe(404)
    expect((await ada(`/v1/reports/${key}/editions/1/data/counts/export?table=0`)).status).toBe(404)
    expect((await ada(`/v1/reports/${key}/editions/1/data/counts/export?table=x`)).status).toBe(400)
    expect((await ada(`/v1/reports/${key}/editions/99/data/counts/export`)).status).toBe(404)

    // A preview downloads the same way, for whoever may see the report.
    const previewed = (await hub.db.query<{ id: string }>(`SELECT id FROM action_runs WHERE action = 'preview_report' LIMIT 1`)).rows[0]!.id
    const draft = await download(bob, `/v1/reports/${key}/previews/${previewed}/data/counts/export?table=${table}`)
    expect(draft.name).toBe('attachment; filename="Weekly crew - preview - counts.xlsx"')
    expect(sheetOf(draft.bytes, 2)).toEqual(expect.arrayContaining([['Preview', expect.stringContaining('sent to nobody')]]))
    expect((await kim(`/v1/reports/${key}/previews/${previewed}/data/counts/export`)).status).toBe(404)

    // The page draws the download on the table; the mail, a plain link to the hub.
    const mail = await (await ada(`/v1/reports/${key}/editions/1/body`)).text()
    expect(mail).toContain(`https://hub.example.org/v1/reports/${key}/editions/1/data/counts/export?table=${table}`)
  })

  it('downloads a table of an edition kept before tables named their data, through the layout it was published from', async () => {
    await hub.db.query(`UPDATE report_editions SET content = jsonb_set(content, '{blocks}', (SELECT jsonb_agg(b - 'data' - 'ids' ORDER BY i) FROM jsonb_array_elements(content->'blocks') WITH ORDINALITY AS x(b, i))) WHERE report = $1 AND number = 1`, [key])
    const one = await json<ReportEditionRead>(await ada(`/v1/reports/${key}/editions/1`))
    const table = one.content.blocks.findIndex((b) => b.kind === 'table')
    expect(one.content.blocks[table]).toMatchObject({ data: 'counts', ids: ['thing', 'things'] })
    const res = await ada(`/v1/reports/${key}/editions/1/data/counts/export?table=${table}`)
    expect(res.status).toBe(200)
    expect(sheetOf(Buffer.from(await res.arrayBuffer()), 1)).toEqual([['thing', 'things'], ['a', '2'], ['b', '5']])
  })

  it('draws an edition as a page to forward, escaping everything it read', async () => {
    const res = await ada(`/v1/reports/${key}/editions/1/body`)
    expect(res.headers.get('content-type')).toContain('text/html')
    const html = await res.text()
    expect(html).toContain('<h1 style=')
    // Headed by its home, as its owner sees it.
    expect(html).toContain('>Builders</p>')
    expect(html).toContain('https://hub.example.org/reports/weekly-crew?edition=1')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('<script')
  })

  it('is read by a named reader who may not see its home: its editions as published, and nothing live', async () => {
    const entity = { blueprint: REPORT_BLUEPRINT, key }
    // Kim is in none of the crew's grants, so the report's home, and so the report, is closed to them.
    const kim = as('kim@example.org')
    await kim('/v1/whoami')
    expect((await kim(`/v1/reports/${key}`)).status).toBe(404)
    // Only who may change the report names its readers.
    const refused = await carried(bob, 'orrery_report_readers', entity, { readers: ['kim@example.org'] })
    expect(refused.state).toBe('failed')
    expect(refused.log.at(-1)?.message).toContain('Only the owner')
    expect((await report(key)).fields.readers ?? []).toEqual([])
    const named = await carried(ada, 'orrery_report_readers', entity, { readers: ['Kim@example.org'] })
    expect(named.state, named.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect((await report(key)).fields.readers).toEqual(['kim@example.org'])

    // The page: its editions, and a record cut to what they say.
    const page = await json<ReportPage>(await kim(`/v1/reports/${key}`))
    expect(page).toMatchObject({ reader: true, canChange: false, versions: [], schedules: [], editions: [{ number: 2 }, { number: 1 }] })
    expect(page.report.relations).toEqual({})
    expect(page.report.fields).toMatchObject({ owner: 'ada@example.org', editions: 2 })
    for (const hidden of ['layout', 'version', 'data_sets', 'writer', 'recipients', 'readers', 'status_reason']) expect(page.report.fields[hidden], hidden).toBeUndefined()
    const one = await json<ReportEditionRead>(await kim(`/v1/reports/${key}/editions/1`))
    expect(one.content.blocks.find((b) => b.kind === 'narrative')).toMatchObject({ text: 'The crew grew. Nothing broke.' })
    expect(Object.keys(one.data)).toEqual(expect.arrayContaining(['crew', 'counts']))
    expect((await kim(`/v1/reports/${key}/editions/1/body`)).status).toBe(200)
    expect((await kim(`/v1/reports/${key}/editions/1/data`)).status).toBe(200)

    // Nothing live: no layout version, no preview, no saved query, no record, and no entity its rows point at.
    const previewed = (await hub.db.query<{ id: string }>(`SELECT id FROM action_runs WHERE action = 'preview_report' LIMIT 1`)).rows[0]!.id
    expect((await kim(`/v1/reports/${key}/versions/1`)).status).toBe(404)
    expect((await kim(`/v1/reports/${key}/previews/${previewed}`)).status).toBe(404)
    expect((await kim(`/v1/queries/${query.id}`)).status).toBe(404)
    expect((await kim(`/v1/entities/${REPORT_BLUEPRINT}/${key}`)).status).toBe(404)
    expect((await kim(`/v1/entities/${EDITION_BLUEPRINT}/${key}%2F0001`)).status).toBe(404)
    expect((await kim('/v1/entities/crew/builders')).status).toBe(404)
    expect((await kim('/v1/actions/orrery_report_preview/run', post({ entity, inputs: {} }))).status).toBe(404)

    // It is on their Reports page, read as theirs to read alone.
    const list = await json<ReportsResponse>(await kim('/v1/reports'))
    expect(list.reports).toEqual([expect.objectContaining({ key, reader: true, yours: false, home: null, schedules: [], latest: expect.objectContaining({ number: 2 }) })])

    // A product reads it for them with a token that holds queries.read, and for someone it is not shared with, reads nothing.
    await hub.access.saveRole('portal-reports', { title: 'Portal', permissions: ['queries.read'] }, { admin: true, permissions: [] })
    const portal = (await hub.sources.issueToken('access', 'portal-reports', { role: 'portal-reports' })).token
    const forOne = (path: string) => Promise.resolve(hub.app.request(path, { headers: { authorization: `Bearer ${portal}` } }, { surface: 'machine' }))
    expect(await json<ReportPage>(await forOne(`/v1/reports/${key}?for=kim@example.org`))).toMatchObject({ reader: true, editions: [{ number: 2 }, { number: 1 }] })
    expect((await forOne(`/v1/reports/${key}/editions/1?for=kim@example.org`)).status).toBe(200)
    expect((await json<ReportsResponse>(await forOne('/v1/reports?for=kim@example.org'))).reports.map((r) => r.key)).toEqual([key])
    expect((await forOne(`/v1/reports/${key}?for=lee@example.org`)).status).toBe(404)
    expect((await forOne(`/v1/reports/${key}/editions/1?for=lee@example.org`)).status).toBe(404)
    expect((await json<ReportsResponse>(await forOne('/v1/reports?for=lee@example.org'))).reports).toEqual([])
    // One section of the newest edition, as Markdown, for a page that shows it in its own place.
    const section = await json<ReportSectionRead>(await forOne(`/v1/reports/${key}/section?name=weekly-crew&for=kim@example.org`))
    expect(section).toMatchObject({ report: { key }, edition: { number: 2 }, section: 'Weekly crew', sections: ['Weekly crew'] })
    expect(section.markdown).toContain('A note that is always here.')
    expect(section.markdown).toMatch(/- \*\*Members\*\*: \d/)
    expect(section.markdown).toContain('The crew grew. Nothing broke.')
    expect(await json<ReportSectionRead>(await forOne(`/v1/reports/${key}/section?name=Elsewhere&for=kim@example.org`))).toMatchObject({ section: 'Elsewhere', markdown: null, sections: ['Weekly crew'] })
    expect((await forOne(`/v1/reports/${key}/section?name=weekly-crew&for=lee@example.org`)).status).toBe(404)

    // Their agent reads the same: the editions alone.
    const agent = (await json<TokenIssued>(await kim('/v1/me/tokens', post({ name: 'agent' })))).token
    const tool = async (name: string, args: Record<string, unknown>) => {
      const res = await hub.app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${agent}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }, { surface: 'machine' })
      const sent = await res.text()
      const line = sent.split('\n').find((l) => l.startsWith('data:'))
      return JSON.parse((JSON.parse(line ? line.slice(5) : sent) as { result: { content: { text: string }[] } }).result.content[0]!.text) as Record<string, unknown>
    }
    const read = await tool('get_report', { report: key, layout: true })
    expect(read).toMatchObject({ report: { reader: expect.any(String), canChange: false }, edition: { number: 2 } })
    expect(read.report).not.toHaveProperty('home')
    expect(read.report).not.toHaveProperty('dataSets')
    expect(read).not.toHaveProperty('layout')
    expect(await tool('open_link', { url: `https://hub.example.org/reports/${key}?edition=1` })).toMatchObject({ edition: { number: 1 } })
    expect(await tool('list_actions', { entity: `${REPORT_BLUEPRINT}:${key}` })).toEqual([])

    // A reader who is a recipient too is sent each edition.
    expect((await carried(ada, 'report_recipients', entity, { recipients: ['eve@example.org', 'kim@example.org'] })).state).toBe('succeeded')
    expect((await carried(ada, 'publish_report', entity)).state).toBe('succeeded')
    const told = (await hub.db.query<{ detail: { to: string[]; edition: number } }>(`SELECT detail FROM changes WHERE kind = 'report.published' ORDER BY id DESC LIMIT 1`)).rows[0]!.detail
    expect(told).toMatchObject({ edition: 3, to: ['eve@example.org', 'kim@example.org'] })

    // Taken off, they read nothing of it at once.
    expect((await carried(ada, 'orrery_report_readers', entity, { readers: [] })).state).toBe('succeeded')
    expect((await kim(`/v1/reports/${key}`)).status).toBe(404)
    expect((await kim(`/v1/reports/${key}/editions/1`)).status).toBe(404)
    expect((await json<ReportsResponse>(await kim('/v1/reports'))).reports).toEqual([])
    expect((await tool('get_report', { report: key })).error).toContain('Unknown report')

    // Every change to its readers is in its history, with who made it.
    const history = (await hub.db.query<{ actor: string; at: Date; detail: Record<string, unknown> }>(`SELECT actor, at, detail FROM changes WHERE kind = 'report.changed' AND key = $1 AND detail ? 'added' ORDER BY id`, [key])).rows
    expect(history.map((h) => [h.actor, h.detail.added, h.detail.removed])).toEqual([['ada@example.org', ['kim@example.org'], []], ['ada@example.org', [], ['kim@example.org']]])
    expect(history.every((h) => h.at instanceof Date)).toBe(true)
  })

  it('is read by an audience, by everyone, and by whom its home names, each read live (ORY-2010)', async () => {
    const entity = { blueprint: REPORT_BLUEPRINT, key }
    const readersRun = (inputs: Record<string, unknown>) => ada('/v1/actions/orrery_report_readers/run', post({ entity, inputs }))
    const kim = as('kim@example.org')
    const lee = as('lee@example.org')
    const ivy = as('ivy@example.org')
    for (const who of [kim, lee, ivy]) await who('/v1/whoami')
    const policy = (await json<{ policy: Record<string, unknown> }>(await ops('/v1/posture/policy'))).policy
    const stewards = (people: string[]) => ops('/v1/posture/policy', post({ policy: { ...policy, audiences: [...((policy.audiences as unknown[]) ?? []), { id: 'stewards', title: 'Stewards', people, grants: [], audiences: [] }] }, save: true }))
    expect((await stewards(['kim@example.org'])).status).toBe(200)
    // Closed to its home, as a report about a home's own people is, so only its readers read it for being named.
    expect((await carried(ada, 'orrery_report_close', entity, { closed: true })).state).toBe('succeeded')

    // What is none of the four kinds, an audience the policy lacks, and a relation its home lacks are refused before the run.
    for (const wrong of ['not an address', 'audience:nobody', 'home:lead']) {
      const res = await readersRun({ readers: [wrong] })
      expect(res.status, wrong).toBe(400)
      expect(await json<{ input: string }>(res)).toMatchObject({ input: 'readers' })
    }

    // An audience: its people read the editions, and someone it takes in later reads them at once.
    expect((await carried(ada, 'orrery_report_readers', entity, { readers: ['audience:stewards'] })).state).toBe('succeeded')
    expect(await json<ReportPage>(await kim(`/v1/reports/${key}`))).toMatchObject({ reader: true, versions: [] })
    expect((await json<ReportsResponse>(await kim('/v1/reports'))).reports.map((r) => r.key)).toEqual([key])
    expect((await lee(`/v1/reports/${key}`)).status).toBe(404)
    expect((await stewards(['kim@example.org', 'lee@example.org'])).status).toBe(200)
    expect((await lee(`/v1/reports/${key}/editions/1`)).status).toBe(200)

    // Whom its home names by a relation: its lead reads it, and a new lead takes their place at once.
    expect((await ops('/v1/blueprints/crew', put({ title: 'Crew', fields: {}, relations: { lead: { target: 'member' } } }))).status).toBe(200)
    await machine('/v1/ingest/entities/member/ivy', put({ title: 'ivy', fields: { email: 'ivy@example.org', things: 0 }, relations: {} }))
    await machine('/v1/ingest/entities/crew/builders', put({ title: 'Builders', relations: { lead: 'bob' } }))
    await hub.deriver.backfill()
    expect((await carried(ada, 'orrery_report_readers', entity, { readers: ['home:lead'] })).state).toBe('succeeded')
    expect((await report(key)).fields.readers).toEqual(['home:lead'])
    expect(await json<ReportPage>(await bob(`/v1/reports/${key}`))).toMatchObject({ reader: true })
    expect((await kim(`/v1/reports/${key}`)).status).toBe(404)
    expect((await ivy(`/v1/reports/${key}`)).status).toBe(404)
    await machine('/v1/ingest/entities/crew/builders', put({ title: 'Builders', relations: { lead: 'ivy' } }))
    await hub.deriver.backfill()
    expect((await ivy(`/v1/reports/${key}/editions/1`)).status).toBe(200)
    expect((await bob(`/v1/reports/${key}`)).status).toBe(404)

    // Whom another entity names by a relation, for a report that covers more than its home.
    await machine('/v1/ingest/entities/member/lee', put({ title: 'lee', fields: { email: 'lee@example.org', things: 0 }, relations: {} }))
    await machine('/v1/ingest/entities/crew/painters', put({ title: 'Painters', relations: { lead: 'lee' } }))
    await hub.deriver.backfill()
    for (const wrong of ['crew:painters#nothing', 'ghost:painters#lead']) expect((await readersRun({ readers: [wrong] })).status, wrong).toBe(400)
    expect((await carried(ada, 'orrery_report_readers', entity, { readers: ['home:lead', 'crew:painters#lead'] })).state).toBe('succeeded')
    expect((await lee(`/v1/reports/${key}/editions/1`)).status).toBe(200)
    expect((await ivy(`/v1/reports/${key}/editions/1`)).status).toBe(200)
    expect((await kim(`/v1/reports/${key}`)).status).toBe(404)

    // Everyone who signs in reads its editions, and still nothing live.
    expect((await carried(ada, 'orrery_report_readers', entity, { readers: ['Everyone'] })).state).toBe('succeeded')
    expect((await report(key)).fields.readers).toEqual(['everyone'])
    for (const who of [bob, kim, lee, ivy]) expect(await json<ReportPage>(await who(`/v1/reports/${key}`))).toMatchObject({ reader: true, versions: [], schedules: [] })
    expect((await kim(`/v1/reports/${key}/versions/1`)).status).toBe(404)
    expect((await kim(`/v1/entities/${REPORT_BLUEPRINT}/${key}`)).status).toBe(404)

    // A reader of any kind who is a recipient is sent each edition.
    expect((await carried(ada, 'report_recipients', entity, { recipients: ['kim@example.org'] })).state).toBe('succeeded')
    expect((await carried(ada, 'publish_report', entity)).state).toBe('succeeded')
    const told = (await hub.db.query<{ detail: { to: string[] } }>(`SELECT detail FROM changes WHERE kind = 'report.published' ORDER BY id DESC LIMIT 1`)).rows[0]!.detail
    expect(told.to).toEqual(['kim@example.org'])

    expect((await carried(ada, 'orrery_report_readers', entity, { readers: [] })).state).toBe('succeeded')
    expect((await carried(ada, 'report_recipients', entity, { recipients: ['eve@example.org', 'kim@example.org'] })).state).toBe('succeeded')
    expect((await kim(`/v1/reports/${key}`)).status).toBe(404)
    expect((await ops('/v1/posture/policy', post({ policy, save: true }))).status).toBe(200)
    expect((await carried(ada, 'orrery_report_close', entity, { closed: false })).state).toBe('succeeded')
    await machine('/v1/ingest/entities/crew/builders', put({ title: 'Builders', relations: { lead: null } }))
    expect((await ops('/v1/blueprints/crew', put({ title: 'Crew', fields: {}, relations: {} }))).status).toBe(200)
  })

  it('is handed over only to someone who signs in and can read everything it names, and takes its schedules with it', async () => {
    const entity = { blueprint: REPORT_BLUEPRINT, key }
    const eve = as('eve@example.org')
    // Nobody the hub has not seen sign in owns a report: its data could not be read as them.
    const stranger = await ada('/v1/actions/orrery_report_hand/run', post({ entity, inputs: { owner: 'zed@example.org' } }))
    expect(stranger.status).toBe(400)
    expect(await json<{ error: string; input: string }>(stranger)).toMatchObject({ input: 'owner' })
    await eve('/v1/whoami')
    // The report reads a saved query that is its owner's alone, so the next owner could not read it.
    const unread = await carried(ada, 'orrery_report_hand', entity, { owner: 'eve@example.org' })
    expect(unread.state).toBe('failed')
    expect(unread.log.at(-1)?.message).toContain('no saved query')
    expect((await report(key)).fields.owner).toBe('ada@example.org')
    expect((await ada(`/v1/queries/${query.id}`, put({ title: 'Members', shared: true, spec: query.spec }))).status).toBe(200)
    const scheduled = await ada('/v1/schedules', post({ action: 'orrery_report_publish', title: 'Weekly', inputs: {}, target: { entity }, cadence: { every: 'week', days: ['fri'], at: '08:00', tz: 'UTC' } }))
    expect(scheduled.status, await scheduled.clone().text()).toBeLessThan(300)
    const handed = await carried(ada, 'orrery_report_hand', entity, { owner: 'eve@example.org' })
    expect(handed.state, handed.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect(handed.summary).toBe(`report ${key} belongs to eve@example.org, with 1 schedule`)
    expect((await report(key)).fields.owner).toBe('eve@example.org')
    expect((await hub.db.query<{ owner: string }>(`SELECT owner FROM action_schedules WHERE action = 'orrery_report_publish'`)).rows.map((r) => r.owner)).toEqual(['eve@example.org'])
    // Ada still owns its home, so she may still change it, and hand it back.
    expect((await carried(ada, 'orrery_report_hand', entity, { owner: 'ada@example.org' })).state).toBe('succeeded')
  })

  it('is read whole by its owner, though they are not of its home and not among its readers', async () => {
    const entity = { blueprint: REPORT_BLUEPRINT, key }
    // Bob is of no crew, so he owns no home; given the report, and then closed out of its home, only owning it lets him read it.
    expect((await carried(ada, 'orrery_report_hand', entity, { owner: 'bob@example.org' })).state).toBe('succeeded')
    expect((await ops('/v1/blueprints/crew', put({ title: 'Crew', fields: {}, relations: {}, access: { grants: [{ values: ['ada@example.org', 'eve@example.org'] }] } }))).status).toBe(200)
    await hub.access.saveRole('portal-reports', { title: 'Portal', permissions: ['queries.read'] }, { admin: true, permissions: [] })
    const portal = (await hub.sources.issueToken('access', 'portal-reports', { role: 'portal-reports' })).token
    const forOne = (path: string) => Promise.resolve(hub.app.request(path, { headers: { authorization: `Bearer ${portal}` } }, { surface: 'machine' }))
    const section = await json<ReportSectionRead>(await forOne(`/v1/reports/${key}/section?name=weekly-crew&for=bob@example.org`))
    expect(section).toMatchObject({ report: { key }, section: 'Weekly crew' })
    expect((await forOne(`/v1/reports/${key}/editions/1?for=bob@example.org`)).status).toBe(200)
    expect(await json<ReportPage>(await forOne(`/v1/reports/${key}?for=bob@example.org`))).toMatchObject({ canChange: true, versions: expect.arrayContaining([expect.objectContaining({ version: 1 })]) })
    expect((await forOne(`/v1/reports/${key}/section?name=weekly-crew&for=lee@example.org`)).status).toBe(404)
    expect((await forOne(`/v1/reports/${key}/editions/1?for=lee@example.org`)).status).toBe(404)
    // Its home opens to them again, and Ada, who owns its home, takes it back.
    expect((await ops('/v1/blueprints/crew', put({ title: 'Crew', fields: {}, relations: {}, access: { grants: [{ values: ['ada@example.org', 'bob@example.org', 'eve@example.org', 'zed@example.org'] }] } }))).status).toBe(200)
    expect((await carried(ada, 'orrery_report_hand', entity, { owner: 'ada@example.org' })).state).toBe('succeeded')
  })

  it('moves to another home it is seen through, keeping its owner, editions, and schedules', async () => {
    const entity = { blueprint: REPORT_BLUEPRINT, key }
    const eve = as('eve@example.org')
    await machine('/v1/ingest/entities/crew/painters', put({ title: 'Painters' }))
    expect((await ops('/v1/blueprints/guild', put({ title: 'Guild', fields: {}, relations: {} }))).status).toBe(200)
    await machine('/v1/ingest/entities/guild/makers', put({ title: 'Makers' }))
    await hub.deriver.backfill()
    const before = await report(key)
    const schedules = (await hub.db.query<{ id: string }>(`SELECT id FROM action_schedules WHERE action = 'orrery_report_publish'`)).rows.length
    // Bob neither owns it nor its home, so he moves it nowhere.
    expect((await carried(bob, 'orrery_report_move', entity, { home: 'crew:painters' })).state).toBe('failed')
    // A home that is not there is refused before the run is written, naming the input.
    const unknown = await ada('/v1/actions/orrery_report_move/run', post({ entity, inputs: { home: 'crew:nobody' } }))
    expect(unknown.status).toBe(400)
    expect(await json<{ input: string }>(unknown)).toMatchObject({ input: 'home' })

    const moved = await carried(ada, 'orrery_report_move', entity, { home: 'crew:painters' })
    expect(moved.state, moved.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect(moved.summary).toBe(`report ${key} is in Painters`)
    const after = await report(key)
    expect(after.relations.home_crew?.map((x) => x.key)).toEqual(['painters'])
    expect(after.fields).toMatchObject({ owner: before.fields.owner, editions: before.fields.editions, version: before.fields.version })
    expect((await hub.db.query(`SELECT id FROM action_schedules WHERE action = 'orrery_report_publish'`)).rows.length).toBe(schedules)
    expect((await hub.db.query<{ detail: { home: string; from: string } }>(`SELECT detail FROM changes WHERE kind = 'report.changed' ORDER BY id DESC LIMIT 1`)).rows[0]!.detail).toMatchObject({ home: 'crew:painters', from: 'crew:builders' })
    expect((await json<{ reports: { key: string; home?: { title: string } }[] }>(await ada('/v1/reports'))).reports.find((r) => r.key === key)?.home?.title).toBe('Painters')
    // Eve owned the old home, not the new one: she no longer changes it.
    expect((await carried(eve, 'orrery_report_move', entity, { home: 'crew:builders' })).state).toBe('failed')
    // Moving it where it is changes nothing.
    expect((await carried(ada, 'orrery_report_move', entity, { home: 'crew:painters' })).summary).toBe(`report ${key} was in Painters already`)

    // A home of another blueprint takes the place of the old one: a report has one home.
    expect((await carried(ops, 'orrery_report_move', entity, { home: 'guild:makers' })).state).toBe('succeeded')
    const guilded = await report(key)
    expect(guilded.relations.home_guild?.map((x) => x.key)).toEqual(['makers'])
    expect(guilded.relations.home_crew ?? []).toEqual([])
    expect((await carried(ops, 'orrery_report_move', entity, { home: 'crew:builders' })).state).toBe('succeeded')
    expect((await report(key)).relations.home_crew?.map((x) => x.key)).toEqual(['builders'])
  })

  it('previews with a tool\'s rows as the newest edition read them, and afresh when asked', async () => {
    const entity = { blueprint: REPORT_BLUEPRINT, key }
    const kept = await carried(ada, 'orrery_report_preview', entity)
    expect(kept.state, kept.log.map((l) => l.message).join('\n')).toBe('succeeded')
    const lines = kept.log.map((l) => l.message)
    expect(lines.some((l) => /^counts: 2 rows, as edition \d+ read them$/.test(l))).toBe(true)
    expect(lines.some((l) => /^crew: \d+ rows$/.test(l))).toBe(true)
    const fresh = await carried(ada, 'orrery_report_preview', entity, { fresh: true })
    expect(fresh.log.map((l) => l.message)).toContain('counts: 2 rows')
  })

  it('is carried again from the start, at once, when the hub carrying it stopped, and publishes one edition', async () => {
    const carrier = async (id: string) => (await hub.db.query<{ carried_by: string | null }>('SELECT carried_by FROM action_runs WHERE id = $1', [id])).rows[0]!.carried_by
    const editions = async () => (await hub.db.query('SELECT 1 FROM report_editions WHERE report = $1', [key])).rowCount
    const before = await editions()
    const asked = await json<ActionRun>(await ada('/v1/actions/publish_report/run', post({ entity: { blueprint: REPORT_BLUEPRINT, key }, inputs: {} })))
    // Its first try is under way on this hub, waiting on its tools. A hub that still runs keeps its own.
    for (let i = 0; i < 100 && !(await carrier(asked.id)); i++) await new Promise((r) => setTimeout(r, 20))
    expect(await carrier(asked.id)).toBe(hub.db.name)
    expect(await hub.actions.strays()).toBe(0)
    // The hub stops: no connection carries its name any more.
    await hub.db.query(`UPDATE action_runs SET carried_by = 'orrery-stopped' WHERE id = $1`, [asked.id])
    expect(await hub.actions.strays()).toBe(1)
    expect(await hub.actions.strays()).toBe(0)
    const run = await playedOut(asked.id)
    expect(run.state, run.log.map((l) => l.message).join('\n')).toBe('succeeded')
    expect(run.attempt).toBe(2)
    expect(run.log.map((l) => l.message)).toContain('the hub carrying it stopped before it ended; carried again from the start, try 2 of 3')
    expect(await editions()).toBe(before! + 1)
    expect((await hub.db.query('SELECT 1 FROM report_editions WHERE run = $1', [asked.id])).rowCount).toBe(1)
    expect((await hub.db.query(`SELECT 1 FROM changes WHERE kind = 'report.published' AND detail->>'run' = $1`, [asked.id])).rowCount).toBe(1)
    expect(await carrier(asked.id)).toBeNull()
  })

  it('takes up after the edition an earlier try of its run kept, and sends it once', async () => {
    const done = await carried(ada, 'publish_report', { blueprint: REPORT_BLUEPRINT, key })
    expect(done.state).toBe('succeeded')
    const editions = (await hub.db.query('SELECT 1 FROM report_editions WHERE report = $1', [key])).rowCount
    const who = hub.people().find((p) => p.name === 'ada@example.org')!
    const lines: string[] = []
    const again = await hub.reports.publish(done, false, who, { step: async () => undefined, line: async (m) => void lines.push(m) })
    expect(again.link).toBe(done.link)
    expect(lines).toContain(`edition ${(await report(key)).fields.editions} was kept by an earlier try of this run, and is not published again`)
    expect((await hub.db.query('SELECT 1 FROM report_editions WHERE report = $1', [key])).rowCount).toBe(editions)
    expect((await hub.db.query(`SELECT 1 FROM changes WHERE kind = 'report.published' AND detail->>'run' = $1`, [done.id])).rowCount).toBe(1)
  })

  it('brings its own actions, which nobody else changes or removes', async () => {
    const mine = await ops('/v1/actions/orrery_report_publish', put({ title: 'Mine', blueprint: REPORT_BLUEPRINT, inputs: {}, backend: { type: 'report', verb: 'publish' } }))
    expect(mine.status).toBe(409)
    expect((await ops('/v1/actions/orrery_report_publish', { method: 'DELETE' })).status).toBe(409)
    expect((await ops('/v1/actions/orrery_anything', put({ title: 'Mine', inputs: {}, backend: { type: 'caller' } }))).status).toBe(409)
  })

  it('keeps nothing of its editions once it is removed', async () => {
    expect((await carried(ada, 'remove_report', { blueprint: REPORT_BLUEPRINT, key })).state).toBe('succeeded')
    expect((await report(key)).state).toBe('deleted')
    expect((await hub.db.query(`SELECT 1 FROM entities WHERE blueprint = $1 AND state <> 'deleted'`, [EDITION_BLUEPRINT])).rowCount).toBe(0)
    expect((await hub.db.query('SELECT 1 FROM report_editions')).rowCount).toBe(0)
    expect((await ada(`/v1/reports/${key}`)).status).toBe(404)
  })
})
