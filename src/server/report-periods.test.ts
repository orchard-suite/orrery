import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ReportEditionRead, ReportPage, ReportSectionRead, ReportsResponse, QueryResult, SavedQuery } from '../shared/api.ts'
import { standing } from '../shared/editions.ts'
import { REPORT_BLUEPRINT, isFinished, type ActionRun } from '../shared/model.ts'
import { dayOf } from '../shared/day.ts'
import { lastClosed, periodOf, periodWords, previousPeriod } from '../shared/period.ts'
import { draftOf, parseLayout, printLayout, type EditionBlock } from '../shared/report.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let pusher = ''
let reportKey = ''
let layoutText = ''

const ops = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'ops@example.org', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const machine = (path: string, init: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}`, ...init.headers } }, { surface: 'machine' }))
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T

/** Asks for a report run as the owner and waits for it to end. */
async function run(action: string, inputs: Record<string, unknown> = {}, key = reportKey): Promise<ActionRun> {
  const res = await ops(`/v1/actions/${action}/run`, post({ entity: { blueprint: REPORT_BLUEPRINT, key }, inputs }))
  expect(res.status, await res.clone().text()).toBeLessThan(300)
  const asked = await json<ActionRun>(res)
  for (let i = 0; i < 200; i++) {
    const r = (await hub.actions.getRun(asked.id))!
    if (isFinished(r.state)) return r
    await new Promise((done) => setTimeout(done, 20))
  }
  throw new Error(`run ${asked.id} did not end`)
}

const statOf = (blocks: EditionBlock[], name: string) => blocks.flatMap((b) => (b.kind === 'stats' ? b.items : [])).find((i) => i.name === name)
const tableOf = (blocks: EditionBlock[]) => blocks.find((b): b is Extract<EditionBlock, { kind: 'table' }> => b.kind === 'table')!

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.org' }), 'test', { reset: true })
  await hub.sources.save('estate', { title: 'Estate', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '3m' })
  pusher = (await hub.sources.issueToken('source', 'estate', { source: 'estate' })).token
  expect((await ops('/v1/blueprints/crew', put({ title: 'Crew', fields: {}, relations: {} }))).status).toBe(200)
  expect((await ops('/v1/blueprints/member', put({ title: 'Member', fields: { things: { type: 'number' } }, relations: {} }))).status).toBe(200)
  await machine('/v1/ingest/entities/crew/builders', put({ title: 'Builders' }))
  // Today ada holds 10 and eve 20; cy came after the months below.
  for (const [who, things] of [['ada', 10], ['eve', 20], ['cy', 1]] as const) await machine(`/v1/ingest/entities/member/${who}`, put({ title: who, fields: { things } }))
  // What they held in March and April, pushed afterwards from a source's own records. Eve's March count was never kept.
  const backfill = await machine('/v1/ingest/history', post({
    observations: [
      { blueprint: 'member', key: 'ada', at: '2026-03-10T12:00:00Z', title: 'ada', fields: { things: 3 } },
      { blueprint: 'member', key: 'eve', at: '2026-03-12T12:00:00Z', title: 'eve' },
      { blueprint: 'member', key: 'ada', at: '2026-04-10T12:00:00Z', fields: { things: 5 } },
      { blueprint: 'member', key: 'eve', at: '2026-04-10T12:00:00Z', fields: { things: 6 } },
    ],
  }))
  expect(backfill.status, await backfill.clone().text()).toBe(200)
  await hub.deriver.backfill()
  await ops('/v1/whoami')
  const members = await json<SavedQuery>(await ops('/v1/queries', post({ title: 'Members', spec: { sources: [{ blueprint: 'member', clauses: [] }], columns: ['title', 'things'], view: { sort: [{ column: 'title', dir: 'asc' }] } } })))
  // A query that names the period reads the catalog as it is, with the period filled in.
  const named = await json<SavedQuery>(await ops('/v1/queries', post({ title: 'Named', spec: { sources: [{ blueprint: 'member', clauses: [] }], columns: ['title', '$period'] } })))
  const layout = `---
