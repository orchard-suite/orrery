import { describe, expect, it } from 'vitest'
import type { ReportEditionLine, ReportEditionRead, ReportLine, ReportSchedule } from '../shared/api.ts'
import { parseLayout, draftOf, type EditionContent, type EditionStat } from '../shared/report.ts'
import { blockLine, blockSources, briefOf, byWhen, compareEditions, editionBefore, editionName, editionOfPeriod, freeName, headlineBlocks, levelOf, movedByReport, newsOf, niceTicks, movedMost, nextOf, periodShort, periodSpan, rhythmOf, ribbonRows, rowNumbers, trendsOf, untilWords, withoutData } from './report.ts'

const edition = (number: number, open: number | null, rows: unknown[][]): ReportEditionRead => ({
  content: { title: 'R', number, publishedAt: `2026-11-0${number}T12:00:00Z`, blocks: [{ kind: 'stats', items: [{ name: 'open', title: 'Open', value: open, was: null, better: 'down' }] }] },
  data: { teams: { columns: [{ id: 'team', title: 'Team' }, { id: 'open', title: 'Open' }], rows, total: rows.length, truncated: false } },
})

describe('a report page', () => {
  it('draws each headline number across the editions, oldest first, leaving out an edition that does not hold it', () => {
    const editions: ReportEditionLine[] = [{ number: 3, publishedAt: '2026-11-03T00:00:00Z', summary: '', headline: { open: 2 } }, { number: 2, publishedAt: '2026-11-02T00:00:00Z', summary: '', headline: {} }, { number: 1, publishedAt: '2026-11-01T00:00:00Z', summary: '', headline: { open: 5 } }]
    expect(trendsOf([{ name: 'open', title: 'Open', unit: '%' }, { name: 'gone', title: 'Gone' }], editions)).toEqual([{ stat: { name: 'open', title: 'Open', unit: '%' }, trend: { points: [{ at: '2026-11-01T00:00:00Z', value: 5 }, { at: '2026-11-03T00:00:00Z', value: 2 }], unit: '%' } }])
  })

  it('lays two editions side by side, the older first, with how each number moved', () => {
    const c = compareEditions(edition(4, 3, [['a', 3]]), edition(2, 5, [['a', 4], ['b', 1]]))
    expect(c).toMatchObject({ older: 'Edition 2', newer: 'Edition 4', stats: [{ name: 'open', older: 5, newer: 3, change: { text: '▼ 2 · better', tone: 'good' } }] })
    expect(c.data).toEqual([{ name: 'teams', columns: ['Team', 'Open'], older: { rows: [['a', '4'], ['b', '1']], total: 2 }, newer: { rows: [['a', '3']], total: 1 } }])
  })

  it('says how a percent, an hours number, and a count moved between two editions, a percent in points', () => {
    const of = (number: number, busy: number, hours: number, jobs: number): ReportEditionRead => ({ ...edition(number, null, []), content: { title: 'R', number, publishedAt: `2026-11-0${number}T12:00:00Z`, blocks: [{ kind: 'stats', items: [
      { name: 'busy', title: 'Busy', value: busy, was: null, unit: '%', decimals: 1, better: 'up' },
      { name: 'hours', title: 'Hours', value: hours, was: null, unit: 'h' },
      { name: 'jobs', title: 'Jobs', value: jobs, was: null },
    ] }] } })
    const c = compareEditions(of(2, 74.3, 213, 42), of(1, 74.5, 200, 45))
    expect(c.stats.map((s) => s.change?.text)).toEqual(['▼ 0.2 pt · worse', '▲ 13 h', '▼ 3'])
  })

  it('names an edition by its period, stands a period for its newest revision, and places a late revision in its period', () => {
    expect(editionName({ number: 7, period: '2026-03', revision: 2 })).toBe('March 2026, revision 2')
    expect(editionName({ number: 7, period: '2026-Q1' })).toBe('Q1 2026')
    expect(editionName({ number: 7 })).toBe('Edition 7')
    const editions: ReportEditionLine[] = [
      { number: 3, publishedAt: '2026-05-02T00:00:00Z', summary: '', headline: { open: 9 }, period: '2026-03', revision: 2 },
      { number: 2, publishedAt: '2026-05-01T00:00:00Z', summary: '', headline: { open: 4 }, period: '2026-04', revision: 1 },
      { number: 1, publishedAt: '2026-04-01T00:00:00Z', summary: '', headline: { open: 7 }, period: '2026-03', revision: 1, replaced: true },
    ]
    expect(editionOfPeriod(editions, '2026-03')).toBe(3)
    expect(editionOfPeriod(editions, '2026-02')).toBeNull()
    // March's second revision is drawn before April, and its first is not drawn at all.
    expect(trendsOf([{ name: 'open', title: 'Open' }], editions)[0]!.trend.points.map((p) => p.value)).toEqual([9, 4])
    const period = (number: number, key: string, open: number) => ({ ...edition(number, open, []), content: { ...edition(number, open, []).content, period: key } })
    expect(compareEditions(period(5, '2026-04', 4), period(6, '2026-03', 9))).toMatchObject({ older: 'March 2026', newer: 'April 2026', stats: [{ older: 9, newer: 4 }] })
  })

  it('says the numbers moved since the period before, not since the edition published before', () => {
    // Week 50, then week 49, then week 48 published late: 48 took the highest number.
    const line = (number: number, period: string, revision = 1, replaced = false): ReportEditionLine => ({ number, publishedAt: `2026-12-1${number}T00:00:00Z`, summary: '', headline: {}, period, revision, ...(replaced ? { replaced: true as const } : {}) })
    const editions = [line(4, '2026-W48'), line(3, '2026-W50', 2), line(2, '2026-W49'), line(1, '2026-W50', 1, true)]
    // An edition names what it was compared with as it was published.
    expect(editionBefore(editions, { number: 3, period: '2026-W50', before: { number: 2, period: '2026-W49' } })?.number).toBe(2)
    // One kept before it said so is read against the period before, which stands however late it came.
    expect(editionBefore(editions, { number: 2, period: '2026-W49' })?.number).toBe(4)
    expect(editionBefore(editions, { number: 4, period: '2026-W48' })).toBeNull()
    // Where no edition covers a period, the one before is the next older.
    const plain: ReportEditionLine[] = [3, 2, 1].map((number) => ({ number, publishedAt: '2026-12-01T00:00:00Z', summary: '', headline: {} }))
    expect(editionBefore(plain, { number: 3 })?.number).toBe(2)
    expect(editionBefore(plain, { number: 1 })).toBeNull()
  })
})