covers: month
data:
  members: { query: ${members.id} }
  named: { query: ${named.id} }
---

# Monthly crew

\`\`\`stats
data: members
items:
  - { name: members, title: Members, of: count }
  - { name: total, title: Things, of: sum, column: things }
\`\`\`

\`\`\`table
data: members
limit: 10
\`\`\`

\`\`\`table
data: named
limit: 10
\`\`\`
`
  layoutText = layout
  const made = await ops('/v1/actions/orrery_report_new/run', post({ inputs: { title: 'Monthly crew', home: 'crew:builders', layout, recipients: [] } }))
  expect(made.status, await made.clone().text()).toBeLessThan(300)
  for (let i = 0; i < 100 && !reportKey; i++) {
    const listed = (await hub.reader.list({ blueprint: REPORT_BLUEPRINT })).entities
    reportKey = listed[0]?.key ?? ''
    if (!reportKey) await new Promise((done) => setTimeout(done, 20))
  }
  expect(reportKey).not.toBe('')
})

afterAll(async () => {
  await hub.close()
})

describe('a layout that covers a period', () => {
  it('takes a day, a week, a month, or a quarter, or a number of days, and nothing else', () => {
    const front = (covers: string) => parseLayout(`---\ncovers: ${covers}\ndata:\n  d: { query: q1 }\n---\n# Title\n\n\`\`\`table\ndata: d\n\`\`\`\n`)
    expect(front('quarter').layout?.covers).toBe('quarter')
    expect(front('day').layout?.covers).toBe('day')
    expect(front('30').layout?.covers).toBe(30)
    expect(front('year').issues[0]?.message).toContain('day, week, month, quarter')
  })

  it('carries the earliest known state back unless it says carry: false', () => {
    const front = (more: string) => parseLayout(`---\ncovers: month\n${more}data:\n  d: { query: q1 }\n---\n# Title\n\n\`\`\`table\ndata: d\n\`\`\`\n`)
    expect(front('').layout?.carry).toBeUndefined()
    expect(front('carry: true\n').layout?.carry).toBeUndefined()
    const off = front('carry: false\n').layout!
    expect(off.carry).toBe(false)
    expect(printLayout(draftOf(off))).toContain('carry: false')
    expect(front('carry: maybe\n').issues[0]?.message).toContain('carry is true or false')
  })
})

describe('publishing a period', () => {
  it('reads every query as the catalog stood at the period\'s end, and names the edition by the period', async () => {
    const done = await run('orrery_report_publish', { period: '2026-03' })
    expect(done.state, done.log.join('\n')).toBe('succeeded')
    const read = await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/periods/2026-03`))
    expect(read.content).toMatchObject({ period: '2026-03', revision: 1, covers: 'month' })
    // Ada and eve stood in March, ada with 3. Eve's March count was never kept, so the earliest the hub knew of it, April's 6, is carried back; nothing says when cy began, so cy's 1 is too.
    expect(statOf(read.content.blocks, 'members')?.value).toBe(3)
    expect(statOf(read.content.blocks, 'total')?.value).toBe(10)
    expect(tableOf(read.content.blocks).rows.map((r) => r[0])).toEqual(['ada', 'cy', 'eve'])
  })

  it('marks what the hub never kept, and what it carried back, as an estimate, on the block and on its rows', async () => {
    const read = await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/periods/2026-03`))
    const table = tableOf(read.content.blocks)
    expect(table.estimated).toContain('Estimated')
    expect(table.estimated).toContain('carried back')
    // Cy's row and eve's count rest on what was carried back: both are marked; ada's backfill is a measure.
    expect(table.marked).toEqual([1, 2])
  })

  it('fills the period into a query that names it, reading the catalog as it is', async () => {
    const read = await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/periods/2026-03`))
    const named = read.content.blocks.filter((b) => b.kind === 'table')[1] as Extract<EditionBlock, { kind: 'table' }>
    expect(named.rows.map((r) => r[0]).sort()).toEqual(['ada', 'cy', 'eve'])
    expect(new Set(named.rows.map((r) => r[1]))).toEqual(new Set(['2026-03']))
  })

  it('keeps an older revision when a period is published again, and shows the newest', async () => {
    expect((await run('orrery_report_publish', { period: '2026-03' })).state).toBe('succeeded')
    const page = await json<ReportPage>(await ops(`/v1/reports/${reportKey}`))
    const march = page.editions.filter((e) => e.period === '2026-03')
    expect(march.map((e) => [e.revision, !!e.replaced])).toEqual([[2, false], [1, true]])
    const newest = await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/periods/2026-03`))
    expect(newest).toMatchObject({ number: march[0]!.number, content: { revision: 2 } })
  })

  it('compares a period with the newest revision of the one before it', async () => {
    expect((await run('orrery_report_publish', { period: '2026-04' })).state).toBe('succeeded')
    const april = await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/periods/2026-04`))
    expect(statOf(april.content.blocks, 'total')).toMatchObject({ value: 12, was: 10 })
    // It names the edition its changes are against: March's newest revision, not the last one published.
    const page = await json<ReportPage>(await ops(`/v1/reports/${reportKey}`))
    expect(april.content.before).toEqual({ number: page.editions.find((e) => e.period === '2026-03' && !e.replaced)!.number, period: '2026-03', revision: 2 })
    // April's history is whole for the people a source backfilled; cy's is still carried back.
    expect(tableOf(april.content.blocks).marked).toEqual([1])
  })

  it('publishes the period that last closed when none is named', async () => {
    expect((await run('orrery_report_publish')).state).toBe('succeeded')
    const page = await json<ReportPage>(await ops(`/v1/reports/${reportKey}`))
    const zone = (await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/editions/${page.editions[0]!.number}`))).content.zone ?? 'UTC'
    expect(page.editions[0]!.period).toBe(lastClosed('month', new Date(), zone).key)
  })

  it('publishes the period under way when asked for current, so far, each time its next revision', async () => {
    const first = await run('orrery_report_publish', { period: 'current' })
    expect(first.state, JSON.stringify(first.log)).toBe('succeeded')
    const zone = (await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/editions/${(await json<ReportPage>(await ops(`/v1/reports/${reportKey}`))).editions[0]!.number}`))).content.zone ?? 'UTC'
    const now = periodOf('month', new Date(first.createdAt), zone).key
    expect(JSON.stringify(first.log)).toContain('not yet over')
    expect((await run('orrery_report_publish', { period: 'current' })).state).toBe('succeeded')
    const page = await json<ReportPage>(await ops(`/v1/reports/${reportKey}`))
    expect(page.editions.filter((e) => e.period === now).map((e) => [e.revision, !!e.replaced])).toEqual([[2, false], [1, true]])
    const read = await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/periods/${now}`))
    // The month so far reads the catalog as it is: today ada holds 10, eve 20, and cy 1.
    expect(statOf(read.content.blocks, 'total')?.value).toBe(31)
  })

  it('refuses current on a layout that covers no kind of period', async () => {
    const days = layoutText.replace('covers: month\n', 'covers: 7\n')
    expect((await run('orrery_report_edit', { layout: days })).state).toBe('succeeded')
    const res = await ops('/v1/actions/orrery_report_publish/run', post({ entity: { blueprint: REPORT_BLUEPRINT, key: reportKey }, inputs: { period: 'current' } }))
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('covers no kind of period')
    expect((await run('orrery_report_edit', { layout: layoutText })).state).toBe('succeeded')
  })

  it('refuses a period that names none, and answers a period with no edition as not found', async () => {
    const res = await ops('/v1/actions/orrery_report_publish/run', post({ entity: { blueprint: REPORT_BLUEPRINT, key: reportKey }, inputs: { period: '2026-13' } }))
    expect(res.status).toBe(400)
    expect((await ops(`/v1/reports/${reportKey}/periods/2025-01`)).status).toBe(404)
  })

  it('stands on the newest period when a past one is published late, and lists the late one in its place', async () => {
    const before = await json<ReportPage>(await ops(`/v1/reports/${reportKey}`))
    const zone = (await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/editions/${before.editions[0]!.number}`))).content.zone ?? 'UTC'
    const now = periodOf('month', new Date(), zone)
    const late = previousPeriod(previousPeriod(now, zone), zone).key
    const record = (await hub.reader.get({ blueprint: REPORT_BLUEPRINT, key: reportKey }))!
    expect(before.editions[0]!.period).toBe(now.key)
    expect(before.editions.some((e) => e.period === late)).toBe(false)
    const published = await run('orrery_report_publish', { period: late })
    expect(published.state, JSON.stringify(published.log)).toBe('succeeded')
    const page = await json<ReportPage>(await ops(`/v1/reports/${reportKey}`))
    const kept = page.editions.find((e) => e.period === late)!
    // The late period took the highest number, and still the page, its list line, and every read stand on the newest period.
    expect(kept.number).toBe(Math.max(...page.editions.map((e) => e.number)))
    expect(standing(page.editions)?.period).toBe(now.key)
    expect(page.editions[0]!.period).toBe(now.key)
    const listed = (await json<ReportsResponse>(await ops('/v1/reports'))).reports.find((r) => r.key === reportKey)!
    expect(listed.latest).toMatchObject({ period: now.key })
    const section = await json<ReportSectionRead>(await ops(`/v1/reports/${reportKey}/section?name=Monthly%20crew`))
    expect(section.edition.period).toBe(now.key)
    // The report's own record still says what its newest period says.
    const after = (await hub.reader.get({ blueprint: REPORT_BLUEPRINT, key: reportKey }))!
    expect(after.fields.summary).toEqual(record.fields.summary)
    // Every period in its place, newest first, each period's older revisions under it.
    const periods = [...new Set(page.editions.map((e) => e.period))]
    expect(periods).toEqual([...periods].sort().reverse())
    expect(page.editions.findIndex((e) => e.period === late)).toBeGreaterThan(page.editions.findLastIndex((e) => e.period === previousPeriod(now, zone).key))
    // Its numbers compare with the period before it, which no edition covers: each is new, and it names no edition before.
    const read = await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/periods/${late}`))
    expect(read.content.before).toBeUndefined()
    expect(statOf(read.content.blocks, 'total')?.was).toBeNull()
    // It is sent as the period it covers, as every publish is (ORY-6001), and says which.
    const told = await hub.db.query<{ detail: { period?: string; periodWords?: string } }>(`SELECT detail FROM changes WHERE kind = 'report.published' AND detail->>'run' = $1`, [published.id])
    expect(told.rows[0]?.detail).toMatchObject({ period: late, periodWords: periodWords(late) })
  })

  it('reads only what the history kept when the layout says carry: false', async () => {
    const strict = layoutText.replace('covers: month\n', 'covers: month\ncarry: false\n')
    expect((await run('orrery_report_edit', { layout: strict })).state).toBe('succeeded')
    expect((await run('orrery_report_publish', { period: '2026-03' })).state).toBe('succeeded')
    const read = await json<ReportEditionRead>(await ops(`/v1/reports/${reportKey}/periods/2026-03`))
    // Cy did not exist as far as the history can tell, and eve's count is unknown: her row alone is marked.
    expect(statOf(read.content.blocks, 'members')?.value).toBe(2)
    expect(statOf(read.content.blocks, 'total')?.value).toBe(3)
    expect(tableOf(read.content.blocks).rows.map((r) => r[0])).toEqual(['ada', 'eve'])
    expect(tableOf(read.content.blocks).marked).toEqual([1])
    expect(tableOf(read.content.blocks).estimated).not.toContain('carried back')
  })
})