describe('the reports list', () => {
  const schedule = (state: 'active' | 'awaiting' | 'paused', when: string) => ({ id: when, title: when, when, rhythm: 'weekly' as const, state, nextAt: null, owner: 'a@example.org' })

  it('says when a report publishes next: its live schedule first, then what it waits for', () => {
    expect(nextOf({ schedules: [] })).toBe('No schedule')
    expect(nextOf({ schedules: [schedule('paused', 'Mondays'), schedule('active', 'Fridays at 8:00 AM')] })).toBe('Fridays at 8:00 AM')
    expect(nextOf({ schedules: [schedule('awaiting', 'Daily')] })).toBe('Daily, waiting for approval')
    expect(nextOf({ schedules: [schedule('paused', 'Mondays')] })).toBe('Mondays, paused')
  })

  it('draws a status the lamp has no level for as grey', () => {
    expect([levelOf('green'), levelOf('red'), levelOf('who knows')]).toEqual(['green', 'red', 'grey'])
  })
})

describe('the report form', () => {
  const draft = draftOf(parseLayout('---\nwriter: w\ndata:\n  cost: { query: q1 }\n  runs: { query: q2 }\n---\n# Week\n```stats\ndata: cost\n```\n```chart\ndata: runs\ntitle: By night\nx: night\ny: passed\n```\n```narrative\ndata: [cost, runs]\ninstruction: Say it.\n```\n```narrative\ndata: cost\ninstruction: Only cost.\n```').layout!)

  it('names a new data set from its query, never one the draft holds', () => {
    expect(freeName('Cost by team', [])).toBe('cost_by_team')
    expect(freeName('Cost by team', ['cost_by_team', 'cost_by_team_2'])).toBe('cost_by_team_3')
    expect(freeName('2026 runs', [])).toBe('n_2026_runs')
  })

  it('takes a data set away with every block that read only it, and leaves a summary that reads another', () => {
    const left = withoutData(draft, 'cost')
    expect(Object.keys(left.data)).toEqual(['runs'])
    expect(left.blocks.map((b) => b.kind)).toEqual(['heading', 'chart', 'narrative'])
    expect(left.blocks[2]).toMatchObject({ data: ['runs'] })
  })

  it('takes out a stats item with the data set it counts, and keeps the block while an item counts another', () => {
    const draft = draftOf(parseLayout('---\ndata:\n  a: { query: q1 }\n  b: { query: q2 }\n---\n```stats\ndata: a\nitems:\n  - { name: x, of: count }\n  - { name: y, data: b, of: count }\n```\n```stats\nitems:\n  - { name: z, data: a, of: count }\n```').layout!)
    const left = withoutData(draft, 'a')
    expect(left.blocks).toEqual([{ kind: 'stats', items: [{ name: 'y', data: 'b', of: 'count' }] }])
    expect(withoutData(draft, 'b').blocks).toEqual([{ kind: 'stats', data: 'a', items: [{ name: 'x', of: 'count' }] }, { kind: 'stats', items: [{ name: 'z', data: 'a', of: 'count' }] }])
  })

  it('says each block in a line, for the outline on a report\'s record', () => {
    const { layout } = parseLayout('---\nwriter: w\ndata:\n  cost: { query: q1 }\n---\n```stats\ndata: cost\n```\n```chart\ndata: cost\ntitle: By team\n```\n```table\ndata: cost\nlimit: 5\n```\n```narrative\ndata: cost\ninstruction: Say   what\n  changed.\n```')
    expect(layout!.blocks.map((b) => blockLine(b))).toEqual([
      { kind: 'Numbers', says: 'what cost adds up' },
      { kind: 'Chart', says: 'By team: as cost shows it' },
      { kind: 'Table', says: 'cost, 5 rows' },
      { kind: 'Written', says: 'Say what changed.' },
    ])
  })
})

describe('the library of reports', () => {
  const line = (key: string, publishedAt: string | null, stats: EditionStat[] = [], rhythms: ReportSchedule['rhythm'][] = []): ReportLine => ({
    key,
    title: key,
    owner: 'a@example.org',
    home: null,
    yours: true,
    status: 'green',
    statusReason: null,
    editions: publishedAt ? 1 : 0,
    latest: publishedAt ? { number: 1, publishedAt, summary: 'It went well.', stats } : null,
    schedules: rhythms.map((rhythm, i) => ({ id: String(i), title: key, when: rhythm, rhythm, state: 'active', nextAt: null, owner: 'a@example.org' })),
  })
  const stat = (name: string, value: number, was: number, better?: 'up' | 'down'): EditionStat => ({ name, title: name, value, was, ...(better ? { better } : {}) })

  it('names a period in a word or two, and the days it covers', () => {
    expect([periodShort('2026-W50'), periodShort('2026-12'), periodShort('2026-12-07'), periodShort('2026-Q4')]).toEqual(['W50', 'Dec', 'Dec 7', 'Q4'])
    expect(periodSpan('2026-W50')).toBe('Dec 7 to 13')
    expect(periodSpan('2026-W49')).toBe('Nov 30 to Dec 6')
    expect(periodSpan('2026-12-07')).toBe('')
  })

  it('shelves a report by the most often any live schedule fires it, else on demand', () => {
    expect(rhythmOf(line('a', null, [], ['monthly', 'weekly']))).toBe('weekly')
    expect(rhythmOf(line('a', null, [], ['daily']))).toBe('daily')
    expect(rhythmOf(line('a', null))).toBe('demand')
  })

  it('puts what moved the wrong way first, the furthest first, and leaves out what says no better way', () => {
    const moved = movedMost([line('a', '2026-12-18T12:00:00Z', [stat('small', 11, 10, 'down'), stat('far', 30, 10, 'down'), stat('good', 20, 10, 'up'), stat('plain', 5, 1)])])
    expect(moved.map((m) => [m.stat.name, m.change.tone])).toEqual([['far', 'bad'], ['small', 'bad'], ['good', 'good']])
  })

  it('puts what moved in an edition published since a moment first on each side', () => {
    const moved = movedMost([line('old', '2026-12-10T12:00:00Z', [stat('far', 30, 10, 'down')]), line('new', '2026-12-18T12:00:00Z', [stat('near', 11, 10, 'down')])], new Date('2026-12-18T06:00:00Z'))
    expect(moved.map((m) => m.stat.name)).toEqual(['near', 'far'])
  })

  it('lays the moved numbers under their reports, a report where its furthest number stands', () => {
    const groups = movedByReport(movedMost([line('a', '2026-12-18T12:00:00Z', [stat('a1', 11, 10, 'down')]), line('b', '2026-12-18T12:00:00Z', [stat('b1', 30, 10, 'down'), stat('b2', 12, 10, 'down')])]))
    expect(groups.map((g) => [g.report.key, g.moved.map((m) => m.stat.name)])).toEqual([['b', ['b1', 'b2']], ['a', ['a1']]])
  })

  it('shows on a row the numbers that moved the wrong way first, then the rest in order', () => {
    const stats = [stat('calls', 100, 90, 'up'), stat('small', 11, 10, 'down'), stat('wait', 5, 5), stat('far', 30, 10, 'down')]
    expect(rowNumbers(stats, 3).map((s) => s.name)).toEqual(['far', 'small', 'calls'])
  })

  it('groups the published reports by today, this week, and earlier, newest first', () => {
    const now = new Date(2026, 11, 18, 15)
    const groups = byWhen([line('old', new Date(2026, 11, 1).toISOString()), line('mon', new Date(2026, 11, 14, 9).toISOString()), line('today', new Date(2026, 11, 18, 8).toISOString()), line('never', null)], now)
    expect(groups.map((g) => [g.name, g.reports.map((r) => r.key)])).toEqual([['Today', ['today']], ['This week', ['mon']], ['Earlier', ['old']]])
  })

  it('reads which data set each block of an edition shows, only where the layout still lines up with it', () => {
    const layout = parseLayout('---\ndata:\n  calls: { query: q1 }\n  rows: { query: q2 }\n---\n# Week\n```stats\ndata: calls\nitems: [{ name: n, of: count }]\n```\n```chart\ndata: rows\n```').layout
    const content: EditionContent = { title: 'T', number: 1, publishedAt: '2026-12-18T12:00:00Z', blocks: [{ kind: 'heading', level: 1, text: 'Week' }, { kind: 'stats', items: [] }, { kind: 'table', columns: [], rows: [], total: 0, data: 'rows' }] }
    expect([...blockSources(content, layout).entries()]).toEqual([[1, { data: 'calls', query: 'q1' }], [2, { data: 'rows', query: 'q2' }]])
    expect([...blockSources(content, null).entries()]).toEqual([[2, { data: 'rows', query: null }]])
  })
})