describe('a daily report', () => {
  const ZONE = 'America/Chicago'
  let daily = ''
  let dayQuery = ''
  const DAY = 86_400_000
  // On the report's clock: one visit the day before, one today, and one the day before that.
  const today = dayOf(new Date(), ZONE).startedAt.getTime()
  const yesterday = dayOf(new Date(today - 1), ZONE).startedAt.getTime()
  const before = dayOf(new Date(yesterday - 1), ZONE).startedAt.getTime()

  beforeAll(async () => {
    await hub.preferences.set('ops@example.org', 'timeZone', ZONE)
    expect((await ops('/v1/blueprints/visit', put({ title: 'Visit', fields: { at: { type: 'datetime' } }, relations: {} }))).status).toBe(200)
    for (const [key, at] of [['before', before + DAY / 2], ['yesterday', yesterday + DAY / 2], ['today', today + 60_000]] as const) await machine(`/v1/ingest/entities/visit/${key}`, put({ title: key, fields: { at: new Date(at).toISOString() } }))
    await hub.deriver.backfill()
    const period = await json<SavedQuery>(await ops('/v1/queries', post({ title: 'The day', spec: { sources: [{ blueprint: 'visit', clauses: [{ field: 'at', op: 'gte', value: '@periodStart' }, { field: 'at', op: 'lt', value: '@periodEnd' }] }], columns: ['title', 'at'] } })))
    dayQuery = period.id
    const named = await json<SavedQuery>(await ops('/v1/queries', post({ title: 'Yesterday', spec: { sources: [{ blueprint: 'visit', clauses: [{ field: 'at', op: 'gte', value: '@yesterday' }, { field: 'at', op: 'lt', value: '@today' }] }], columns: ['title', 'at'] } })))
    const layout = `---\ncovers: day\ndata:\n  day: { query: ${period.id} }\n  named: { query: ${named.id} }\n---\n\n# Daily visits\n\n\`\`\`table\ndata: day\nlimit: 10\n\`\`\`\n\n\`\`\`table\ndata: named\nlimit: 10\n\`\`\`\n`
    const made = await ops('/v1/actions/orrery_report_new/run', post({ inputs: { title: 'Daily visits', home: 'crew:builders', layout, recipients: [] } }))
    expect(made.status, await made.clone().text()).toBeLessThan(300)
    for (let i = 0; i < 100 && !daily; i++) {
      const listed = (await hub.reader.list({ blueprint: REPORT_BLUEPRINT })).entities.filter((e) => e.title === 'Daily visits')
      daily = listed[0]?.key ?? ''
      if (!daily) await new Promise((done) => setTimeout(done, 20))
    }
    expect(daily).not.toBe('')
  })

  const tables = (blocks: EditionBlock[]) => blocks.filter((b): b is Extract<EditionBlock, { kind: 'table' }> => b.kind === 'table').map((t) => t.rows.map((r) => r[0]))

  it('previews and publishes the day before, named by its date, with its day and the day names filled in on its clock', async () => {
    const key = dayOf(new Date(yesterday + DAY / 2), ZONE).date
    expect((await run('orrery_report_preview', {}, daily)).state).toBe('succeeded')
    const done = await run('orrery_report_publish', {}, daily)
    expect(done.state, done.log.join('\n')).toBe('succeeded')
    const read = await json<ReportEditionRead>(await ops(`/v1/reports/${daily}/periods/${key}`))
    expect(read.content).toMatchObject({ period: key, covers: 'day', zone: ZONE })
    expect(tables(read.content.blocks)).toEqual([['yesterday'], ['yesterday']])
  })

  it('refuses a query that names the period, run without one, in place of an empty answer, and reads the period it is given', async () => {
    const bare = await ops(`/v1/queries/${dayQuery}/run`)
    expect(bare.status).toBe(400)
    expect(((await bare.json()) as { error: string }).error).toContain("report's period")
    const key = dayOf(new Date(yesterday + DAY / 2), ZONE).date
    const read = await json<QueryResult>(await ops(`/v1/queries/${dayQuery}/run?period=${key}`))
    expect(read.rows.map((r) => r.values[0])).toEqual(['yesterday'])
  })

  it('publishes a day named for it, midnight to midnight', async () => {
    const key = dayOf(new Date(before + DAY / 2), ZONE).date
    expect((await run('orrery_report_publish', { period: key }, daily)).state).toBe('succeeded')
    const read = await json<ReportEditionRead>(await ops(`/v1/reports/${daily}/periods/${key}`))
    expect(tables(read.content.blocks)[0]).toEqual(['before'])
  })
})