describe('a value axis', () => {
  it('marks round values that reach past the top, each saying exactly where it stands', () => {
    expect(niceTicks(0, 3)).toEqual([0, 1, 2, 3])
    expect(niceTicks(0, 56)).toEqual([0, 20, 40, 60])
    expect(niceTicks(0, 0.7)).toEqual([0, 0.5, 1])
  })
})

describe('untilWords', () => {
  it('says the wait in whole words', () => {
    const now = Date.parse('2026-12-18T12:00:00Z')
    expect(untilWords('2026-12-21T13:30:00Z', now)).toBe('in 3 days')
    // Two firings on one day say the same, however their hours round.
    expect(untilWords('2026-12-21T11:00:00Z', Date.parse('2026-12-18T23:30:00Z'))).toBe(untilWords('2026-12-21T12:30:00Z', Date.parse('2026-12-18T23:30:00Z')))
    expect(untilWords('2026-12-18T17:00:00Z', now)).toBe('in 5 hours')
    expect(untilWords('2026-12-18T12:01:00Z', now)).toBe('in 1 minute')
    expect(untilWords('2026-12-18T11:00:00Z', now)).toBe('now')
  })
})

describe('briefOf', () => {
  const stat = (name: string, value: number, was: number | null, better?: 'up' | 'down') => ({ name, title: name[0]!.toUpperCase() + name.slice(1), value, was, ...(better ? { better } : {}) })
  const text = (parts: ReturnType<typeof briefOf>) => parts?.map((p) => (typeof p === 'string' ? p : `[${p.title}]`)).join('')
  it('says a percent moved in points, and hours and a count in their own units', () => {
    const busy = { name: 'busy', title: 'Busy', value: 74.3, was: 74.5, unit: '%', decimals: 1, better: 'up' as const }
    const idle = { name: 'idle', title: 'Idle', value: 17, was: 15.6, unit: '%', decimals: 1, better: 'down' as const }
    const hours = { name: 'hours', title: 'Hours', value: 213, was: 200, unit: 'h' }
    expect(text(briefOf([busy, idle, hours, stat('jobs', 42, 45)], 'October'))).toBe('Since October, [Idle] rose 1.4 pt and [Busy] fell 0.2 pt, the wrong way. [Hours] rose 13 h and [Jobs] fell 3.')
  })

  it('never says a number rose or fell by nothing, its change read from a column with words or a move too small to show', () => {
    const evidence = { name: 'evidence', title: 'Evidence', value: 61.2, was: 61.2, unit: '%', decimals: 1, change: { by: -0.001, words: 'since yesterday' } }
    const unread = { name: 'unread', title: 'Not read yet', value: 4, was: 4, change: { by: 0, words: 'since yesterday' } }
    const tiny = { name: 'tiny', title: 'Tiny', value: 10.004, was: 10.001 }
    expect(text(briefOf([evidence, unread, tiny], 'yesterday'))).toBe('Since yesterday, no number moved.')
    expect(text(briefOf([evidence, unread, stat('jobs', 42, 45)], 'yesterday'))).toBe('Since yesterday, [Jobs] fell 3.')
  })

  it('says the wrong way first, then the right way, then what only moved', () => {
    expect(text(briefOf([stat('calls', 1307, 1245), stat('answered', 1210, 1167, 'up'), stat('missed', 97, 78, 'down'), stat('wait', 57, 68, 'down')], 'Week 49'))).toBe(
      'Since Week 49, [Missed] rose 19 to 97, the wrong way. [Answered] and [Wait] moved the right way. [Calls] rose 62.',
    )
  })
  it('names the wrong way furthest first, as the band does', () => {
    expect(text(briefOf([stat('a', 11, 10, 'down'), stat('b', 4, 2, 'down')], 'May'))).toBe('Since May, [B] rose 2 and [A] rose 1, the wrong way.')
  })
  it('lists several numbers that moved the wrong way', () => {
    expect(text(briefOf([stat('a', 3, 1, 'down'), stat('b', 3, 1, 'down'), stat('c', 3, 1, 'down')], 'May'))).toBe('Since May, [A] rose 2 and [B] rose 2, the wrong way, and so did one more.')
  })
  it('says nothing moved, and nothing at all with no edition before', () => {
    expect(text(briefOf([stat('a', 3, 3)], 'May'))).toBe('Since May, no number moved.')
    expect(briefOf([stat('a', 3, null)], 'May')).toBeNull()
  })
})

describe('newsOf', () => {
  const stat = (value: number, was: number | null, better?: 'up' | 'down') => ({ name: 'n', title: 'N', value, was, ...(better ? { better } : {}) })
  const latest = (stats: ReturnType<typeof stat>[]) => ({ number: 2, publishedAt: '2026-12-18T12:00:00Z', stats }) as unknown as ReportLine['latest']
  it('counts what moved the wrong way, and says so when nothing did', () => {
    expect(newsOf(latest([stat(3, 1, 'down'), stat(3, 1, 'down'), stat(1, 3, 'down')]))).toBe('2 moved the wrong way')
    expect(newsOf(latest([stat(3, 1, 'down')]))).toBe('one moved the wrong way')
    expect(newsOf(latest([stat(1, 3, 'down'), stat(5, 1)]))).toBe('nothing moved the wrong way')
  })
  it('names a first edition, and says nothing of prose', () => {
    expect(newsOf(latest([stat(3, null)]))).toBe('its first numbers')
    expect(newsOf(latest([]))).toBeNull()
    expect(newsOf(null)).toBeNull()
  })
})

describe('the headline numbers', () => {
  const stats = (name: string): EditionContent['blocks'][number] => ({ kind: 'stats', items: [{ name, title: name, value: 1, was: null }] })
  const heading = (text: string, level: 1 | 2 = 2): EditionContent['blocks'][number] => ({ kind: 'heading', text, level })

  it('are the stats blocks before the first heading, past the title that opens the edition', () => {
    expect([...headlineBlocks([heading('Pulse', 1), stats('a'), stats('b'), heading('Teams'), stats('c')])]).toEqual([1, 2])
    expect([...headlineBlocks([stats('a'), { kind: 'text', text: 'Calm week.' }, stats('b'), heading('Teams'), stats('c')])]).toEqual([0, 2])
  })

  it('leave a stats block under a later heading, or one that drew nothing, where it stands', () => {
    expect([...headlineBlocks([{ kind: 'text', text: 'Hello' }, heading('Teams'), stats('c')])]).toEqual([])
    expect([...headlineBlocks([{ kind: 'stats', items: [], gap: 'no rows' }, heading('Teams')])]).toEqual([])
  })
})

describe('the ribbon of headline numbers', () => {
  it('stands each stats block it lifts in a row of its own', () => {
    const at = (block: number, name: string) => ({ block, name })
    expect(ribbonRows([at(0, 'a'), at(0, 'b'), at(0, 'c'), at(2, 'd'), at(2, 'e'), at(2, 'f')]).map((r) => r.map((h) => h.name))).toEqual([['a', 'b', 'c'], ['d', 'e', 'f']])
    expect(ribbonRows([at(1, 'a'), at(1, 'b'), at(1, 'c'), at(1, 'd'), at(1, 'e'), at(1, 'f')])).toHaveLength(1)
  })
})
