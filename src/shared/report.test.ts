import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildContent, cellOf, timeText, withTableSources, changeOf, draftOf, leadOf, signedOf, formatNumber, gap, headlineOf, iconsOf, parseLayout, printLayout, sectionOf, tableOf, toneOf, writerData, WRITER_DATA_MAX, type DataSet, type EditionBlock } from './report.ts'
import { axisLabels, coversOf, drawEdition, drawMarkdown, endLabelsAt, GRID_OPEN_MAX, GRID_OPEN_MIN, GRID_ROWS_WHOLE, GRID_WANT_MAX, gridWidth, headChars, headWidth, labelledPoints, numberWidth, periodHead, whenOf } from './report-draw.ts'

const front = '---\nwriter: write_prose\ndata:\n  runs: { query: q1 }\n  flaky: { tool: flaky_tests, entity: repo:api, inputs: { days: 7 }, behind: q2 }\n---\n'

describe('a layout', () => {
  it('reads front matter, headings, paragraphs, and each kind of block, with the line each starts on', () => {
    const { layout, issues } = parseLayout(`${front}# Tests\n\nHow the week went.\nTwo lines.\n\n\`\`\`stats\ndata: runs\nitems:\n  - { name: passed, title: Passed, of: sum, column: passed, better: up }\n  - { name: runs, of: count }\n\`\`\`\n\`\`\`chart\ntype: trend\ndata: runs\nx: day\ny: [passed, failed]\n\`\`\`\n\`\`\`table\ndata: flaky\nlimit: 5\n\`\`\`\n\`\`\`narrative\ndata: [runs, flaky]\ninstruction: Say what changed.\n\`\`\`\n`)
    expect(issues).toEqual([])
    expect(layout!.writer).toBe('write_prose')
    expect(layout!.data).toEqual({ runs: { query: 'q1' }, flaky: { tool: 'flaky_tests', entity: 'repo:api', inputs: { days: 7 }, behind: 'q2' } })
    expect(layout!.blocks.map((b) => [b.kind, b.line])).toEqual([['heading', 7], ['text', 9], ['stats', 12], ['chart', 18], ['table', 24], ['narrative', 28]])
    expect(layout!.blocks[3]).toMatchObject({ type: 'trend', x: 'day', y: ['passed', 'failed'] })
  })

  it('names every problem in one pass, each with its line, and never passes over an unknown name', () => {
    const { layout, issues } = parseLayout(`---\ndata:\n  runs: { query: q1, tool: t }\n  Bad: { query: q2 }\n---\n\`\`\`stats\ndata: runs\ncolour: red\nitems:\n  - { name: x, of: median }\n\`\`\`\n\`\`\`chart\ntype: pie\ndata: gone\nx: a\ny: b\n\`\`\`\n\`\`\`narrative\ndata: runs\ninstruction: hi\n\`\`\`\n\`\`\`\n\`\`\`\n`)
    expect(layout).toBeNull()
    const said = issues.map((i) => `${i.line}: ${i.message}`)
    expect(said).toEqual(expect.arrayContaining([
      '1: a narrative block needs a writer: name the runner tool that writes prose in the front matter, as writer',
      '3: data set "runs" names one query or one tool',
      '4: data set "Bad": a name is lowercase letters, digits, and _',
      '8: stats block: unknown "colour"; it takes data, title, items',
      '10: stats item 1: of is one of count, sum, avg, min, max, first, last',
      '13: chart block: type is one of trend, bars, delta',
      '22: a block names its kind after the fence: stats, chart, flow, table, scorecard, narrative',
    ]))
  })

  it('reads up to 24 data sets, and names one more', () => {
    const sets = (n: number) => `---\ndata:\n${Array.from({ length: n }, (_, i) => `  s${i}: { query: q${i} }\n`).join('')}---\n\`\`\`table\ndata: s0\n\`\`\`\n`
    expect(parseLayout(sets(24)).issues).toEqual([])
    expect(parseLayout(sets(25)).issues.map((i) => i.message)).toContain('a report reads at most 24 data sets')
  })

  it('refuses a stat named twice, a block of nothing, and a block left open', () => {
    expect(parseLayout('```stats\ndata: a\nitems: [{ name: n, of: count }, { name: n, of: count }]\n```').issues.map((i) => i.message)).toContain('stat "n" is named twice: once on line 1')
    expect(parseLayout('# Only a heading').issues.map((i) => i.message)).toEqual(['a layout holds at least one block: stats, chart, flow, table, scorecard, narrative'])
    expect(parseLayout('```table\ndata: a').issues.map((i) => i.message)).toContain('the block opened here is never closed with ```')
  })
})

describe('a layout a form writes', () => {
  it('reads back as the same layout', () => {
    const text = `${front}# Tests\n\nHow the week went.\n\n\`\`\`stats\ndata: runs\nitems:\n  - { name: passed, title: Passed, of: sum, column: passed, better: up, unit: "%" }\n\`\`\`\n\`\`\`stats\ndata: flaky\n\`\`\`\n\`\`\`chart\ndata: runs\n\`\`\`\n\`\`\`chart\ntype: trend\ndata: runs\ntitle: By day\nx: day\ny: [passed, failed]\n\`\`\`\n\`\`\`table\ndata: flaky\ncolumns: [a, b]\nlimit: 5\n\`\`\`\n\`\`\`narrative\ndata: [runs, flaky]\ninstruction: "Say what changed: briefly."\n\`\`\`\n`
    const first = parseLayout(text)
    expect(first.issues).toEqual([])
    const again = parseLayout(printLayout(draftOf(first.layout!)))
    expect(again.issues).toEqual([])
    expect(draftOf(again.layout!)).toEqual(draftOf(first.layout!))
  })

  it('refuses two stats blocks that both show what one data set brings', () => {
    expect(parseLayout('---\ndata:\n  a: { query: q }\n---\n```stats\ndata: a\n```\n```stats\ndata: a\n```').issues.map((i) => i.message)).toContain('two stats blocks show the numbers of data set "a": the other is on line 5')
  })
})

const set = (columns: string[], rows: unknown[][]): DataSet => ({ columns: columns.map((id) => ({ id, title: id })), rows, total: rows.length, truncated: false })

describe('an edition', () => {
  const { layout } = parseLayout(`---\nwriter: w\ndata:\n  teams: { query: q }\n---\n\`\`\`stats\ndata: teams\nitems:\n  - { name: open, title: Open, of: sum, column: open, better: down }\n  - { name: teams, of: count }\n\`\`\`\n\`\`\`chart\ntype: delta\ndata: teams\nx: team\ny: open\n\`\`\`\n\`\`\`table\ndata: teams\ncolumns: [team, missing]\n\`\`\`\n\`\`\`narrative\ndata: teams\ninstruction: Say it.\n\`\`\`\n`)
  const now = { teams: set(['team', 'open'], [['a', 3], ['b', '5'], ['c', null]]) }
  const before = { headline: { open: 10, teams: 3 }, data: { teams: set(['team', 'open'], [['a', 4], ['b', 6]]) } }

  it('takes every number from its data, and what changed from the edition before', () => {
    const content = buildContent(layout!, now, new Map([[3, { text: 'All good.' }]]), before, { title: 'T', number: 2, publishedAt: '2026-11-18T12:00:00Z' })
    expect(headlineOf(content.blocks)).toEqual({ open: 8, teams: 3 })
    expect(content.blocks[0]).toMatchObject({ items: [{ value: 8, was: 10 }, { value: 3, was: 3 }] })
    expect(content.blocks[1]).toMatchObject({ series: [{ points: [{ label: 'a', value: 3, was: 4 }, { label: 'b', value: 5, was: 6 }, { label: 'c', value: null, was: null }] }] })
    expect(content.blocks[2]).toMatchObject({ gap: 'no column "missing"', rows: [] })
    expect(content.blocks[3]).toEqual({ kind: 'narrative', text: 'All good.' })
  })

  it('says why a block holds nothing, and never draws a gap as a number', () => {
    const content = buildContent(layout!, { teams: gap('the query is gone') }, new Map([[3, { gap: 'the writer failed' }]]), null, { title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z' })
    expect(content.blocks[0]).toMatchObject({ gap: 'the query is gone', items: [{ value: null }, { value: null }] })
    expect(content.blocks[3]).toMatchObject({ text: null, gap: 'the writer failed' })
    expect(drawEdition(content, 'web')).toContain('–')
  })

  it('reads a good change as good only when the stat says which way is better', () => {
    expect(changeOf({ value: 8, was: 10, better: 'down' })).toEqual({ text: '▼ 2 · better', tone: 'good' })
    expect(changeOf({ value: 8, was: 10 })).toEqual({ text: '▼ 2', tone: 'flat' })
    expect(changeOf({ value: 8, was: null })).toBeNull()
  })

  it('says a change of a percent in points, and of any other number in its own unit, on the tile and in the mail', () => {
    // A share that went from 74.5% to 74.3% fell 0.2 points, not 0.2% of itself.
    expect(changeOf({ value: 74.3, was: 74.5, unit: '%', decimals: 1, better: 'up' })).toEqual({ text: '▼ 0.2 pt · worse', tone: 'bad' })
    expect(changeOf({ value: 17, was: 15.6, unit: '%', decimals: 1 })).toEqual({ text: '▲ 1.4 pt', tone: 'flat' })
    expect(changeOf({ value: 213, was: 200, unit: 'h' })).toEqual({ text: '▲ 13 h', tone: 'flat' })
    expect(changeOf({ value: 42, was: 45, better: 'down' })).toEqual({ text: '▼ 3 · better', tone: 'good' })
    const content = { title: 'Crew fit', number: 2, publishedAt: '2026-11-30T12:00:00Z', blocks: [{ kind: 'stats' as const, items: [
      { name: 'busy', title: 'Busy', value: 74.3, was: 74.5, unit: '%', decimals: 1, better: 'up' as const },
      { name: 'hours', title: 'Hours', value: 213, was: 200, unit: 'h' },
      { name: 'jobs', title: 'Jobs', value: 42, was: 45 },
    ] }] }
    for (const drawn of [drawEdition(content, 'web'), drawEdition(content, 'email', 'https://hub.example.org/x'), drawMarkdown(content.blocks)]) {
      expect(drawn).not.toMatch(/0\.2%/)
      expect(drawn).toContain('▼ 0.2 pt')
      expect(drawn).toContain('▲ 13 h')
      expect(drawn).toContain('▼ 3')
    }
  })

  it('reads a change from the values as they are shown', () => {
    expect(changeOf({ value: 56.6, was: 55.4, decimals: 0, better: 'down' })).toEqual({ text: '▲ 2 · worse', tone: 'bad' })
    expect(changeOf({ value: 56.4, was: 56.2, decimals: 0 })).toEqual({ text: 'no change', tone: 'flat' })
    expect(formatNumber(1234.567, undefined, '%')).toBe('1,234.57%')
    expect(formatNumber(97, 1)).toBe('97.0')
  })
})

describe('a block that says nothing of its own', () => {
  const { layout } = parseLayout('---\ndata:\n  cost: { query: q }\n  plain: { query: p }\n---\n```stats\ndata: cost\n```\n```stats\ndata: plain\n```\n```chart\ndata: cost\n```\n```chart\ndata: plain\n```')
  const cost: DataSet = { ...set(['program', 'rows', 'cost_sum'], [['a', 2, 30], ['b', 1, 12]]), shape: { totals: [{ name: 'cost', title: 'Cost', value: 42 }], chart: { x: 'program', y: ['cost_sum'] } } }
  const plain = set(['name', 'note', 'n'], [['x', 'hi', 1], ['y', 'yo', 4]])

  it('shows what its data set brings: a query\'s totals and chart, else its row count and its first number column', () => {
    const content = buildContent(layout!, { cost, plain }, new Map(), { headline: { cost_cost: 40 }, data: {} }, { title: 'T', number: 2, publishedAt: '2026-11-18T12:00:00Z' })
    expect(content.blocks[0]).toMatchObject({ items: [{ name: 'cost_cost', title: 'Cost', value: 42, was: 40 }] })
    expect(content.blocks[1]).toMatchObject({ items: [{ name: 'plain_rows', title: 'Rows', value: 2 }] })
    expect(content.blocks[2]).toMatchObject({ type: 'bars', x: 'program', series: [{ name: 'cost_sum', points: [{ label: 'a', value: 30 }, { label: 'b', value: 12 }] }] })
    expect(content.blocks[3]).toMatchObject({ type: 'bars', x: 'name', series: [{ name: 'n', points: [{ label: 'x', value: 1 }, { label: 'y', value: 4 }] }] })
  })

  it('says so when its data set holds no number to draw', () => {
    const content = buildContent(layout!, { cost, plain: set(['a', 'b'], [['x', 'y']]) }, new Map(), null, { title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z' })
    expect(content.blocks[3]).toMatchObject({ series: [], gap: 'no number column to draw' })
  })
})

describe('written prose', () => {
  const written = (text: string) => ({ title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z', blocks: [{ kind: 'narrative' as const, text }] })

  it('draws the little Markdown a writer may use, in both profiles', () => {
    const text = '## What happened\n\nTwo **pipelines** failed, see [the runs](https://ci.example.org/runs).\n\n- `ui` lost 3 nights\n- api held\n\n| pipeline | nights |\n| --- | --- |\n| ui | 3 |'
    for (const profile of ['web', 'email'] as const) {
      const html = drawEdition(written(text), profile)
      expect(html).toMatch(/<h4[^>]*>What happened<\/h4>/)
      expect(html).toContain('<strong>pipelines</strong>')
      expect(html).toMatch(/<a href="https:\/\/ci\.example\.org\/runs"[^>]*>the runs<\/a>/)
      expect(html).toMatch(/<li[^>]*><code>ui<\/code> lost 3 nights<\/li>/)
      expect(html).toMatch(/<th[^>]*>pipeline<\/th>/)
      expect(html).toMatch(/<td[^>]*>3<\/td>/)
    }
  })

  it('escapes what a writer wrote, and links only to an http address', () => {
    const html = drawEdition(written('<img src=x onerror=1> [x](javascript:alert(1)) **<b>**'), 'web')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href="javascript')
    expect(html).toContain('<strong>&lt;b&gt;</strong>')
  })
})

describe('what a tool answers', () => {
  it('reads a list of objects, or named columns and rows, and says why anything else is no table', () => {
    expect(tableOf('[{"a":1},{"a":2,"b":"x"}]')).toMatchObject({ columns: [{ id: 'a' }, { id: 'b' }], rows: [[1, null], [2, 'x']], total: 2 })
    expect(tableOf('{"columns":["a"],"rows":[[1],[2]]}')).toMatchObject({ rows: [[1], [2]] })
    expect(tableOf('nope').error).toBe('the tool did not answer with JSON')
    expect(tableOf('{"a":1}').error).toBe('the tool answered JSON that is not a list of rows')
  })

  it('gives a writer no more data than it can take, the headline numbers first', () => {
    const big = set(['text'], Array.from({ length: 2000 }, (_, i) => [`row ${i} ${'x'.repeat(200)}`]))
    const text = writerData(['big'], { big }, { n: 1 })
    expect(text.length).toBeLessThanOrEqual(WRITER_DATA_MAX)
    expect(JSON.parse(text)).toMatchObject({ headline: { n: 1 }, data: { big: { total: 2000 } } })
  })

  it('gives a writer every column by its id, though several share a title', () => {
    const bugs: DataSet = {
      columns: [{ id: 'app', title: 'App' }, { id: 'testing_not_recorded', title: 'Not recorded' }, { id: 'category_not_recorded', title: 'Not recorded' }, { id: 'env_prod', title: 'Production' }],
      rows: [['shop', 4, 0, 2]],
      total: 1,
      truncated: false,
    }
    const given = JSON.parse(writerData(['bugs'], { bugs }, {})) as { data: { bugs: { columns: { id: string; title: string }[]; rows: Record<string, unknown>[] } } }
    expect(given.data.bugs.rows).toEqual([{ app: 'shop', testing_not_recorded: 4, category_not_recorded: 0, env_prod: 2 }])
    expect(given.data.bugs.columns).toEqual(bugs.columns.map(({ id, title }) => ({ id, title })))
  })

  it("gives a writer each moment and the period as a reader says them on the report's clock, weekday first", () => {
    const runs: DataSet = { columns: [{ id: 'at', title: 'Asked at', time: true }, { id: 'day', title: 'Day', time: true }, { id: 'n', title: 'N' }], rows: [['2026-12-22T02:39:08.074Z', '2026-12-21', 3], [null, null, 1]], total: 2, truncated: false }
    const period = { kind: 'day' as const, key: '2026-12-21', start: new Date('2026-12-21T06:00:00Z'), end: new Date('2026-12-22T06:00:00Z') }
    const given = JSON.parse(writerData(['runs'], { runs }, {}, { zone: 'America/Chicago', period }))
    expect(given.period).toEqual({ name: 'December 21, 2026', from: 'Mon, Dec 21, 2026, 12:00 AM CST', until: 'Tue, Dec 22, 2026, 12:00 AM CST' })
    expect(given.data.runs.rows).toEqual([{ at: 'Mon, Dec 21, 2026, 8:39 PM CST', day: 'Mon, Dec 21, 2026', n: 3 }, { at: null, day: null, n: 1 }])
    expect(JSON.parse(writerData(['runs'], { runs }, {})).period).toBeUndefined()
  })

  it('refuses a tool that names one column id twice, and keeps a title shared', () => {
    expect(tableOf(JSON.stringify({ columns: ['a', 'a'], rows: [[1, 2]] })).error).toContain('named column "a" twice')
    expect(tableOf(JSON.stringify({ columns: [{ id: 'a', title: 'Other' }, { id: 'b', title: 'Other' }], rows: [[1, 2]] })).columns.map((c) => c.title)).toEqual(['Other', 'Other'])
  })
})

describe('drawing an edition', () => {
  const content = buildContent(parseLayout('---\ndata:\n  d: { query: q }\n---\n# <b>Head</b>\n```table\ndata: d\n```\n```chart\ntype: trend\ndata: d\nx: day\ny: n\n```').layout!, { d: set(['day', 'n'], [['<script>', 1], ['mon', 2]]) }, new Map(), null, { title: 'R & D', number: 1, publishedAt: '2026-11-18T12:00:00Z' })

  it('escapes everything a data set or a heading holds', () => {
    for (const profile of ['web', 'email'] as const) {
      const html = drawEdition(content, profile, 'https://hub.example.org/reports/r?edition=1')
      expect(html).not.toContain('<script>')
      expect(html).not.toContain('<b>Head')
      expect(html).toContain('&lt;script&gt;')
    }
  })

  it('names what each table shows, and offers its download only where it is given an address for one', () => {
    expect(content.blocks[1]).toMatchObject({ kind: 'table', data: 'd', ids: ['day', 'n'] })
    const at = (block: number, data: string) => `https://hub.example.org/v1/reports/r/editions/1/data/${data}/export?table=${block}`
    const web = drawEdition(content, 'web', undefined, at)
    expect(web).toContain('<a class="rp-download" href="https://hub.example.org/v1/reports/r/editions/1/data/d/export?table=1" download')
    expect(web).toContain('Download as Excel</a>')
    expect(drawEdition(content, 'web')).not.toContain('rp-download')
    const mail = drawEdition(content, 'email', 'https://hub.example.org/x', at)
    expect(mail).toContain('href="https://hub.example.org/v1/reports/r/editions/1/data/d/export?table=1"')
    expect(mail).not.toContain('<svg')
    expect(mail).not.toContain('class=')
    expect(drawEdition(content, 'email', 'https://hub.example.org/x')).not.toContain('Download as Excel')
  })

  it('names what an older edition\'s tables show from the layout it was drawn from, and only that layout', () => {
    const old: typeof content = { ...content, blocks: content.blocks.map((b) => (b.kind === 'table' ? { ...b, data: undefined, ids: undefined } : b)) }
    const layout = parseLayout('---\ndata:\n  d: { query: q }\n---\n# <b>Head</b>\n```table\ndata: d\ncolumns: [n]\n```\n```chart\ntype: trend\ndata: d\nx: day\ny: n\n```').layout!
    expect(withTableSources(old, layout, { d: set(['day', 'n'], []) }).blocks[1]).toMatchObject({ data: 'd', ids: ['n'] })
    const other = parseLayout('---\ndata:\n  d: { query: q }\n---\n```table\ndata: d\n```').layout!
    expect(withTableSources(old, other, { d: set(['day', 'n'], []) })).toBe(old)
  })

  it('draws the web with theme tokens, and the mail with inline styles and no picture', () => {
    const web = drawEdition(content, 'web')
    expect(web).toContain('<svg class="rp-chart"')
    expect(web).not.toMatch(/#[0-9a-f]{6}/i)
    const mail = drawEdition(content, 'email', 'https://hub.example.org/x')
    expect(mail).not.toContain('<svg')
    expect(mail).not.toContain('class=')
    expect(mail).toContain('<title>R &amp; D</title>')
  })
})

describe('health', () => {
  const head = { title: 'Weekly', number: 3, publishedAt: '2026-11-19T14:00:00Z', home: 'Quality <team>', zone: 'America/Chicago' }
  const text = '---\ndata:\n  p: { query: q }\n---\n```stats\ndata: p\nitems:\n  - { name: rate, of: avg, column: rate, good: 95, bad: 90 }\n  - { name: lost, of: sum, column: lost, good: 0, bad: 2 }\n  - { name: n, of: count }\n  - { name: most, of: max, column: rate }\n  - { name: least, of: min, column: rate }\n```\n```table\ndata: p\ncolumns: [name, rate]\nhealth:\n  rate: { good: 95, bad: 90 }\n```\n```scorecard\ndata: p\ntitle: Pipelines\nhealth:\n  rate: { good: 95, bad: 90 }\n  lost: { good: 0, bad: 2 }\ntrend: { columns: [w1, w2], title: Two weeks, good: 80, bad: 50 }\n```\n```chart\ntype: trend\ndata: p\nx: name\ny: rate\n```\n```chart\ntype: bars\ndata: p\nx: name\ny: lost\n```'
  const rows = set(['name', 'rate', 'lost', 'w1', 'w2'], [['api', 100, 0, 100, 60], ['ui', 92, 1, 40, 0], ['<b>', 84, 3, 90, 85]])
  const read = parseLayout(text)
  const content = buildContent(read.layout!, { p: rows }, new Map(), null, head)

  it('judges a number by two marks, higher or lower as they say, and never one that is missing', () => {
    expect([96, 95, 94, 90, 89].map((v) => toneOf(v, { good: 95, bad: 90 }))).toEqual(['good', 'good', 'warn', 'warn', 'bad'])
    expect([0, 1, 2, 3].map((v) => toneOf(v, { good: 0, bad: 2 }))).toEqual(['good', 'warn', 'warn', 'bad'])
    expect(toneOf(null, { good: 1, bad: 0 })).toBeNull()
  })

  it('is read from a layout and written back the same, and a wrong mark is named', () => {
    expect(read.issues).toEqual([])
    expect(draftOf(parseLayout(printLayout(draftOf(read.layout!))).layout!)).toEqual(draftOf(read.layout!))
    const said = parseLayout('---\ndata:\n  p: { query: q }\n---\n```table\ndata: p\nhealth:\n  rate: { good: 5, bad: 5 }\n```\n```scorecard\ndata: p\ntrend: { title: x }\n```\n```stats\ndata: p\nitems:\n  - { name: n, of: count, good: 1 }\n```').issues.map((i) => i.message)
    expect(said).toEqual(['table block: health of "rate": good and bad differ; higher is better where good is the larger', 'scorecard block: trend: columns is a list of number columns, oldest first', 'stats item 1: good and bad are two numbers, set together'])
  })

  it('marks each judged number, and a scorecard row by the worst of its own', () => {
    expect(content.blocks[0]).toMatchObject({ items: [{ name: 'rate', value: 92, tone: 'warn' }, { name: 'lost', value: 4, tone: 'bad' }, { name: 'n' }, { name: 'most' }, { name: 'least' }] })
    expect(content.blocks[1]).toMatchObject({ tones: [[null, 'good'], [null, 'warn'], [null, 'bad']] })
    expect(content.blocks[2]).toMatchObject({ label: 'name', columns: ['rate', 'lost'], trend: 'Two weeks', rows: [{ label: 'api', tone: 'good', trend: [{ value: 100, tone: 'good' }, { value: 60, tone: 'warn' }] }, { label: 'ui', tone: 'warn' }, { label: '<b>', tone: 'bad', cells: [{ text: '84', tone: 'bad' }, { text: '3', tone: 'bad' }] }] })
    const unshown = buildContent(parseLayout('---\ndata:\n  p: { query: q }\n---\n```table\ndata: p\ncolumns: [name]\nhealth:\n  rate: { good: 95, bad: 90 }\n```').layout!, { p: rows }, new Map(), null, head)
    expect(unshown.blocks[0]).toMatchObject({ gap: 'health names "rate", a column it does not show', rows: [] })
  })

  it('is drawn as a shape with a name, never as colour alone, in both profiles', () => {
    const web = drawEdition(content, 'web')
    expect(web).toContain('<span class="rp-mark rp-tone-bad" role="img" aria-label="Off track" title="Off track">■</span>')
    expect(web).toContain('rp-stat rp-stat-warn')
    expect(web).not.toMatch(/#[0-9a-f]{6}/i)
    expect(web).not.toContain('<b>')
    const mail = drawEdition(content, 'email')
    expect(mail).toContain('<span title="Watch" style="color:#9a6700">◆</span>')
    expect(mail).not.toContain('<b>')
    expect(mail).not.toContain('class=')
  })

  it('heads a mail with the home and the date in the edition\'s own time zone', () => {
    expect(whenOf(head)).toBe('Thursday, November 19, 2026 at 8:00 AM CST')
    expect(whenOf({ publishedAt: head.publishedAt, zone: 'Nowhere/Land' })).toContain('UTC')
    const mail = drawEdition(content, 'email')
    expect(mail).toContain('Quality &lt;team&gt;</p>')
    expect(mail).toContain('Edition 3 · Thursday, November 19, 2026 at 8:00 AM CST')
  })

  it('lays a mail\'s tiles in equal rows, draws a trend over a range that shows its move, and no bar for nothing', () => {
    const mail = drawEdition(content, 'email')
    // Five tiles: three and two, the short row filled out.
    const tiles = mail.slice(mail.indexOf('table-layout:fixed;width:100%'), mail.indexOf('</table>', mail.indexOf('table-layout:fixed;width:100%')))
    expect(tiles.split('<tr>').length - 1).toBe(2)
    expect(tiles).toContain('<td></td>')
    // The trend is the page's picture, carried with the mail, and said in words to a reader who sees none.
    expect(mail).toMatch(/<img src="data:image\/svg\+xml;charset=utf-8,[^"]+" width="600" height="250" alt="[^"]+"/)
    expect(mail).not.toContain('Columns start at')
    // The lost bars: api lost none, and draws none.
    expect(mail).toContain('<td width="100%" style="padding:2px 0"></td>')
  })
})

describe('a report as a letter', () => {
  const head = { title: 'Weekly', number: 3, publishedAt: '2026-11-19T14:00:00Z', zone: 'America/Chicago' }
  const text = '---\nwriter: w\ncovers: 30\ndata:\n  p: { tool: t }\n---\n```narrative\ndata: p\ninstruction: Say it.\n```\n```scorecard\ndata: p\nlabel: name\ncolumns: [passed, rate]\nhealth:\n  pct: { good: 80, bad: 50 }\ntrend: { columns: [w1, w2], good: 80, bad: 50 }\n```\n```narrative\nrest: true\n```\n[Open the dashboard](https://hub.example.org/q)\n\nSee [the board](https://hub.example.org/b) <b>now</b>.'
  const rows = tableOf(JSON.stringify({ columns: ['name', { id: 'passed', title: 'Releases passed' }, { id: 'rate', title: 'Tests passing', unit: '%', decimals: 1 }, 'pct', 'w1', 'w2'], rows: [['ui', '0 of 8', 35.1, 0, 0, 0], ['api', '7 of 7', 100, 100, 100, null]] }))
  const read = parseLayout(text)
  const content = buildContent(read.layout!, { p: rows }, new Map([[0, { text: 'Worse this week.\n\n## Lost nights\n\nEight were lost.' }]]), null, head)

  it('reads a tool\'s own column titles, units, and places, and says each number so', () => {
    expect(rows.columns[2]).toEqual({ id: 'rate', title: 'Tests passing', unit: '%', decimals: 1 })
    expect(cellOf(100, rows.columns[2])).toBe('100.0%')
    expect(cellOf(35.123, rows.columns[0])).toBe('35.12')
    const card = content.blocks[1]!
    expect(card.kind === 'scorecard' && [card.columns, card.rows[0]!.cells.map((c) => c.text)]).toEqual([['Releases passed', 'Tests passing'], ['0 of 8', '35.1%']])
  })

  it('writes a word unit after a space and keeps a symbol joined, in a table, a tile, the page, and the mail', () => {
    const ages = tableOf(JSON.stringify({ columns: ['app', { id: 'age', title: 'Age', unit: 'days' }, { id: 'rate', title: 'Rate', unit: '%' }], rows: [['ui', 1141, 96]] }))
    expect([cellOf(1141, ages.columns[1]), cellOf(96, ages.columns[2]), formatNumber(3, undefined, 'ms')]).toEqual(['1,141 days', '96%', '3 ms'])
    const shown = parseLayout('---\ndata:\n  a: { tool: t }\n---\n```stats\ndata: a\nitems:\n  - { name: age, of: max, column: age, unit: days }\n  - { name: rate, of: max, column: rate, unit: "%" }\n```\n```table\ndata: a\n```')
    const built = buildContent(shown.layout!, { a: ages }, new Map(), null, head)
    for (const profile of ['web', 'email'] as const) {
      const html = drawEdition(built, profile)
      expect(html).toContain('1,141 days')
      expect(html).toContain('96%')
      expect(html).not.toContain('1,141days')
    }
  })

  it('marks a scorecard row by a column it judges and does not show', () => {
    const card = content.blocks[1]!
    expect(card.kind === 'scorecard' && card.rows.map((r) => [r.tone, r.cells.some((c) => c.tone)])).toEqual([['bad', false], ['good', false]])
    const none = buildContent(parseLayout(text.replace('pct:', 'nope:')).layout!, { p: rows }, new Map(), null, head).blocks[1]!
    expect(none.kind === 'scorecard' && none.gap).toBe('no column "nope"')
  })

  it('stands a narrative\'s first paragraph as the lead where a block goes on from it', () => {
    expect(leadOf('One.\n\nTwo.\n\nThree.')).toEqual({ lead: 'One.', rest: 'Two.\n\nThree.' })
    expect([content.blocks[0], content.blocks[2]]).toEqual([{ kind: 'narrative', text: 'Worse this week.', lead: true }, { kind: 'narrative', text: '## Lost nights\n\nEight were lost.' }])
    expect(draftOf(parseLayout(printLayout(draftOf(read.layout!))).layout!)).toEqual(draftOf(read.layout!))
    expect(parseLayout('---\nwriter: w\ndata:\n  p: { tool: t }\n---\n```narrative\nrest: true\n```\n```table\ndata: p\n```').issues.map((i) => i.message)).toEqual(['narrative block: rest goes on from the narrative block before it, and only one may'])
    const unwritten = buildContent(read.layout!, { p: rows }, new Map([[0, { gap: 'the writer failed' }]]), null, head)
    expect([unwritten.blocks[0], unwritten.blocks[2]]).toEqual([{ kind: 'narrative', text: null, gap: 'the writer failed' }, { kind: 'narrative', text: '' }])
  })

  it('says the days it covers, in its own zone, and refuses a count that is none', () => {
    expect(coversOf(content)).toBe('October 21 to November 19, 2026')
    expect(coversOf({ ...head, covers: 400 })).toBe('October 16, 2025 to November 19, 2026')
    expect(coversOf(head)).toBe('')
    expect(parseLayout(text.replace('covers: 30', 'covers: 0')).issues[0]!.message).toMatch(/^covers is what each edition covers/)
  })

  describe('a period edition\'s head', () => {
    const zone = 'America/Chicago'
    const read = '2026-12-15T21:32:00Z'
    const edition = (period: string, publishedAt = read, revision = 2) => ({ title: 'Weekly', number: 7, publishedAt, zone, covers: 'week' as const, period, revision, blocks: [] })

    it('says a finished week\'s days, that it reaches the whole week, and when it was read', () => {
      expect(periodHead(edition('2026-W50'))).toEqual({ covers: 'Week 50 · December 7 to 13, 2026', mark: null, reach: 'Monday 12:00 AM to Sunday 11:59 PM CST · the whole week', read: 'Read Tuesday, December 15, 3:32 PM CST · revision 2' })
      expect(coversOf(edition('2026-W50'))).toBe('Week 50 · December 7 to 13, 2026')
    })

    it('marks a week still going so far, and says how far its data reaches and what is still to come', () => {
      expect(periodHead(edition('2026-W51'), true)).toEqual({ covers: 'Week 51 · December 14 to 20, 2026', mark: 'so far', reach: 'Data through Tuesday, December 15, 3:32 PM CST · 5 days still to come', read: 'Read Tuesday, December 15, 3:32 PM CST · preview' })
      expect(periodHead(edition('2026-W51', '2026-12-19T15:00:00Z'))!.reach).toBe('Data through Saturday, December 19, 9:00 AM CST · 1 day still to come')
      expect(periodHead(edition('2026-W51', '2026-12-20T15:00:00Z'))!.reach).toBe('Data through Sunday, December 20, 9:00 AM CST · its last day')
      expect(periodHead(edition('2026-W52'))).toMatchObject({ mark: 'not begun', reach: 'Read before it began · the whole week still to come' })
    })

    it('says a month by its days', () => {
      expect(periodHead(edition('2026-10', '2026-11-02T15:00:00Z', 1))).toEqual({ covers: 'October 1 to 31, 2026', mark: null, reach: 'October 1, 12:00 AM to October 31, 11:59 PM CDT · the whole month', read: 'Read Monday, November 2, 9:00 AM CST · revision 1' })
      expect(coversOf({ ...edition('2026-11'), covers: 'month' })).toBe('November 1 to 30, 2026')
    })

    it('names both years of a week across a year boundary', () => {
      expect(periodHead(edition('2026-W53', '2027-01-04T15:00:00Z'))).toMatchObject({ covers: 'Week 53 · December 28, 2026 to January 3, 2027', mark: null, reach: 'Monday 12:00 AM to Sunday 11:59 PM CST · the whole week' })
    })

    it('names each end\'s zone where the clocks moved inside the period', () => {
      expect(periodHead(edition('2026-W44', '2026-11-03T15:00:00Z'))).toMatchObject({ covers: 'Week 44 · October 26 to November 1, 2026', reach: 'Monday 12:00 AM CDT to Sunday 11:59 PM CST · the whole week' })
    })

    it('draws the head on the page and in the mail, in place of the edition line', () => {
      const going = edition('2026-W51')
      const web = drawEdition(going, 'web', undefined, undefined, true)
      expect(web).toContain('<header class="rp-head"><p class="rp-head-covers">Week 51 · December 14 to 20, 2026 <span class="rp-sofar">so far</span></p>')
      expect(web).toContain('Read Tuesday, December 15, 3:32 PM CST · preview')
      const mail = drawEdition(going, 'email')
      expect(mail).toContain('Data through Tuesday, December 15, 3:32 PM CST · 5 days still to come')
      expect(mail).toContain('so far</span>')
      expect(mail).toContain('Read Tuesday, December 15, 3:32 PM CST · revision 2')
      expect(mail).not.toContain('Edition 7 ·')
      expect(drawEdition(edition('2026-W50'), 'web')).not.toContain('rp-sofar')
    })
  })

  it('draws the lead apart, a zero as a line on the floor, and a layout\'s lone link as a button', () => {
    const mail = drawEdition(content, 'email')
    expect(mail).toContain('October 21 to November 19, 2026')
    expect(mail).toMatch(/bgcolor="#fff8e1"[^>]*>.*Worse this week\./)
    // Both of ui's weeks are zero and judged bad: two red lines; api's unread week draws nothing.
    expect(mail.match(/height="2" bgcolor="#cf222e"/g)).toHaveLength(2)
    expect(mail).toMatch(/<a href="https:\/\/hub\.example\.org\/q" style="display:inline-block[^"]*">Open the dashboard<\/a>/)
    expect(mail).toContain('<a href="https://hub.example.org/b" style="color:#0969da">the board</a> &lt;b&gt;now&lt;/b&gt;.')
    const web = drawEdition(content, 'web')
    expect(web).toContain('class="rp-prose rp-lead"')
    expect(web).toContain('<a href="https://hub.example.org/q" class="btn btn-solid">Open the dashboard</a>')
  })
})

describe('a data set names its query or tool as written', () => {
  it('keeps an id YAML would read as a number', () => {
    const { layout, issues } = parseLayout('---\nwriter: 0042\ndata:\n  big: { query: 5e3412 }\n  zero: { query: 012345678901 }\n  tool: { tool: 1e5, entity: repo:007 }\n---\n```table\ndata: big\n```\n')
    expect(issues).toEqual([])
    expect(layout!.writer).toBe('0042')
    expect(layout!.data).toEqual({ big: { query: '5e3412' }, zero: { query: '012345678901' }, tool: { tool: '1e5', entity: 'repo:007' } })
  })
})

describe('a flow', () => {
  const flowFront = '---\ndata:\n  by_region: { query: q1 }\n  cloud_pools: { query: q2 }\n  others: { query: q3 }\n  teams: { query: q4 }\n---\n'
  const flow = `${flowFront}\`\`\`flow
title: Where the budget goes
links:
  - { data: by_region, from: "Budget", to: region, value: spend_sum }
  - { data: cloud_pools, from: "North", to: "Hosting", value: hosting }
  - { data: cloud_pools, from: "North", to: "Shared", value: shared }
  - { data: others, from: region, to: "Elsewhere", value: spend_sum }
  - { data: teams, from: "Hosting", to: team, value: hosting_share }
  - { data: teams, from: "Shared", to: team, value: shared_share }
\`\`\`
`
  const usd = { kind: 'currency' as const, currency: 'USD', minor: true }
  const data: Record<string, DataSet> = {
    by_region: { columns: [{ id: 'region', title: 'Region' }, { id: 'spend_sum', title: 'Spend', format: usd }], rows: [['North', 900_00], ['South', 60_00], ['West', 40_00], ['East', 0], [null, 5_00]], total: 5, truncated: false },
    cloud_pools: { columns: [{ id: 'hosting', title: 'Hosting', format: usd }, { id: 'shared', title: 'Shared', format: usd }], rows: [[700_00, 200_00]], total: 1, truncated: false },
    others: { columns: [{ id: 'region', title: 'Region' }, { id: 'spend_sum', title: 'Spend', format: usd }], rows: [['South', 60_00], ['West', 40_00]], total: 2, truncated: false },
    teams: { columns: [{ id: 'team', title: 'Team' }, { id: 'hosting_share', title: 'Hosting share', format: usd }, { id: 'shared_share', title: 'Shared share', format: usd }], rows: [['Atlas', 500_00, 120_00], ['Beacon', 200_00, 80_00], ['Comet', '', -5_00]], total: 3, truncated: false },
  }
  const head = { title: 'Budget', number: 1, publishedAt: '2026-06-01T12:00:00Z' }

  it('reads each link: a bare end is a column, a quoted one a node, and the value a column', () => {
    const { layout, issues } = parseLayout(flow)
    expect(issues).toEqual([])
    expect(layout!.blocks[0]).toEqual({ kind: 'flow', line: 8, title: 'Where the budget goes', links: [
      { data: 'by_region', from: { node: 'Budget' }, to: { column: 'region' }, value: 'spend_sum' },
      { data: 'cloud_pools', from: { node: 'North' }, to: { node: 'Hosting' }, value: 'hosting' },
      { data: 'cloud_pools', from: { node: 'North' }, to: { node: 'Shared' }, value: 'shared' },
      { data: 'others', from: { column: 'region' }, to: { node: 'Elsewhere' }, value: 'spend_sum' },
      { data: 'teams', from: { node: 'Hosting' }, to: { column: 'team' }, value: 'hosting_share' },
      { data: 'teams', from: { node: 'Shared' }, to: { column: 'team' }, value: 'shared_share' },
    ] })
  })

  it('names every problem with the line of its link, a loop among named nodes included', () => {
    const { layout, issues } = parseLayout(`${flowFront}\`\`\`flow
colour: blue
links:
  - { data: gone, from: "A", to: "B", value: v }
  - { data: teams, from: "B", to: "C", value: v, size: 2 }
  - { data: teams, from: "C", to: "A", value: v }
  - { data: teams, from: team, to: team, value: v }
  - { data: teams, from: [1], to: "D" }
  - plain
\`\`\`
\`\`\`chart
type: flow
data: teams
\`\`\`
`)
    expect(layout).toBeNull()
    const said = issues.map((i) => `${i.line}: ${i.message}`)
    expect(said).toEqual(expect.arrayContaining([
      '8: flow reads data set "gone", which the front matter does not declare: it declares by_region, cloud_pools, others, teams',
      '9: flow block: unknown "colour"; it takes title, links, colors',
      '12: flow link 2: unknown "size"; it takes data, from, to, value',
      '13: flow link 3: the links make a loop, C → A → B → C; a flow only moves on',
      '14: flow link 4: from and to read the same column, so each row would flow into itself',
      '15: flow link 5: from is a column, whose value in each row names the node, or a node\'s own name in quotes, as "Total"',
      '15: flow link 5: value names the number column that says how much flows',
      '16: flow link 6 is a map: data, from, to, value',
      '19: chart block: a flow is a block of its own, ```flow, with links in place of data, x, and y',
    ]))
    expect(parseLayout('```flow\ntitle: Nothing\n```').issues.map((i) => i.message)).toContain('flow block: links is a list of the links it draws, each { data, from, to, value }')
  })

  it('reads back as the same layout, a column whose name reads otherwise spelled out', () => {
    const text = `${flowFront}\`\`\`flow\nlinks:\n  - { data: teams, from: { column: "Team, name" }, to: { node: "2024" }, value: "Cost: total" }\n  - { data: teams, from: "Hosting", to: team, value: hosting_share }\n\`\`\`\n`
    const first = parseLayout(text)
    expect(first.issues).toEqual([])
    const printed = printLayout(draftOf(first.layout!))
    expect(printed).toContain('- { data: teams, from: { column: "Team, name" }, to: "2024", value: { column: "Cost: total" } }')
    const again = parseLayout(printed)
    expect(again.issues).toEqual([])
    expect(draftOf(again.layout!)).toEqual(draftOf(first.layout!))
    expect(draftOf(parseLayout(printLayout(draftOf(parseLayout(flow).layout!))).layout!)).toEqual(draftOf(parseLayout(flow).layout!))
  })

  it('makes one node of one name, one link of each pair, and lays the nodes out by depth', () => {
    const block = buildContent(parseLayout(flow).layout!, data, new Map(), null, head).blocks[0]!
    expect(block.kind).toBe('flow')
    if (block.kind !== 'flow') return
    expect(block.gap).toBeUndefined()
    expect(block.format).toEqual(usd)
    expect(block.below).toBe(1)
    const named = Object.fromEntries(block.nodes.map((n) => [n.name, { depth: n.depth, value: n.value }]))
    expect(named).toEqual({
      Budget: { depth: 0, value: 1000_00 },
      North: { depth: 1, value: 900_00 },
      South: { depth: 1, value: 60_00 },
      West: { depth: 1, value: 40_00 },
      Hosting: { depth: 2, value: 700_00 },
      Shared: { depth: 2, value: 200_00 },
      Elsewhere: { depth: 2, value: 100_00 },
      Atlas: { depth: 3, value: 620_00 },
      Beacon: { depth: 3, value: 280_00 },
    })
    const edge = (a: string, b: string) => block.links.find((l) => block.nodes[l.from]!.name === a && block.nodes[l.to]!.name === b)?.value
    expect(edge('Budget', 'North')).toBe(900_00)
    expect(edge('Budget', 'East')).toBeUndefined()
    expect(edge('Shared', 'Atlas')).toBe(120_00)
    expect(block.links).toHaveLength(11)
  })

  it('says why it draws nothing: a loop the rows make, a column a set lacks, a set not read', () => {
    const { layout } = parseLayout(`${flowFront}\`\`\`flow\nlinks:\n  - { data: teams, from: team, to: "Hub", value: hosting_share }\n  - { data: others, from: "Hub", to: region, value: spend_sum }\n  - { data: others, from: region, to: "Atlas", value: spend_sum }\n\`\`\`\n`)
    const looped = buildContent(layout!, data, new Map(), null, head).blocks[0]!
    expect(looped).toMatchObject({ kind: 'flow', nodes: [], links: [], gap: 'the links make a loop: Hub → South → Atlas → Hub' })
    const missing = parseLayout(`${flowFront}\`\`\`flow\nlinks:\n  - { data: teams, from: Total, to: team, value: hosting_share }\n\`\`\`\n`).layout!
    expect(buildContent(missing, data, new Map(), null, head).blocks[0]).toMatchObject({ gap: 'no column "Total" in data set "teams"; a node\'s own name is quoted, as "Total"' })
    expect(buildContent(parseLayout(flow).layout!, { ...data, others: gap('the query is gone') }, new Map(), null, head).blocks[0]).toMatchObject({ gap: 'data set "others": the query is gone' })
  })

  it('draws money as money on the page and in a mail, with no colour of its own', () => {
    const content = buildContent(parseLayout(flow).layout!, data, new Map(), null, head)
    const web = drawEdition(content, 'web')
    expect(web).toContain('<svg class="rp-flow"')
    expect(web).toContain('$1,000.00')
    expect(web).toContain('Hosting → Atlas: $500.00')
    expect(web).not.toMatch(/fill="#/)
    expect(web).toContain('One row flows less than nothing and is not drawn.')
    const mail = drawEdition(content, 'email')
    expect(mail).not.toContain('<svg')
    expect(mail).toContain('→ North')
    expect(mail).toContain('$900.00')
    expect(mail).toContain('90%')
  })
})

describe('money in numbers and charts', () => {
  const usd = { kind: 'currency' as const, currency: 'USD', minor: true }
  const eur = { kind: 'currency' as const, currency: 'EUR', minor: true }
  const head = { title: 'T', number: 2, publishedAt: '2026-11-18T12:00:00Z' }
  const money = (cols: { id: string; format?: typeof usd }[], rows: unknown[][], shape?: DataSet['shape']): DataSet => ({ columns: cols.map((c) => ({ title: c.id, ...c })), rows, total: rows.length, truncated: false, ...(shape ? { shape } : {}) })
  const spend = money([{ id: 'month' }, { id: 'cost', format: usd }, { id: 'credit', format: usd }, { id: 'refund', format: eur }, { id: 'n' }], [['2026-01-01T00:00:00Z', 1000000, 200, 5, 3], ['2026-02-01T00:00:00Z', 497041, 100, 7, 4]], { totals: [{ name: 'cost', title: 'Cost', value: 1497041, format: usd }, { name: 'n', title: 'N', value: 7 }] })

  it('keeps a stat\'s money format from its saved query\'s total, and says it and its change as money', () => {
    const { layout } = parseLayout('---\ndata:\n  spend: { query: q }\n---\n```stats\ndata: spend\n```')
    const content = buildContent(layout!, { spend }, new Map(), { headline: { spend_cost: 1000000 }, data: {} }, head)
    expect(content.blocks[0]).toMatchObject({ items: [{ name: 'spend_cost', value: 1497041, format: usd }, { name: 'spend_n', value: 7 }] })
    expect((content.blocks[0] as Extract<EditionBlock, { kind: 'stats' }>).items[1]!.format).toBeUndefined()
    for (const profile of ['web', 'email'] as const) {
      const html = drawEdition(content, profile)
      expect(html).toContain('$14,970.41')
      expect(html).toContain('▲ $4,970.41')
      expect(html).not.toContain('1,497,041')
    }
  })

  it('keeps a stat\'s money format from its column, never on a count, and lets an item\'s own unit win', () => {
    const { layout } = parseLayout('---\ndata:\n  spend: { query: q }\n---\n```stats\ndata: spend\nitems:\n  - { name: cost, of: sum, column: cost }\n  - { name: rows, of: count }\n  - { name: plain, of: sum, column: n }\n  - { name: cents, of: sum, column: cost, unit: " c" }\n```')
    const items = (buildContent(layout!, { spend }, new Map(), null, head).blocks[0] as Extract<EditionBlock, { kind: 'stats' }>).items
    expect(items[0]).toMatchObject({ value: 1497041, format: usd })
    expect(items[1]!.format).toBeUndefined()
    expect(items[2]!.format).toBeUndefined()
    expect(items[3]).toMatchObject({ unit: ' c' })
    expect(items[3]!.format).toBeUndefined()
    expect(changeOf({ value: 1497041, was: 1000000, format: usd })).toEqual({ text: '▲ $4,970.41', tone: 'flat' })
  })

  it('draws a chart whose y columns share one money format as money, and mixed formats as plain numbers', () => {
    const { layout } = parseLayout('---\ndata:\n  spend: { query: q }\n---\n```chart\ntype: bars\ndata: spend\nx: month\ny: cost\n```\n```chart\ntype: trend\ndata: spend\nx: month\ny: [cost, credit]\n```\n```chart\ntype: trend\ndata: spend\nx: month\ny: [cost, refund]\n```\n```chart\ntype: delta\ndata: spend\nx: month\ny: cost\n```')
    const was = money([{ id: 'month' }, { id: 'cost', format: usd }], [['2026-02-01T00:00:00Z', 1000000]])
    const content = buildContent(layout!, { spend }, new Map(), { headline: {}, data: { spend: was } }, head)
    expect(content.blocks[0]).toMatchObject({ format: usd })
    expect(content.blocks[1]).toMatchObject({ format: usd })
    expect((content.blocks[2] as Extract<EditionBlock, { kind: 'chart' }>).format).toBeUndefined()
    const only = (i: number) => ({ ...content, blocks: [content.blocks[i]!] })
    for (const profile of ['web', 'email'] as const) {
      expect(drawEdition(only(0), profile)).toContain('$4,970.41')
      expect(drawEdition(only(1), profile)).toContain('$10,000.00')
      expect(drawEdition(only(2), profile)).toContain('1,000,000')
      expect(drawEdition(only(2), profile)).not.toContain('$')
      expect(drawEdition(only(3), profile)).toContain('▼ $5,029.59')
    }
    expect(drawEdition(only(1), 'web')).toMatch(/class="rp-axis">\$[\d,.]+<\/text>/)
  })

  it('draws a time along x as a month where every point starts a month, else as a day', () => {
    expect(axisLabels(['2026-01-01T00:00:00Z', '2026-02-01T00:00:00.000Z', ''])).toEqual(['Jan 2026', 'Feb 2026', ''])
    expect(axisLabels(['2026-01-01T00:00:00Z', '2026-01-08T00:00:00Z'])).toEqual(['Jan 1, 2026', 'Jan 8, 2026'])
    expect(axisLabels(['2026-01-08T03:00:00Z'], 'America/Chicago')).toEqual(['Jan 7, 2026'])
    expect(axisLabels(['2026-01-01T00:00:00Z', 'mon'])).toEqual(['2026-01-01T00:00:00Z', 'mon'])
    expect(axisLabels(['a', 'b'])).toEqual(['a', 'b'])
    const { layout } = parseLayout('---\ndata:\n  spend: { query: q }\n---\n```chart\ntype: trend\ndata: spend\nx: month\ny: n\n```')
    const content = buildContent(layout!, { spend }, new Map(), null, head)
    for (const profile of ['web', 'email'] as const) {
      const html = drawEdition(content, profile)
      expect(html).toContain('Jan 2026')
      expect(html).not.toContain('T00:00:00Z')
    }
  })
})

describe('a column shown as money', () => {
  it('is said as money in a table, and a tool may say so of its column', () => {
    expect(cellOf(123456, { id: 'c', title: 'Cost', format: { kind: 'currency', currency: 'USD', minor: true } })).toBe('$1,234.56')
    expect(tableOf(JSON.stringify({ columns: [{ id: 'c', format: { kind: 'currency', currency: 'EUR' } }, { id: 'd', format: { kind: 'currency', currency: 'nope' } }], rows: [[5, 6]] })).columns).toEqual([{ id: 'c', title: 'c', format: { kind: 'currency', currency: 'EUR' } }, { id: 'd', title: 'd' }])
  })
})

describe('a table of links', () => {
  const runs: DataSet = {
    columns: [{ id: 'template', title: 'Template' }, { id: 'item', title: 'Item', link: {} }, { id: 'log_url', title: 'Graft', link: { icon: 'dashboard' } }],
    rows: [['test', 'https://vantage.example.org/w/team/work/PLAN-7', 'https://graft.example.org/api/requests/abc/log'], ['test', 'javascript:alert(1)', null]],
    total: 2,
    truncated: false,
  }
  const content = buildContent(parseLayout('---\ndata:\n  runs: { query: q }\n---\n```table\ndata: runs\n```').layout!, { runs }, new Map(), null, { title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z' })
  const table = content.blocks[0] as Extract<EditionBlock, { kind: 'table' }>

  it('keeps each link by its place, with the icon it wears, and only in its link columns', () => {
    expect(table.links?.[0]).toEqual([null, [{ url: 'https://vantage.example.org/w/team/work/PLAN-7', label: 'Vantage', icon: 'vantage' }], [{ url: 'https://graft.example.org/api/requests/abc/log', label: 'Graft', icon: 'dashboard' }]])
    expect(table.links?.[1]?.[2]).toEqual([])
    expect(iconsOf(content).sort()).toEqual(['dashboard', 'vantage'])
  })

  it('draws a link by its place and picture, never its address, and follows only a web address', () => {
    const web = drawEdition({ ...content, icons: { vantage: { dark: 'data:image/svg+xml;base64,AAA' } } }, 'web')
    expect(web).toContain('href="https://vantage.example.org/w/team/work/PLAN-7"')
    expect(web).toMatch(/<img class="rp-link-icon" src="data:image\/svg\+xml;base64,AAA" alt="">Vantage<\/a>/)
    expect(web).not.toContain('>https://vantage.example.org')
    expect(web).not.toContain('href="javascript:')
    const mail = drawEdition(content, 'email')
    expect(mail).toContain('>Vantage</a>')
    expect(mail).not.toContain('<img')
  })
})

describe('a table of rows on the page', () => {
  const groups = Array.from({ length: 60 }, (_, i) => `group-${i}`).join(', ')
  const review = buildContent(parseLayout('---\ndata:\n  d: { query: q }\n---\n```table\ndata: d\n```').layout!, { d: set(['account', 'admin', 'access'], [['a.user', 'No', groups], ['b.user & co', 'Yes', 'one']]) }, new Map(), null, { title: 'Review', number: 1, publishedAt: '2026-11-18T12:00:00Z' })

  it('wraps every text cell whole, so a reader never loses a word, with nothing to open', () => {
    const web = drawEdition(review, 'web')
    expect(web).toContain('<div class="rp-grid-box"><table class="rp-table rp-grid" role="grid"')
    expect(web).toContain(`<td class="rp-wrap" tabindex="-1"><div class="rp-cut">${groups}</div></td>`)
    expect(web).toContain('<td class="rp-wrap" tabindex="-1"><div class="rp-cut">b.user &amp; co</div></td>')
    expect(web).not.toContain('aria-expanded')
    // One cell is the table's tab stop: the first; the arrow keys walk the rest.
    expect(web.match(/<td[^>]*tabindex="0"/g)).toHaveLength(1)
    expect(web).toMatch(/<td class="rp-wrap" tabindex="0">/)
  })

  it('opens a short column to fit what it holds, and a long one at a width a reader may widen', () => {
    expect(gridWidth('on', ['No', 'Yes'])).toBe(GRID_OPEN_MIN)
    expect(gridWidth('access', [groups])).toBe(GRID_OPEN_MAX)
    expect(gridWidth('account', ['a.user', 'b.user & co'])).toBeGreaterThan(GRID_OPEN_MIN)
    const web = drawEdition(review, 'web')
    // It gives back no further than its longest word, here the widest of 'group-59,'.
    expect(web).toMatch(new RegExp(`<th scope="col" style="width:${GRID_OPEN_MAX}px" data-width="${GRID_OPEN_MAX}" data-give="wrap" data-floor="\\d+" data-want="${GRID_WANT_MAX}" title="access">`))
    expect(web).toMatch(/role="separator" aria-orientation="vertical" aria-label="Width of access"/)
  })

  it('leaves the mail as it was: whole values, no box, no cut, no tooltip', () => {
    const mail = drawEdition(review, 'email')
    expect(mail).toContain(`font-size:13px">${groups}</td>`)
    expect(mail).not.toContain('class=')
    expect(mail).not.toContain('ellipsis')
    expect(mail).not.toContain(`title="${groups}"`)
  })
})

describe('a stats block over several data sets', () => {
  const head = '---\ndata:\n  staff: { query: q1 }\n  contractors: { query: q2 }\n  disabled: { query: q3 }\n  spend: { query: q4 }\n---\n'
  const text = `${head}\`\`\`stats\ntitle: This month\nitems:\n  - { name: new_staff, title: New staff, data: staff, of: count, better: up }\n  - { name: new_contractors, title: New contractors, data: contractors, of: count }\n  - { name: disabled, title: Disabled, data: disabled, of: count, good: 0, bad: 5 }\n  - { name: spend, title: Spend, data: spend, of: sum, column: cost }\n\`\`\`\n`

  it('reads an item that names its own data set, with no data on the block, and writes it back the same', () => {
    const first = parseLayout(text)
    expect(first.issues).toEqual([])
    expect(first.layout!.blocks[0]).toMatchObject({ kind: 'stats', title: 'This month', items: [{ name: 'new_staff', data: 'staff' }, { name: 'new_contractors', data: 'contractors' }, { name: 'disabled', data: 'disabled' }, { name: 'spend', data: 'spend' }] })
    expect(first.layout!.blocks[0]).not.toHaveProperty('data')
    const again = parseLayout(printLayout(draftOf(first.layout!)))
    expect(again.issues).toEqual([])
    expect(draftOf(again.layout!)).toEqual(draftOf(first.layout!))
  })

  it('lets an item fall back to the block\'s data set', () => {
    const { layout, issues } = parseLayout(`${head}\`\`\`stats\ndata: staff\nitems:\n  - { name: a, of: count }\n  - { name: b, data: contractors, of: count }\n\`\`\`\n`)
    expect(issues).toEqual([])
    expect(layout!.blocks[0]).toMatchObject({ data: 'staff', items: [{ name: 'a' }, { name: 'b', data: 'contractors' }] })
    expect((layout!.blocks[0] as { items: { data?: string }[] }).items[0]).not.toHaveProperty('data')
  })

  it('refuses an item\'s data set the front matter does not declare, and an item with no data set, each on its own line', () => {
    const said = parseLayout(`${head}\`\`\`stats\nitems:\n  - { name: a, data: staff, of: count }\n  - { name: b, data: gone, of: count }\n  - { name: c, of: count }\n\`\`\`\n`).issues.map((i) => `${i.line}: ${i.message}`)
    expect(said).toEqual([
      '11: stats item 2 reads data set "gone", which the front matter does not declare: it declares staff, contractors, disabled, spend',
      '12: stats item 3: name its data set, as data on the item or on the block',
    ])
    expect(parseLayout(`${head}\`\`\`stats\ntitle: Nothing\n\`\`\`\n`).issues.map((i) => i.message)).toContain('stats block: data names the data set it counts, unless every item names its own')
  })

  const data = {
    staff: set(['name'], [['a'], ['b'], ['c']]),
    contractors: set(['name'], [['d']]),
    disabled: set(['name'], [['e'], ['f']]),
    spend: { ...set(['cost'], [[1250], [300]]), columns: [{ id: 'cost', title: 'Cost', format: { kind: 'currency' as const, currency: 'USD', minor: true } }] },
  }
  const built = (before: Parameters<typeof buildContent>[3]) => buildContent(parseLayout(text).layout!, data, new Map(), before, { title: 'Accounts', number: 2, publishedAt: '2026-12-01T12:00:00Z' })

  it('keeps each number under its name from its own data set, with its change, its marks, and its format', () => {
    const content = built({ headline: { new_staff: 1, new_contractors: 1, disabled: 0, spend: 1000 }, data: {} })
    expect(headlineOf(content.blocks)).toEqual({ new_staff: 3, new_contractors: 1, disabled: 2, spend: 1550 })
    expect(content.blocks[0]).toMatchObject({ kind: 'stats', title: 'This month', items: [
      { name: 'new_staff', title: 'New staff', value: 3, was: 1, better: 'up' },
      { name: 'new_contractors', value: 1, was: 1 },
      { name: 'disabled', value: 2, was: 0, tone: 'warn' },
      { name: 'spend', value: 1550, was: 1000, format: { kind: 'currency', currency: 'USD', minor: true } },
    ] })
    expect(content.blocks[0]).not.toHaveProperty('gap')
  })

  it('says an item\'s own data set\'s gap and estimate on the block', () => {
    const content = buildContent(parseLayout(text).layout!, { ...data, contractors: gap('the query is gone'), disabled: { ...data.disabled, estimated: { columns: [], rows: [], why: 'carried back' } } }, new Map(), null, { title: 'Accounts', number: 1, publishedAt: '2026-12-01T12:00:00Z' })
    expect(content.blocks[0]).toMatchObject({ gap: 'the query is gone', estimated: 'Estimated: carried back', items: [{ value: 3 }, { value: null }, { value: 2 }, { value: 1550 }] })
  })

  it('draws every number in one grid, on the page and in the mail', () => {
    const content = built(null)
    const web = drawEdition(content, 'web')
    expect(web.match(/class="rp-stats"/g)).toHaveLength(1)
    expect(web.match(/class="rp-stat[ "]/g)).toHaveLength(4)
    for (const said of ['New staff', 'New contractors', 'Disabled', 'Spend', '$15.50']) expect(web).toContain(said)
    const mail = drawEdition(content, 'email')
    const grid = mail.slice(mail.indexOf('table-layout:fixed;width:100%'), mail.indexOf('</table>', mail.indexOf('table-layout:fixed;width:100%')))
    // Four tiles: one row of four, in one table.
    expect(mail.match(/table-layout:fixed;width:100%/g)).toHaveLength(1)
    expect(grid.split('<tr>').length - 1).toBe(1)
    for (const said of ['New staff', 'New contractors', 'Disabled', '$15.50']) expect(grid).toContain(said)
  })
})

describe('a moment in a report', () => {
  const at = '2026-11-30T15:09:57.0000000Z'
  const times = (rows: unknown[][]): DataSet => ({ columns: [{ id: 'who', title: 'Who' }, { id: 'joined', title: 'Joined', time: true }, { id: 'n', title: 'N' }], rows, total: rows.length, truncated: false })

  it('is said in the report\'s clock, a day alone as that day, and anything else as it is', () => {
    expect(timeText(at, 'America/Chicago')).toBe('Nov 30, 2026, 9:09 AM CST')
    expect(timeText(at)).toBe('Nov 30, 2026, 3:09 PM UTC')
    expect(timeText('2026-11-30', 'America/Chicago')).toBe('Nov 30, 2026')
    expect(timeText('soon', 'America/Chicago')).toBe('soon')
    expect(cellOf([at, '2026-12-01T00:00:00Z'], { id: 'j', title: 'J', time: true }, 'America/Chicago')).toBe('Nov 30, 2026, 9:09 AM CST, Nov 30, 2026, 6:00 PM CST')
    expect(cellOf(at, { id: 'j', title: 'J' }, 'America/Chicago')).toBe(at)
  })

  it('is drawn readable in a table and a scorecard, on the page and in the mail', () => {
    const layout = parseLayout('---\ndata:\n  d: { query: q }\n---\n```table\ndata: d\n```\n```scorecard\ndata: d\nlabel: who\n```\n').layout!
    const content = buildContent(layout, { d: times([['a', at, 1]]) }, new Map(), null, { title: 'T', number: 1, publishedAt: '2026-12-01T12:00:00Z', zone: 'America/Chicago' })
    expect(content.blocks[0]).toMatchObject({ kind: 'table', rows: [['a', 'Nov 30, 2026, 9:09 AM CST', '1']] })
    expect(content.blocks[1]).toMatchObject({ kind: 'scorecard', rows: [{ label: 'a', cells: [{ text: 'Nov 30, 2026, 9:09 AM CST' }, { text: '1' }] }] })
    for (const profile of ['web', 'email'] as const) {
      const html = drawEdition(content, profile, 'https://hub.example.org/x')
      expect(html).toContain('Nov 30, 2026, 9:09 AM CST')
      expect(html).not.toContain('2026-11-30T15:09:57')
    }
  })
})

describe('the drawings a layout opts into', () => {
  const head = { title: 'Monthly', number: 1, publishedAt: '2026-11-18T12:00:00Z' }
  const build = (layout: string, data: Record<string, DataSet>) => {
    const read = parseLayout(layout)
    expect(read.issues).toEqual([])
    return buildContent(read.layout!, data, new Map(), null, head)
  }
  const fronted = (body: string) => `---\ndata:\n  runs: { query: q }\n---\n${body}`

  it('reads every new key and writes it back the same', () => {
    const text = fronted('```stats\ndata: runs\nitems:\n  - { name: passed, of: sum, column: passed, note: said, good: 90, bad: 50 }\n```\n```chart\ntype: bars\ndata: runs\nx: suite\ny: [passed, failed, skipped]\nnote: said\ncolors: [good, bad, grey]\n```\n```chart\ntype: trend\ndata: runs\nx: month\ny: [rate]\nmax: 100\nmin: 0\naxes: full\nends: true\n```\n```table\ndata: runs\ncolumns: [suite, passed, failed, rate]\ngroups:\n  - { title: Runs, columns: [passed, failed] }\ntotals:\n  title: All suites\n  columns: { passed: sum, failed: max, rate: { ratio: { of: passed, over: runs } } }\nblanks: dash\n```\n```scorecard\ndata: runs\ntrend: { columns: [m1, m2], as: line }\nmark: { title: Health, names: { good: Healthy, watch: Watch, bad: Act } }\n```\n')
    const first = parseLayout(text)
    expect(first.issues).toEqual([])
    expect(first.layout!.blocks[1]).toMatchObject({ kind: 'chart', y: ['passed', 'failed', 'skipped'], note: 'said', colors: ['good', 'bad', 'plain'] })
    expect(first.layout!.blocks[2]).toMatchObject({ max: 100, min: 0, axes: 'full', ends: true })
    expect(first.layout!.blocks[4]).toMatchObject({ trend: { as: 'line' }, mark: { title: 'Health', names: { good: 'Healthy', watch: 'Watch', bad: 'Act' } } })
    const again = parseLayout(printLayout(draftOf(first.layout!)))
    expect(again.issues).toEqual([])
    expect(draftOf(again.layout!)).toEqual(draftOf(first.layout!))
  })

  it('refuses each new key said wrongly, on its own line', () => {
    const said = parseLayout(fronted('```chart\ntype: delta\ndata: runs\ny: [a, b]\nnote: n\ncolors: [good]\nmax: 1\naxes: some\nends: yes\n```\n```chart\ntype: bars\ndata: runs\ny: [a, b]\ncolors: [good, magenta]\n```\n```table\ndata: runs\ncolumns: [a, b, c]\ngroups:\n  - { title: G, columns: [a, c] }\ntotals: { columns: { b: median } }\nblanks: zero\n```\n```scorecard\ndata: runs\ntrend: { columns: [m1], as: area }\nmark: { names: { fine: ok } }\n```\n```stats\ndata: runs\nitems:\n  - { name: n, of: count, note: "" }\n```\n')).issues.map((i) => `${i.line}: ${i.message}`)
    expect(said).toEqual(expect.arrayContaining([
      '8: chart block: a delta chart draws one column',
      '9: chart block: note goes on a bars chart and names a text column, written after each bar in place of its amount',
      '10: chart block: colors goes on a bars chart whose y names several columns, one colour a column',
      '11: chart block: max goes on a trend chart or bars drawn as columns, where it fixes the top of its axis',
      '12: chart block: axes is full, on a trend chart: even gridlines with their values, and labels along the bottom',
      '13: chart block: ends is true or false, on a trend chart: each line named at its end with its last value',
      '19: chart block: colors is a list as long as y, each a role (series, good, watch, bad, plain or grey) or a hue (blue, orange, green, purple, teal, pink, gold)',
      '24: table block: groups: group 1: its columns stand side by side, in the order the table shows them',
      '26: table block: totals: "b" is sum, avg, min, max, or { ratio: { of: <column>, over: <column> } }, the sum of one over the sum of the other as a percentage',
      '27: table block: blanks is dash: an empty cell of a number column is written as a dash',
      '31: scorecard block: trend: as is bars or line',
      '32: scorecard block: mark: names: unknown "fine"; it takes good, watch, bad',
      '37: stats item 1: note names a text column, whose value in the first row is written under the title',
    ]))
  })

  it('stacks bars on one scale, coloured as asked, with a key and each row\'s note, and draws nothing for an empty part', () => {
    const c = build(fronted('```chart\ntype: bars\ndata: runs\nx: suite\ny: [passed, failed, skipped]\nnote: said\ncolors: [good, bad, plain]\n```'), { runs: set(['suite', 'passed', 'failed', 'skipped', 'said'], [['api', 87, 4, 0, '87 of 91 passed, 96%'], ['web', 20, null, 2, '20 of 22']]) })
    const b = c.blocks[0]!
    expect(b).toMatchObject({ kind: 'chart', stacked: true, colors: ['good', 'bad', 'plain'], notes: ['87 of 91 passed, 96%', '20 of 22'] })
    expect((b as Extract<EditionBlock, { kind: 'chart' }>).series.map((s) => s.name)).toEqual(['passed', 'failed', 'skipped'])
    const web = drawEdition(c, 'web')
    expect(web.match(/class="rp-stack" style="width:(\d+(?:\.\d)?)%"/g)).toEqual(['class="rp-stack" style="width:100.0%"', 'class="rp-stack" style="width:24.2%"'])
    expect(web.match(/class="rp-seg/g)).toHaveLength(4)
    expect(web).toContain('rp-seg rp-fill-good')
    expect(web).toContain('rp-seg rp-fill-plain')
    expect(web).toContain('87 of 91 passed, 96%')
    expect(web).toContain('<p class="rp-note rp-legend">')
    expect(web).toContain('aria-label="On track"')
    const mail = drawEdition(c, 'email')
    expect(mail).toContain('87 of 91 passed, 96%')
    expect(mail).toContain('bgcolor="#1a7f37"')
    expect(mail).toContain('bgcolor="#8c959f"')
    expect(mail).not.toContain('<svg')
  })

  it('leaves bars of one column as they were', () => {
    const c = build(fronted('```chart\ntype: bars\ndata: runs\nx: suite\ny: passed\n```'), { runs: set(['suite', 'passed', 'failed'], [['api', 3, 1]]) })
    expect(c.blocks[0]).not.toHaveProperty('stacked')
    expect(drawEdition(c, 'web')).toContain('<div class="rp-bar" style="width:100.0%"></div>')
  })

  it('names in a bars chart\'s key only the series with a value above 0 in some row, and draws the bars as before', () => {
    const rows = [['jan', 5, 0, null, 2], ['feb', 3, null, 0, 4]]
    const c = build(fronted('```chart\ntype: bars\ndata: runs\nx: month\ny: [a, b, c, d]\n```\n```chart\ntype: bars\ndata: runs\nx: month\ny: [a, b, c, d]\nstack: false\n```'), { runs: set(['month', 'a', 'b', 'c', 'd'], rows) })
    const web = drawEdition(c, 'web')
    const keys = [...web.matchAll(/<p class="rp-note rp-legend">(.*?)<\/p>/g)].map((m) => [...m[1]!.matchAll(/<\/span>([a-d])<\/span>/g)].map((k) => k[1]))
    expect(keys).toEqual([['a', 'd'], ['a', 'd']])
    expect(web.match(/class="rp-seg/g)).toHaveLength(4)
    const mail = drawEdition(c, 'email')
    const mailKeys = [...mail.matchAll(/<p style="margin:4px 0 12px;font-size:12px[^"]*">(.*?)<\/p>/g)].map((m) => [...m[1]!.matchAll(/<\/span> ([a-d])/g)].map((k) => k[1]))
    expect(mailKeys).toEqual([['a', 'd'], ['a', 'd']])
  })

  it('leaves a paragraph\'s room under a chart\'s key, on the page and in the mail', () => {
    const c = build(fronted('```chart\ntype: bars\ndata: runs\nx: month\ny: [a, b]\n```'), { runs: set(['month', 'a', 'b'], [['jan', 1, 2]]) })
    expect(drawEdition(c, 'email')).toContain('<p style="margin:4px 0 12px;font-size:12px')
    const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8')
    const para = /\.rp-text p, \.rp-prose p \{ margin: 0 0 (\d+px); \}/.exec(css)![1]
    expect(css).toMatch(new RegExp(`\\.rp-legend \\{[^}]*margin-bottom: ${para}`))
  })

  it('draws grouped bars, a bar a series under each label written once, each with its own amount, on the scale of the largest bar', () => {
    const c = build(fronted('```chart\ntype: bars\ndata: runs\nx: month\ny: [ops, web]\nstack: false\ncolors: [purple, teal]\n```'), { runs: set(['month', 'ops', 'web'], [['jan', 40, 20], ['feb', 10, 30]]) })
    const b = c.blocks[0]!
    expect(b).toMatchObject({ kind: 'chart', grouped: true, colors: ['purple', 'teal'] })
    expect(b).not.toHaveProperty('stacked')
    const web = drawEdition(c, 'web')
    expect(web).not.toContain('rp-stack')
    expect(web.match(/class="rp-bar-label">jan</g)).toHaveLength(1)
    expect(web.match(/class="rp-bar-label">feb</g)).toHaveLength(1)
    expect(web.match(/class="rp-bar-label"><\/div>/g)).toHaveLength(2)
    expect([...web.matchAll(/class="rp-bar" style="width:([\d.]+)%/g)].map((m) => m[1])).toEqual(['100.0', '50.0', '25.0', '75.0'])
    expect([...web.matchAll(/class="rp-bar-value">(\d+)</g)].map((m) => m[1])).toEqual(['40', '20', '10', '30'])
    const mail = drawEdition(c, 'email')
    expect(mail.match(/>jan</g)).toHaveLength(1)
    expect(mail.match(/bgcolor="#8250df"/g)).toHaveLength(2)
    expect(mail.match(/bgcolor="#1b7c83"/g)).toHaveLength(2)
    expect(printLayout(parseLayout(fronted('```chart\ntype: bars\ndata: runs\ny: [ops, web]\nstack: false\n```')).layout!)).toContain('stack: false')
    expect(parseLayout(fronted('```chart\ntype: bars\ndata: runs\ny: [ops, web]\nstack: false\nnote: said\n```')).issues.map((i) => i.message)).toContain('chart block: note goes on stacked bars or bars of one column; grouped bars say each bar\'s own amount')
    expect(parseLayout(fronted('```chart\ntype: trend\ndata: runs\ny: [ops, web]\nstack: false\n```')).issues.map((i) => i.message)).toContain('chart block: stack is true or false, on a bars chart whose y names several columns: false draws each column as its own bar, side by side under its label')
  })

  it('takes a named hue in colors, the palette\'s own colour at its place, and keeps the roles and the order', () => {
    const c = build(fronted('```chart\ntype: bars\ndata: runs\nx: month\ny: [a, b, c, d]\ncolors: [purple, gold, gray, series]\n```'), { runs: set(['month', 'a', 'b', 'c', 'd'], [['jan', 1, 1, 1, 1]]) })
    expect(c.blocks[0]).toMatchObject({ colors: ['purple', 'gold', 'plain', 'series'] })
    const web = drawEdition(c, 'web')
    expect(web).toContain('background:var(--color-v-purple)')
    expect(web).toContain('background:var(--color-v-yellow)')
    expect(web).toContain('rp-seg rp-fill-plain')
    const mail = drawEdition(c, 'email')
    expect(mail).toContain('bgcolor="#8250df"')
    expect(mail).toContain('bgcolor="#9a6700"')
    expect(mail).toContain('bgcolor="#8c959f"')
    expect(mail).toContain('bgcolor="#8250df"')
    // `series` at the fourth place keeps the fourth colour of the palette, as before.
    expect(mail.match(/bgcolor="#8250df"/g)).toHaveLength(2)
  })

  it('draws a trend broken where a point is missing, on a fixed axis, with gridlines, labels along the bottom, and each line named at its end', () => {
    const months = Array.from({ length: 12 }, (_v, i) => `m${i + 1}`)
    const rows = months.map((m, i) => [m, i === 4 ? null : 80 + i, 50 + i])
    const c = build(fronted('```chart\ntype: trend\ndata: runs\nx: month\ny: [rate, other]\nmax: 100\naxes: full\nends: true\n```'), { runs: set(['month', 'rate', 'other'], rows) })
    const web = drawEdition(c, 'web')
    const paths = [...web.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]!)
    expect(paths[0]!.match(/M/g)).toHaveLength(2)
    expect(paths[1]!.match(/M/g)).toHaveLength(1)
    expect(web.match(/class="rp-grid"/g)).toHaveLength(5)
    for (const v of ['0', '25', '50', '75', '100']) expect(web).toContain(`class="rp-axis">${v}</text>`)
    expect(web.match(/y="192" text-anchor="(start|middle|end)" class="rp-axis"/g)).toHaveLength(6)
    expect(web).toContain('class="rp-end"')
    expect(web).toContain('>rate 91</text>')
    expect(web).toContain('>other 61</text>')
    expect(drawEdition(c, 'email')).not.toContain('<svg')
  })

  it('draws a chart as wide as the page says, its words at their own size, and names a narrow trend\'s lines in a key under it', () => {
    const months = Array.from({ length: 26 }, (_v, i) => `w${i + 1}`)
    const c = build(fronted('```chart\ntype: trend\ndata: runs\nx: month\ny: [rate, other]\nends: true\naxes: full\n```\n```chart\ntype: bars\ndirection: columns\ndata: runs\nx: month\ny: [rate, other]\n```'), { runs: set(['month', 'rate', 'other'], months.map((m, i) => [m, 80 + i, 50 + i])) })
    const wide = drawEdition(c, 'web', undefined, undefined, false, 910)
    expect(wide.match(/<svg class="rp-chart" viewBox="0 0 910 \d+" width="910" height="\d+"/g)).toHaveLength(2)
    expect(wide).toContain('class="rp-end"')
    const narrow = drawEdition(c, 'web', undefined, undefined, false, 358)
    expect(narrow).toContain('viewBox="0 0 358 200" width="358" height="200"')
    expect(narrow).not.toContain('class="rp-end"')
    expect(narrow).toMatch(/<span class="rp-legend-item">[^]*?rate 105<\/span>/)
    // Labels along the bottom are as many as fit side by side.
    expect(narrow.match(/y="192" text-anchor="(start|middle|end)" class="rp-axis"/g)!.length).toBeLessThan(wide.match(/y="192" text-anchor="(start|middle|end)" class="rp-axis"/g)!.length + 1)
    // With no width a chart is drawn as before, and scales to its box.
    expect(drawEdition(c, 'web')).toContain('<svg class="rp-chart" viewBox="0 0 640 200" role="img"')
  })

  it('keeps a trend that asks for none of it as it was: its two ends labelled, two gridlines', () => {
    const c = build(fronted('```chart\ntype: trend\ndata: runs\nx: day\ny: n\n```'), { runs: set(['day', 'n'], [['a', 1], ['b', 2], ['c', 3]]) })
    const web = drawEdition(c, 'web')
    expect(web.match(/class="rp-grid"/g)).toHaveLength(2)
    expect(web.match(/class="rp-axis">[abc]</g)).toHaveLength(2)
    expect(web).not.toContain('rp-end')
  })

  it('spreads labels along the bottom and keeps end labels apart', () => {
    expect(labelledPoints(5)).toEqual([0, 1, 2, 3, 4])
    expect(labelledPoints(13)).toEqual([0, 2, 4, 6, 8, 10, 12])
    expect(labelledPoints(12)).toEqual([0, 2, 4, 6, 8, 11])
    expect(endLabelsAt([50, 52, 51], 10, 190)).toEqual([50, 76, 63])
    expect(endLabelsAt([189, 190], 10, 190)).toEqual([177, 190])
  })

  it('heads a table\'s columns in groups, adds its totals over every row kept, and dashes an empty number', () => {
    const rows = [['api', 8, 2, 10], ['web', 1, null, 2], ['cli', 3, 0, 4]]
    const c = build(fronted('```table\ndata: runs\nlimit: 2\ncolumns: [suite, passed, failed, runs]\ngroups:\n  - { title: Results, columns: [passed, failed] }\ntotals:\n  title: All suites\n  columns: { passed: sum, failed: max, runs: { ratio: { of: passed, over: runs } } }\nblanks: dash\n```'), { runs: set(['suite', 'passed', 'failed', 'runs'], rows) })
    expect(c.blocks[0]).toMatchObject({ rows: [['api', '8', '2', '10'], ['web', '1', '', '2']], groups: [{ title: null, span: 1 }, { title: 'Results', span: 2 }, { title: null, span: 1 }], totals: { cells: ['All suites', '12', '2', '75%'], values: [null, 12, 2, 75] }, dashes: [false, true, true, true] })
    const web = drawEdition(c, 'web')
    expect(web).toContain('<tr class="rp-groups">')
    expect(web).toContain('colspan="2" class="rp-group rp-edge"')
    expect(web).toContain('<td class="rp-num rp-edge" title="8"')
    expect(web).toContain('rp-grid-grouped')
    expect(web).toContain('<tfoot><tr class="rp-totals">')
    expect(web).toContain('<td class="rp-blank rp-num" tabindex="-1">')
    const mail = drawEdition(c, 'email')
    expect(mail).toContain('colspan="2"')
    expect(mail).toContain('>All suites</td>')
    expect(mail).toContain('>–</td>')
  })

  it('says a ratio or a mean in its totals as the cells above it where its column names a unit or places, else as a percentage to one place', () => {
    const rows = [['api', 17, 24, 96], ['web', 0, 0, 45]]
    const layout = fronted('```table\ndata: runs\ncolumns: [suite, passed, runs, rate]\ntotals:\n  columns: { passed: { ratio: { of: passed, over: runs } }, rate: avg, runs: { ratio: { of: passed, over: runs } } }\n```')
    const plain = build(layout, { runs: set(['suite', 'passed', 'runs', 'rate'], rows) })
    expect(plain.blocks[0]).toMatchObject({ totals: { cells: ['Total', '70.8%', '70.8%', '70.5'] } })
    const headed: DataSet = { ...set(['suite', 'passed', 'runs', 'rate'], rows), columns: [{ id: 'suite', title: 'suite' }, { id: 'passed', title: 'passed', decimals: 0 }, { id: 'runs', title: 'runs', unit: ' pct' }, { id: 'rate', title: 'rate', unit: '%', decimals: 0 }] }
    const c = build(layout, { runs: headed })
    expect(c.blocks[0]).toMatchObject({ rows: [['api', '17', '24 pct', '96%'], ['web', '0', '0 pct', '45%']], totals: { cells: ['Total', '71%', '70.8 pct', '71%'] } })
    expect(drawEdition(c, 'web')).toContain('>71%<')
    expect(drawEdition(c, 'email')).toContain('>71%</td>')
    expect(drawEdition(c, 'email')).not.toContain('70.8%')
  })

  it('says why its groups or totals do not fit what it shows', () => {
    const data = { runs: set(['suite', 'passed'], [['api', 1]]) }
    expect(build(fronted('```table\ndata: runs\ngroups:\n  - { title: G, columns: [gone] }\n```'), data).blocks[0]).toMatchObject({ gap: 'groups names "gone", a column it does not show' })
    expect(build(fronted('```table\ndata: runs\ntotals: { columns: { suite: sum } }\n```'), data).blocks[0]).toMatchObject({ gap: 'totals names "suite", the first column, which holds the title of the totals row' })
  })

  it('draws a scorecard\'s trend as a line with its last dot in its tone, and its mark as a word in its own column', () => {
    const c = build(fronted('```scorecard\ndata: runs\ncolumns: [rate]\nhealth:\n  rate: { good: 90, bad: 50 }\ntrend: { columns: [m1, m2, m3], as: line, good: 90, bad: 50 }\nmark: { title: Health, names: { good: Healthy, watch: Watch, bad: Act } }\n```'), { runs: set(['team', 'rate', 'm1', 'm2', 'm3'], [['north', 95, 80, null, 95], ['south', 40, 60, 50, 40]]) })
    expect(c.blocks[0]).toMatchObject({ line: true, mark: { title: 'Health', names: { good: 'Healthy', warn: 'Watch', bad: 'Act' } } })
    const web = drawEdition(c, 'web')
    expect(web.match(/<svg class="rp-spark-line" width="90" height="22"/g)).toHaveLength(2)
    expect(web).toContain('rp-spark-dot rp-dot-good')
    expect(web).toContain('rp-spark-dot rp-dot-bad')
    expect(web).toContain('title="Health"><span class="rp-cut">Health</span>')
    expect(web).toContain('<span class="rp-pill rp-tone-good"><span aria-hidden="true">●</span> Healthy</span>')
    expect(web).toMatch(/<th scope="row"[^>]*><div class="rp-cut">north<\/div><\/th>/)
    const mail = drawEdition(c, 'email')
    expect(mail).toContain('■ Act</span>')
    expect(mail).not.toContain('<svg')
  })

  it('writes a stat\'s note under its number, as the ribbon does, and a judged tile with a note wears its tone on its left edge', () => {
    const c = build('---\ndata:\n  runs: { query: q }\n  said: { query: q2 }\n---\n```stats\ndata: runs\nitems:\n  - { name: resolved, of: sum, column: n, good: 10, bad: 2, note: words, data: said }\n  - { name: plain, of: sum, column: n }\n```', { runs: set(['n'], [[3]]), said: set(['n', 'words'], [[5, '4 of 21 resolved'], [1, 'later']]) })
    expect((c.blocks[0] as Extract<EditionBlock, { kind: 'stats' }>).items).toMatchObject([{ name: 'resolved', value: 6, note: '4 of 21 resolved', tone: 'warn' }, { name: 'plain', value: 3 }])
    const web = drawEdition(c, 'web')
    expect(web).toContain('rp-stat rp-stat-edge rp-stat-edge-warn')
    expect(web).toMatch(/<div class="rp-stat-value">6<\/div><div class="rp-stat-note">4 of 21 resolved<\/div>/)
    const mail = drawEdition(c, 'email')
    expect(mail).toContain('border-left:3px solid #9a6700')
    expect(mail.indexOf('4 of 21 resolved')).toBeGreaterThan(mail.indexOf('>6<'))
  })
})

describe('the period a layout names in its words', () => {
  const runs = set(['suite', 'passed'], [['a', 3]])
  const layout = (covers: string) => `---\ncovers: ${covers}\ndata:\n  runs: { query: q }\nwriter: w\n---\n# {{ period.name }} at a glance\n\nWhat {{period.month}} did\nagainst {{ period.previous_month }}, {{ period.year }}.\n\n\`\`\`table\ndata: runs\ntitle: Suites in {{ period.month }}\n\`\`\`\n\`\`\`narrative\ndata: runs\ntitle: What {{ period.month }} said\ninstruction: Say it.\n\`\`\`\n`

  it('fills each name in on the edition of the period it covers', () => {
    const { layout: read, issues } = parseLayout(layout('month'))
    expect(issues).toEqual([])
    const blocks = buildContent(read!, { runs }, new Map([[3, { text: 'Fine.' }]]), null, { title: 'T', number: 1, publishedAt: '2026-12-01T12:00:00Z', period: '2026-11' }).blocks
    expect(blocks[0]).toMatchObject({ kind: 'heading', text: 'November 2026 at a glance' })
    expect(blocks[1]).toMatchObject({ kind: 'text', text: 'What November did\nagainst October, 2026.' })
    expect(blocks[2]).toMatchObject({ kind: 'table', title: 'Suites in November' })
    expect(blocks[3]).toMatchObject({ kind: 'narrative', title: 'What November said', text: 'Fine.' })
  })

  it('names the month a week or a quarter starts in, and January follows December', () => {
    const { layout: read } = parseLayout(layout('week'))
    const head = (period: string) => buildContent(read!, { runs }, new Map(), null, { title: 'T', number: 1, publishedAt: '2026-12-01T12:00:00Z', period }).blocks
    expect(head('2026-W01')[1]).toMatchObject({ text: 'What December did\nagainst November, 2026.' })
    expect(head('2026-W01')[0]).toMatchObject({ text: 'Week 1 of 2026 at a glance' })
    expect(head('2026-Q1')[1]).toMatchObject({ text: 'What January did\nagainst December, 2026.' })
  })

  it('refuses a name on a layout that covers days, and a name it does not know, each on its line', () => {
    const days = parseLayout(layout('7')).issues.map((i) => `${i.line}: ${i.message}`)
    expect(days).toEqual(expect.arrayContaining([
      '7: {{ period.name }} names the period an edition covers, and this layout covers none: say covers: day, week, month, quarter in the front matter',
      '9: {{ period.month }} names the period an edition covers, and this layout covers none: say covers: day, week, month, quarter in the front matter',
      '10: {{ period.previous_month }} names the period an edition covers, and this layout covers none: say covers: day, week, month, quarter in the front matter',
      '14: {{ period.month }} names the period an edition covers, and this layout covers none: say covers: day, week, month, quarter in the front matter',
      '18: {{ period.month }} names the period an edition covers, and this layout covers none: say covers: day, week, month, quarter in the front matter',
    ]))
    const unknown = parseLayout(layout('month').replace('{{ period.year }}', '{{ period.week }}').replace('Suites in {{ period.month }}', 'Suites for {{ team }}')).issues.map((i) => `${i.line}: ${i.message}`)
    expect(unknown).toEqual([
      '10: {{ period.week }} is no name a layout knows: it knows {{ period.name }}, {{ period.month }}, {{ period.previous_month }}, {{ period.year }}',
      '14: {{ team }} is no name a layout knows: it knows {{ period.name }}, {{ period.month }}, {{ period.previous_month }}, {{ period.year }}',
    ])
  })

  const nested = (covers: string) => `---\ncovers: ${covers}\ndata:\n  runs: { query: q }\n---\n\`\`\`stats\ndata: runs\nitems:\n  - { name: passed, of: sum, column: passed, title: \"Passed in {{ period.month }}\" }\n\`\`\`\n\`\`\`table\ndata: runs\ncolumns: [suite, passed, rate]\ngroups:\n  - { title: \"{{ period.month }}\", columns: [passed, rate] }\ntotals:\n  title: \"All of {{ period.year }}\"\n  columns: { passed: sum }\n\`\`\`\n\`\`\`scorecard\ndata: runs\ncolumns: [rate]\nhealth: { rate: { good: 90, bad: 50 } }\ntrend: { columns: [m1, m2], title: \"{{ period.year }}\", as: line }\nmark: { title: \"{{ period.month }}\", names: { good: \"Fine in {{ period.month }}\" } }\n\`\`\`\n`
  const scored = set(['suite', 'passed', 'rate', 'm1', 'm2'], [['a', 3, 95, 90, 95]])

  it('fills each name in on every title a block holds: a stat\'s, a table\'s groups and totals, a scorecard\'s trend and mark', () => {
    const { layout: read, issues } = parseLayout(nested('month'))
    expect(issues).toEqual([])
    const c = buildContent(read!, { runs: scored }, new Map(), null, { title: 'T', number: 1, publishedAt: '2026-12-01T12:00:00Z', period: '2026-11' })
    expect(c.blocks[0]).toMatchObject({ items: [{ title: 'Passed in November' }] })
    expect(c.blocks[1]).toMatchObject({ groups: [{ title: null, span: 1 }, { title: 'November', span: 2 }], totals: { cells: ['All of 2026', '3', ''] } })
    expect(c.blocks[2]).toMatchObject({ trend: '2026', mark: { title: 'November', names: { good: 'Fine in November' } } })
    for (const drawn of [drawEdition(c, 'web'), drawEdition(c, 'email')]) {
      expect(drawn).not.toContain('{{')
      expect(drawn).toContain('Passed in November')
      expect(drawn).toContain('All of 2026')
      expect(drawn).toContain('Fine in November')
      expect(drawn).toMatch(/>2026<\/(th|span)>/)
    }
  })

  it('refuses a name nested in a block on a layout that covers days, and a name it does not know, each on its line', () => {
    expect(parseLayout(nested('7')).issues.map((i) => i.line)).toEqual([9, 15, 17, 24, 25, 25])
    const unknown = parseLayout(nested('month').replace('title: \"{{ period.year }}\", as', 'title: \"{{ period.week }}\", as')).issues.map((i) => `${i.line}: ${i.message}`)
    expect(unknown).toEqual(['24: {{ period.week }} is no name a layout knows: it knows {{ period.name }}, {{ period.month }}, {{ period.previous_month }}, {{ period.year }}'])
  })

  it('leaves words with no name, and an edition of no period, as written', () => {
    const { layout: read } = parseLayout(layout('month'))
    const blocks = buildContent(read!, { runs }, new Map(), null, { title: 'T', number: 1, publishedAt: '2026-12-01T12:00:00Z' }).blocks
    expect(blocks[0]).toMatchObject({ text: '{{ period.name }} at a glance' })
  })
})

describe('a section of an edition', () => {
  const blocks: EditionBlock[] = [
    { kind: 'heading', level: 1, text: 'Quality' },
    { kind: 'heading', level: 2, text: 'Open defects' },
    { kind: 'table', title: 'By owner', columns: ['Owner', 'Open'], rows: [['a | b', '3']], tones: [[null, 'bad']], links: [[[{ url: 'https://tracker.example.org/1', label: 'a | b' }], null]], total: 4 },
    { kind: 'heading', level: 3, text: 'Notes' },
    { kind: 'text', text: 'Watch the backlog.' },
    { kind: 'heading', level: 2, text: 'Releases' },
    { kind: 'text', text: 'Two shipped.' },
  ]

  it('is a heading and what lies under it until one as high, or one block by its title, in any case', () => {
    const open = sectionOf(blocks, 'open-defects')
    expect(open?.title).toBe('Open defects')
    expect(open?.blocks.map((b) => b.kind)).toEqual(['table', 'heading', 'text'])
    expect(sectionOf(blocks, 'by owner')?.blocks).toEqual([expect.objectContaining({ kind: 'table', title: undefined })])
    expect(sectionOf(blocks, 'Shipping')).toBeNull()
  })

  it('draws as Markdown: a cell kept to its cell, its link followable, its mark as a shape, and the rows left out said', () => {
    expect(drawMarkdown(sectionOf(blocks, 'Open defects')!.blocks)).toBe('**By owner**\n\n| Owner | Open |\n| --- | --- |\n| [a \\| b](https://tracker.example.org/1) | ■ 3 |\n\n_1 of 4 rows_\n\n### Notes\n\nWatch the backlog.')
  })
})

describe('a table with no rows', () => {
  const empty: EditionBlock = { kind: 'table', title: 'Open', columns: ['Owner', 'Open'], rows: [], total: 0 }
  const edition = (b: EditionBlock) => ({ title: 'T', number: 1, publishedAt: '2026-12-01T12:00:00Z', blocks: [b] })

  it('says so under its headers on the page, in the mail, and as Markdown', () => {
    expect(drawEdition(edition(empty), 'web')).toContain('<p class="rp-note">No rows this edition.</p>')
    expect(drawEdition(edition(empty), 'email')).toContain('No rows this edition.')
    expect(drawMarkdown([empty])).toContain('| Owner | Open |\n| --- | --- |\nNo rows this edition.')
  })

  it('says nothing where it has rows, or a gap says why it has none', () => {
    expect(drawEdition(edition({ ...empty, rows: [['a', '1']], total: 1 }), 'web')).not.toContain('No rows')
    expect(drawEdition(edition({ ...empty, gap: 'The query failed.' } as EditionBlock), 'web')).not.toContain('No rows')
  })
})

describe('the parts of a drawn edition', () => {
  it('holds each heading with everything under it to the next heading, its note as its lead-in, and nothing before the first heading', () => {
    const { layout } = parseLayout('---\ndata:\n  a: { query: q }\n---\n```stats\ndata: a\nitems: [{ name: n, of: count }]\n```\n## One\n\nA note.\n\n```table\ndata: a\n```\n\nAfter it.\n\n## Two\n\n```table\ndata: a\n```\n')
    const page = drawEdition(buildContent(layout!, { a: set(['x'], [[1]]) }, new Map(), null, { title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z' }), 'web')
    const parts = page.split('<div class="rp-part">')
    expect(parts).toHaveLength(3)
    expect(parts[0]).toContain('data-kind="stats"')
    expect(parts[1]).toMatch(/^<h3 [^>]*>One<\/h3>\n<div class="rp-lead-in"><div class="rp-text"[^>]*><p>A note\.<\/p><\/div><\/div>\n<section [^>]*data-kind="table"/)
    expect(parts[1]).toMatch(/<div class="rp-text"[^>]*><p>After it\.<\/p><\/div><\/div>\n$/)
    expect(parts[2]).toMatch(/^<h3 [^>]*>Two<\/h3>\n<section [^>]*data-kind="table"/)
    expect(drawEdition(buildContent(layout!, { a: set(['x'], [[1]]) }, new Map(), null, { title: 'T', number: 1, publishedAt: '2026-11-18T12:00:00Z' }), 'email')).not.toContain('rp-part')
  })
})

describe('the chart parts a layout draws', () => {
  const weeks: DataSet = {
    columns: [{ id: 'week', title: 'Week' }, { id: 'built', title: 'Built' }, { id: 'fixed', title: 'Fixed' }, { id: 'rate', title: 'Rate' }],
    rows: [['2026-03-02', 10, 4, 0.6], ['2026-03-09', 12, 6, 0.7], ['2026-03-16', 8, 9, 0.8]],
    total: 3,
    truncated: false,
  }
  const teams: DataSet = {
    columns: [{ id: 'team', title: 'Team' }, { id: 'code', title: 'Code' }, { id: 'used', title: 'Used' }, { id: 'build', title: 'Build' }, { id: 'run', title: 'Run' }, { id: 'w1', title: 'W1' }, { id: 'w2', title: 'W2' }, { id: 'w3', title: 'W3' }],
    rows: [['Atlas', 'ATL-1', 0.9, 30, 10, 1, 3, 2], ['Borealis', 'BOR-2', 0.5, 5, 15, 4, 2, 1]],
    total: 2,
    truncated: false,
  }
  const head = { title: 'T', number: 1, publishedAt: '2026-03-20T12:00:00Z' }
  const declared = '---\ndata:\n  weeks: { query: q1 }\n  teams: { query: q2 }\n  w: { query: q3 }\n---\n'
  const all = declared + [
    '```stats',
    'data: weeks',
    'items:',
    '  - { name: built, title: Built, of: last, column: built, spark: built }',
    '```',
    '```chart',
    'type: trend',
    'data: weeks',
    'x: week',
    'y: [rate]',
    'lines:',
    '  - { y: 0.75, label: Target }',
    '  - { x: 2026-03-09, label: Launch }',
    '```',
    '```chart',
    'type: bars',
    'direction: columns',
    'data: weeks',
    'x: week',
    'y: [built, fixed]',
    'lines: [{ y: 15, label: Ceiling }]',
    '```',
    '```table',
    'data: teams',
    'columns: [team, code, used, build, w1]',
    'cells:',
    '  code: { as: code }',
    '  used: { as: bar, max: 1, target: 0.8 }',
    '  build: { as: split, from: [build, run], colors: [blue, gold] }',
    '  w1: { as: spark, from: [w1, w2, w3] }',
    '```',
    '```scorecard',
    'data: teams',
    'label: team',
    'columns: [used, code]',
    'cells:',
    '  used: { as: bar, target: 0.8 }',
    '  code: { as: code }',
    '```',
  ].join('\n')

  it('reads every part, and writes it back as it read it', () => {
    const { layout, issues } = parseLayout(all)
    expect(issues).toEqual([])
    expect(layout!.blocks[0]).toMatchObject({ items: [{ spark: 'built' }] })
    expect(layout!.blocks[1]).toMatchObject({ lines: [{ y: 0.75, label: 'Target' }, { x: '2026-03-09', label: 'Launch' }] })
    expect(layout!.blocks[2]).toMatchObject({ direction: 'columns', lines: [{ y: 15, label: 'Ceiling' }] })
    expect(layout!.blocks[3]).toMatchObject({ cells: { code: { as: 'code' }, used: { as: 'bar', max: 1, target: 0.8 }, build: { as: 'split', from: ['build', 'run'], colors: ['blue', 'gold'] }, w1: { as: 'spark', from: ['w1', 'w2', 'w3'] } } })
    const again = parseLayout(printLayout(layout!))
    expect(again.issues).toEqual([])
    expect(again.layout!.blocks.map(({ line: _l, ...b }) => b)).toEqual(layout!.blocks.map(({ line: _l, ...b }) => b))
  })

  it('names each part said wrongly, on its own line', () => {
    const said = parseLayout(declared + [
      '```chart',
      'type: bars',
      'data: weeks',
      'lines: [{ y: 1 }]',
      '```',
      '```chart',
      'type: trend',
      'data: weeks',
      'direction: columns',
      'lines:',
      '  - { y: high }',
      '  - { x: 2026-03-09 }',
      '  - { x: 1, y: 2, label: Both }',
      '```',
      '```table',
      'data: teams',
      'columns: [team]',
      'cells:',
      '  used: { as: bar }',
      '  team: { as: dial }',
      '```',
      '```scorecard',
      'data: teams',
      'label: team',
      'cells:',
      '  team: { as: code }',
      '  used: { as: split, from: [build] }',
      '  run: { as: bar, max: 0 }',
      '```',
      '```stats',
      'data: weeks',
      'items: [{ name: a, of: sum, column: built, spark: [built] }]',
      '```',
    ].join('\n')).issues.map((i) => `${i.line}: ${i.message}`)
    expect(said).toEqual(expect.arrayContaining([
      '10: chart block: lines go on a chart with an axis: a trend, or bars drawn as columns (direction: columns)',
      '15: chart block: direction is rows or columns, on a bars chart: columns stand each row\'s bar upright over a bottom axis, as one a week',
      '17: chart block: lines: line 1: y is a number on the chart\'s axis, such as 0.75 for a target of 75%, or { column, of }, a value of the chart\'s data set',
      '18: chart block: lines: line 2: a line at a point along the bottom says why with a label',
      '19: chart block: lines: line 3 names one place: y, a value its axis reads; x, the point along the bottom whose x says it; or changes, a column whose every change of value it marks',
      '25: table block: cells: "used" is not among the columns the block shows: team',
      '26: table block: cells: "team": as is bar, split, spark, code, change; or leave as out for plain words and name dot (a coloured square before them), tag (a chip after them), tone (a column of good, watch, or bad they are written in), strong (a column whose true value writes them bold), or note (a column whose words stand under them, after before)',
      '32: scorecard block: cells: "team" is the scorecard\'s label, which names each row; it takes only tag, a chip after its words, and note with before, a second line under them',
      '33: scorecard block: cells: "used": from is a list of at least two number columns of the same row, the parts of its bar',
      '34: scorecard block: cells: "run": max is the number a full bar stands for, above zero; left out, the column\'s largest shown',
      '38: stats item 1: spark is editions, the number\'s own values across the report\'s editions, or a number column of its data set drawn oldest row first, bare or as { column }',
    ]))
    expect(parseLayout(declared + '```chart\ntype: trend\ndata: w\nlines: [{ y: 1, colour: red }]\n```').issues.map((i) => i.message)).toEqual(['chart block: lines: line 1: unknown "colour"; it takes x, y, changes, label'])
  })

  const content = () => buildContent(parseLayout(all).layout!, { weeks, teams }, new Map(), null, head)

  it('keeps what each part draws: the spark, the lines by the point they mark, the columns, and each drawn cell\'s numbers', () => {
    const [stats, trend, columns, table, card] = content().blocks
    expect(stats).toMatchObject({ items: [{ value: 8, spark: [10, 12, 8] }] })
    expect(trend).toMatchObject({ lines: [{ y: 0.75, label: 'Target' }, { at: 1, label: 'Launch' }] })
    expect(columns).toMatchObject({ columns: true, stacked: true, lines: [{ y: 15, label: 'Ceiling' }] })
    expect(table).toMatchObject({ rows: [['Atlas', 'ATL-1', '0.9', '30', '1'], ['Borealis', 'BOR-2', '0.5', '5', '4']], cells: [null, { as: 'code' }, { as: 'bar', max: 1, target: 0.8 }, { as: 'split', parts: ['Build', 'Run'], colors: ['blue', 'gold'] }, { as: 'spark' }], drawn: [[null, null, [0.9], [30, 10], [1, 3, 2]], [null, null, [0.5], [5, 15], [4, 2, 1]]] })
    expect(card).toMatchObject({ cells: [{ as: 'bar', max: 0.9, target: 0.8 }, { as: 'code' }], rows: [{ cells: [{ text: '0.9', values: [0.9] }, { text: 'ATL-1' }] }, { cells: [{ values: [0.5] }, {}] }] })
  })

  it('leaves out a line at a point the edition has not, and draws a layout with none as before', () => {
    const { layout } = parseLayout(declared + '```chart\ntype: trend\ndata: weeks\nx: week\ny: [rate]\nlines: [{ x: 2025-01-01, label: Gone }]\n```')
    const chart = buildContent(layout!, { weeks }, new Map(), null, head).blocks[0]
    expect(chart).not.toHaveProperty('lines')
  })

  it('draws every part on the page, each said in words to a reader who hears it', () => {
    const page = drawEdition(content(), 'web')
    expect(page).toContain('class="rp-stat-spark"')
    expect(page).toMatch(/<line [^>]*class="rp-ref"\/><rect [^>]*class="rp-ref-ground"\/><text [^>]*class="rp-ref-label">Target<\/text>/)
    expect(page).toContain('>Launch</text>')
    expect(page).toMatch(/aria-label="Rate: 0\.6 on 2026-03-02 to 0\.8 on 2026-03-16, by Week\. Target at 0\.75\. 2026-03-09: Launch"/)
    expect(page).toContain('>Ceiling</text>')
    expect(page.match(/<g><title>/g)?.length).toBe(3)
    expect(page).toContain('<code class="rp-code">ATL-1</code>')
    expect(page).toMatch(/<span class="rp-meter-fill" style="width:90\.0%"><\/span><span class="rp-meter-tick" style="left:80\.0%"><\/span>/)
    expect(page).toMatch(/class="rp-split" role="img" aria-label="Build: 30, Run: 10"/)
    expect(page).toContain('<span class="rp-legend-item"><span class="rp-key" style="background:')
    expect(page).toMatch(/<svg class="rp-spark-line" width="64"/)
  })

  it('draws a trend in a mail as the page\'s picture with its lines in it, the rest as table cells, and in Markdown as plain values', () => {
    const pictures: string[] = []
    const mail = drawEdition(content(), 'email', undefined, undefined, false, undefined, (svg) => { pictures.push(svg); return `cid:p${pictures.length}` })
    expect(mail).not.toContain('<svg')
    const trend = pictures.find((p) => p.includes('>Launch</text>'))!
    expect(trend).toContain('>Target</text>')
    expect(trend).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="480" height="200"[^>]*><rect width="480" height="200" fill="#ffffff"\/>/)
    expect(trend).not.toContain('class=')
    expect(mail).toMatch(/<img src="cid:p\d" width="600" height="250" alt="Rate: 0\.6 on 2026-03-02 to 0\.8 on 2026-03-16, by Week\. Target at 0\.75\. 2026-03-09: Launch" style="display:block;border:0;outline:none;width:100%;max-width:600px;height:auto">/)
    expect(mail).not.toContain('┄ Target: 0.75')
    expect(mail).toContain('┄ Ceiling: 15')
    expect(mail).toMatch(/<code style="font-family:Menlo[^"]*">ATL-1<\/code>/)
    const md = drawMarkdown(content().blocks)
    expect(md).toContain('| Atlas | `ATL-1` | 0.9 | 30 | 1 |')
    expect(md).toContain('_Target: 0.75 · 2026-03-09: Launch_')
  })
})

describe('a cell that draws in a table of rows', () => {
  it('is marked as drawn, so it reads from the left whatever its value says', () => {
    const page = drawEdition({ title: 'T', number: 1, publishedAt: '2026-03-20T12:00:00Z', blocks: [{ kind: 'table', columns: ['Used'], rows: [['81%']], total: 1, cells: [{ as: 'bar', max: 1 }], drawn: [[[0.81]]] }] }, 'web')
    expect(page).toMatch(/<td class="rp-drawn"/)
  })
})

describe('the chart parts of a second round', () => {
  const weeks: DataSet = {
    columns: [{ id: 'week', title: 'Week' }, { id: 'hours', title: 'Hours' }, { id: 'before', title: 'A year before' }, { id: 'open', title: 'Open' }, { id: 'worked', title: 'Worked' }],
    rows: [['2026-03-02', 30, 28, 60, 38], ['2026-03-09', 34, 31, 60, null], ['2026-03-16', 36, 30, 62, 40]],
    total: 3,
    truncated: false,
  }
  const teams: DataSet = {
    columns: [{ id: 'team', title: 'Team' }, { id: 'hours', title: 'Hours' }, { id: 'tint', title: 'Tint' }, { id: 'codes', title: 'Codes' }, { id: 'about', title: 'About' }],
    rows: [['Atlas', 40, 'blue', 'ATL-1, ATL-2', 'Builds the north wing and keeps its lights on through the winter'], ['Other', 12, 'grey', '', 'Everything else'], ['Borealis', 20, 'mauve', 'BOR-1', 'Runs the south yard']],
    total: 3,
    truncated: false,
  }
  const head = { title: 'T', number: 1, publishedAt: '2026-03-20T12:00:00Z' }
  const declared = '---\ndata:\n  weeks: { query: q1 }\n  teams: { query: q2 }\n---\n'
  const fence = (kind: string, ...lines: string[]) => ['```' + kind, ...lines, '```'].join('\n')
  const built = (text: string) => {
    const { layout, issues } = parseLayout(declared + text)
    expect(issues).toEqual([])
    return buildContent(layout!, { weeks, teams }, new Map(), null, head).blocks[0]!
  }
  const problems = (text: string) => parseLayout(declared + text).issues.map((i) => i.message)

  it('draws a dashed series dashed, with a dashed key, and says so to a reader who hears it', () => {
    const b = built(fence('chart', 'type: trend', 'data: weeks', 'x: week', 'y: [hours, before]', 'dashed: [before]'))
    expect(b).toMatchObject({ dashed: [1] })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page.match(/stroke-dasharray="6 4"/g)).toHaveLength(1)
    expect(page).toContain('stroke-dasharray="4 3"')
    expect(page).toContain('A year before (dashed)')
  })

  it('refuses a dashed column that is not among y, and dashed on a chart other than a trend', () => {
    expect(problems(fence('chart', 'type: trend', 'data: weeks', 'x: week', 'y: [hours]', 'dashed: [before]'))).toEqual([expect.stringContaining('dashed names columns of y')])
    expect(problems(fence('chart', 'type: bars', 'data: weeks', 'x: week', 'y: [hours]', 'dashed: [hours]'))).toEqual([expect.stringContaining('dashed goes on a trend chart')])
  })

  it('writes a second number after the first with a slash, its change still the first one\'s', () => {
    const b = built(fence('stats', 'data: weeks', 'items:', '  - { name: hours, of: sum, column: hours, unit: " h", also: { column: open, unit: " h" }, better: up }'))
    expect(b).toMatchObject({ items: [{ value: 100, also: { value: 182, unit: ' h' } }] })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toContain('100 h<span class="rp-stat-also">/ 182 h</span>')
    expect(drawEdition({ ...head, blocks: [b] }, 'email')).toContain('white-space:nowrap">/ 182 h')
    expect(drawMarkdown([b])).toContain('**hours**: 100 h / 182 h')
  })

  it('takes also as a bare column, said as the first number is', () => {
    const b = built(fence('stats', 'data: weeks', 'items:', '  - { name: hours, of: last, column: hours, unit: " h", also: open }'))
    expect(b).toMatchObject({ items: [{ value: 36, also: { value: 62, unit: ' h' } }] })
  })

  it('draws a lead item larger, and refuses a second lead in one block', () => {
    const b = built(fence('stats', 'data: weeks', 'items:', '  - { name: hours, of: last, column: hours, lead: true, spark: hours }', '  - { name: open, of: last, column: open }'))
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page.match(/rp-stat-lead/g)).toHaveLength(1)
    expect(page).toContain('rp-stat-spark')
    expect(problems(fence('stats', 'data: weeks', 'items:', '  - { name: a, of: last, column: hours, lead: true }', '  - { name: b, of: last, column: open, lead: true }'))).toEqual([expect.stringContaining('one lead item')])
  })

  it('puts a line at a value of the chart\'s own data, and leaves it out where the data holds none', () => {
    const at = built(fence('chart', 'type: bars', 'direction: columns', 'data: weeks', 'x: week', 'y: [hours]', 'lines: [{ y: { column: worked, of: first }, label: Worked a week }]'))
    expect(at).toMatchObject({ lines: [{ y: 38, label: 'Worked a week' }] })
    const empty: DataSet = { ...weeks, rows: weeks.rows.map((r) => [...r.slice(0, 4), null]) }
    const { layout } = parseLayout(declared + fence('chart', 'type: trend', 'data: weeks', 'x: week', 'y: [hours]', 'lines: [{ y: { column: worked }, label: Worked }]'))
    expect(buildContent(layout!, { weeks: empty }, new Map(), null, head).blocks[0]).not.toHaveProperty('lines')
  })

  it('refuses a line whose value reads a count', () => {
    expect(problems(fence('chart', 'type: trend', 'data: weeks', 'x: week', 'y: [hours]', 'lines: [{ y: { column: worked, of: count } }]'))).toEqual([expect.stringContaining('of is one of sum')])
  })

  it('colours each bar of a row by its colour word, a word it does not know leaving the default', () => {
    const b = built(fence('chart', 'type: bars', 'data: teams', 'x: team', 'y: hours', 'color: tint'))
    expect(b).toMatchObject({ tints: ['blue', 'plain', null] })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toContain('rp-bar rp-fill-plain')
    expect(page.match(/class="rp-bar"/g)).toHaveLength(2)
  })

  it('refuses color on bars of several columns or bars drawn as columns', () => {
    expect(problems(fence('chart', 'type: bars', 'direction: columns', 'data: teams', 'x: team', 'y: hours', 'color: tint'))).toEqual([expect.stringContaining('color goes on bars drawn as rows')])
  })

  it('draws a chip for each code a cell holds, and the codes as code in Markdown', () => {
    const b = built(fence('table', 'data: teams', 'columns: [team, codes]', 'cells:', '  codes: { as: code, split: ", " }'))
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toContain('<code class="rp-code">ATL-1</code> <code class="rp-code">ATL-2</code>')
    expect(drawMarkdown([b])).toContain('`ATL-1`, `ATL-2`')
  })

  it('never lets a code column give back past its widest chip, nor a wrapped column past its longest word', () => {
    const b = built(fence('table', 'data: teams', 'columns: [team, codes, about]', 'cells:', '  codes: { as: code, split: ", " }', 'wrap: [team, codes, about]'))
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    const floors = [...page.matchAll(/title="([^"]+)"><span class="rp-cut">/g)].map((m) => m[1])
    expect(floors).toEqual(['Team', 'Codes', 'About'])
    const floor = (name: string) => Number(new RegExp(`data-floor="(\\d+)"[^>]*title="${name}"`).exec(page)?.[1])
    // A chip of five characters, in its face, its padding, and the cell's.
    expect(floor('Codes')).toBeGreaterThanOrEqual(5 * 7 + 8 + 18)
    // A wrapped column gives back to its longest word, never a fixed width.
    const longest = Math.max(...(b.kind === 'table' ? b.rows : []).flatMap((r) => (r[2] ?? '').split(/\s+/).map((w) => w.length)))
    expect(floor('About')).toBe(Math.round(longest * 7.2) + 18)
  })

  it('fits a scorecard as a table: its label names each row, and its trend keeps its width', () => {
    const b = built(fence('scorecard', 'data: teams', 'label: team', 'columns: [hours]', 'trend: { columns: [hours, hours], as: line }'))
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toContain('<table class="rp-table rp-grid rp-score"')
    expect(page).toMatch(/<th scope="row"[^>]*tabindex="0"><div class="rp-cut">/)
    expect(page).toMatch(/data-give="draw" data-floor="108"/)
  })

  it('draws a square of the row\'s colour before a plain cell\'s words, none where the row names no colour', () => {
    const b = built(fence('table', 'data: teams', 'columns: [team, hours]', 'cells:', '  team: { dot: tint }'))
    expect(b).toMatchObject({ tints: [['blue', null], ['plain', null], [null, null]] })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page.match(/class="rp-dot/g)).toHaveLength(2)
    expect(drawEdition({ ...head, blocks: [b] }, 'email')).toContain('width:9px;height:9px')
  })

  it('opens the columns a layout names to wrap wider, and wraps every other text column too', () => {
    const b = built(fence('table', 'data: teams', 'columns: [team, about]', 'wrap: [about]'))
    expect(b).toMatchObject({ wraps: [false, true] })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page.match(/class="rp-wrap"/g)).toHaveLength(6)
    expect(page).not.toContain('aria-expanded')
    const width = Number(page.match(/data-width="(\d+)"/g)![1]!.match(/\d+/)![0])
    expect(width).toBeGreaterThanOrEqual(200)
    expect(width).toBeLessThanOrEqual(360)
  })

  it('refuses a wrap of a column the block does not show', () => {
    expect(problems(fence('table', 'data: teams', 'columns: [team]', 'wrap: [about]'))).toEqual([expect.stringContaining('wrap names columns the block shows')])
  })

  it('reads every new option and writes it back as it read it', () => {
    const text = declared + [
      fence('stats', 'data: weeks', 'items:', '  - { name: hours, of: sum, column: hours, also: { column: open, unit: " h" }, lead: true }'),
      fence('chart', 'type: trend', 'data: weeks', 'x: week', 'y: [hours, before]', 'dashed: [before]', 'lines: [{ y: { column: worked, of: max }, label: Most }]'),
      fence('chart', 'type: bars', 'data: teams', 'x: team', 'y: hours', 'color: tint'),
      fence('table', 'data: teams', 'columns: [team, codes, about]', 'cells:', '  team: { dot: tint }', '  codes: { as: code, split: ", " }', 'wrap: [about]'),
      fence('scorecard', 'data: teams', 'label: team', 'columns: [hours, about]', 'wrap: [about]'),
    ].join('\n')
    const { layout, issues } = parseLayout(text)
    expect(issues).toEqual([])
    const again = parseLayout(printLayout(draftOf(layout!)))
    expect(again.issues).toEqual([])
    expect(draftOf(again.layout!)).toEqual(draftOf(layout!))
  })

  it('draws a layout that asks for none of them as before', () => {
    const b = built(fence('table', 'data: teams', 'columns: [team, about]'))
    expect(b).not.toHaveProperty('wraps')
    expect(b).not.toHaveProperty('tints')
    expect(drawEdition({ ...head, blocks: [b] }, 'web')).not.toMatch(/rp-dot/)
  })
})

describe('the chart parts of a third round', () => {
  const teams: DataSet = {
    columns: [{ id: 'team', title: 'Team' }, { id: 'stage', title: 'Stage' }, { id: 'tint', title: 'Tint' }, { id: 'approved', title: 'Approved' }, { id: 'waiting', title: 'Waiting' }, { id: 'about', title: 'About' }],
    rows: [['Atlas', 'Pilot', 'blue', 400, 30, 'Builds the north wing'], ['Borealis', null, 'teal', 12, 1, 'Runs the south yard']],
    total: 2,
    truncated: false,
  }
  const head = { title: 'T', number: 1, publishedAt: '2026-03-20T12:00:00Z' }
  const declared = '---\ndata:\n  teams: { query: q1 }\n---\n'
  const fence = (kind: string, ...lines: string[]) => ['```' + kind, ...lines, '```'].join('\n')
  const built = (text: string) => {
    const { layout, issues } = parseLayout(declared + text)
    expect(issues).toEqual([])
    return buildContent(layout!, { teams }, new Map(), null, head).blocks[0]!
  }
  const problems = (text: string) => parseLayout(declared + text).issues.map((i) => i.message)

  it('draws a chip of the row\'s words after a cell\'s own, beside its dot, and none where the row holds none', () => {
    const b = built(fence('table', 'data: teams', 'columns: [team, about]', 'cells:', '  team: { dot: tint, tag: stage }'))
    expect(b).toMatchObject({ cells: [{ as: 'tag', dot: true }, null], tags: [['Pilot', null], [null, null]] })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page.match(/class="rp-tag"/g)).toHaveLength(1)
    expect(page).toContain('<span class="rp-tag-words">Atlas</span><span class="rp-tag">Pilot</span>')
    expect(page.match(/class="rp-dot/g)).toHaveLength(2)
    expect(drawEdition({ ...head, blocks: [b] }, 'email')).toContain('>Pilot</span>')
    expect(drawMarkdown([b])).toContain('| Atlas | Builds the north wing |')
  })

  it('draws a chip after a scorecard\'s label, which takes nothing else', () => {
    const b = built(fence('scorecard', 'data: teams', 'label: team', 'columns: [about]', 'cells:', '  team: { tag: stage }'))
    expect(b).toMatchObject({ rows: [{ label: 'Atlas', tag: 'Pilot' }, { label: 'Borealis' }] })
    expect(drawEdition({ ...head, blocks: [b] }, 'web')).toContain('Atlas <span class="rp-tag">Pilot</span></div></th>')
    expect(problems(fence('scorecard', 'data: teams', 'label: team', 'columns: [about]', 'cells:', '  team: { dot: tint }'))).toEqual([expect.stringContaining('takes only tag, a chip after its words, and note')])
  })

  it('writes each part\'s total after its name in a stacked chart\'s key, when the layout asks', () => {
    const b = built(fence('chart', 'type: bars', 'data: teams', 'x: team', 'y: [approved, waiting]', 'key: amounts'))
    expect(b).toMatchObject({ amounts: [412, 31] })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toContain('Approved <b class="rp-key-amount">412</b>')
    expect(page).toContain('Waiting <b class="rp-key-amount">31</b>')
    expect(drawEdition({ ...head, blocks: [b] }, 'email')).toMatch(/Approved <b[^>]*>412<\/b> &nbsp;·&nbsp; /)
    expect(drawEdition({ ...head, blocks: [built(fence('chart', 'type: bars', 'data: teams', 'x: team', 'y: [approved, waiting]'))] }, 'web')).not.toContain('rp-key-amount')
  })

  it('refuses a key of amounts on bars of one column, and any other key', () => {
    expect(problems(fence('chart', 'type: bars', 'data: teams', 'x: team', 'y: approved', 'key: amounts'))).toEqual([expect.stringContaining('key goes on bars of several y columns')])
    expect(problems(fence('chart', 'type: bars', 'data: teams', 'x: team', 'y: [approved, waiting]', 'key: totals'))).toEqual([expect.stringContaining('key is amounts')])
  })

  it('reads back every new option as it was written', () => {
    const text = declared + [fence('table', 'data: teams', 'columns: [team, about]', 'cells:', '  team: { dot: tint, tag: stage }'), fence('chart', 'type: bars', 'data: teams', 'x: team', 'y: [approved, waiting]', 'key: amounts')].join('\n\n')
    const first = parseLayout(text).layout!
    expect(draftOf(parseLayout(printLayout(draftOf(first))).layout!)).toEqual(draftOf(first))
  })

  it('tells the page which columns of a table give width back to fit it: a drawn cell down to its floor, then text, which wraps, never a number', () => {
    const b = built(fence('table', 'data: teams', 'columns: [team, approved, about, waiting]', 'cells:', '  waiting: { as: bar }', 'wrap: [about]'))
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect([...page.matchAll(/data-give="(\w+)"/g)].map((m) => m[1])).toEqual(['wrap', 'keep', 'wrap', 'draw'])
    expect(page).toMatch(/data-give="draw" data-floor="\d+"/)
  })

  it('opens a column of numbers as wide as its widest value or its header\'s widest word, the header wrapping at its spaces', () => {
    expect(numberWidth('Hours', ['1,234,567.89', '3'])).toBeGreaterThanOrEqual(12 * 7)
    expect(numberWidth('Four weeks before', ['3'])).toBe(headWidth('Four weeks before'))
    expect(headWidth('Four weeks before')).toBeLessThan(72)
    expect(headChars('Four weeks before')).toBe(6)
    // A header of many short words wraps to three lines at most.
    expect(headChars('a b c d e f g h i j k l')).toBe(8)
  })

  it('shows every row of a table up to forty, and holds a longer one in a box that scrolls under its header', () => {
    const short = built(fence('table', 'data: teams', 'columns: [team, approved]')) as Extract<EditionBlock, { kind: 'table' }>
    expect(drawEdition({ ...head, blocks: [short] }, 'web')).toContain('<div class="rp-grid-box"><table')
    const long = { ...short, rows: Array.from({ length: GRID_ROWS_WHOLE + 1 }, (_v, i) => [`Team ${i}`, String(i)]) }
    expect(drawEdition({ ...head, blocks: [long] }, 'web')).toContain('<div class="rp-grid-box rp-grid-long"><table')
    const whole = { ...short, rows: Array.from({ length: GRID_ROWS_WHOLE }, (_v, i) => [`Team ${i}`, String(i)]) }
    expect(drawEdition({ ...head, blocks: [whole] }, 'web')).not.toContain('rp-grid-long')
  })
})

describe('the chart parts of a fourth round', () => {
  const crews: DataSet = {
    columns: [{ id: 'crew', title: 'Crew' }, { id: 'shift', title: 'Shift' }, { id: 'planned', title: 'Planned' }, { id: 'unplanned', title: 'Unplanned' }, { id: 'change', title: 'Change', decimals: 1 }, { id: 'fall', title: 'Fall' }, { id: 'below', title: 'Below' }, { id: 'cost', title: 'Cost', format: { kind: 'currency', currency: 'USD' } }],
    rows: [['North yard', 'Night', 40, 6, 12.5, 'good', false, 1200], ['South yard', null, 30, 12, -4.25, 'BAD', true, -300], ['East dock', 'Day', 20, 2, 0, null, 0, 0]],
    total: 3,
    truncated: false,
  }
  const hours: DataSet = {
    columns: [{ id: 'kind', title: 'Kind' }, { id: 'hours', title: 'Hours' }],
    rows: [['Planned', 90], ['Unplanned', 20], ['Training', 10]],
    total: 3,
    truncated: false,
  }
  const head = { title: 'T', number: 1, publishedAt: '2026-03-20T12:00:00Z' }
  const declared = '---\ndata:\n  crews: { query: q1 }\n  hours: { query: q2 }\n---\n'
  const fence = (kind: string, ...lines: string[]) => ['```' + kind, ...lines, '```'].join('\n')
  const built = (text: string) => {
    const { layout, issues } = parseLayout(declared + text)
    expect(issues).toEqual([])
    return buildContent(layout!, { crews, hours }, new Map(), null, head).blocks[0]!
  }
  const problems = (text: string) => parseLayout(declared + text).issues.map((i) => i.message)
  const flow = (...more: string[]) => fence('flow', ...more, 'links:', '  - { data: hours, from: "All hours", to: kind, value: hours }')

  it('colours the nodes a flow names, and the bands that leave or enter them, and leaves the rest the palette', () => {
    const b = built(flow('colors: { Planned: blue, Unplanned: orange }'))
    expect(b).toMatchObject({ nodes: [{ name: 'All hours' }, { name: 'Planned', color: 'blue' }, { name: 'Unplanned', color: 'orange' }, { name: 'Training' }] })
    expect((b as { nodes: { color?: string }[] }).nodes[3]).not.toHaveProperty('color')
    const band = (page: string, to: string) => page.match(new RegExp(`fill="([^"]*)" fill-opacity="0.38" class="rp-flow-band"><title>All hours → ${to}`))?.[1]
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    // The source has no colour of its own: a band into a coloured node takes that node's, and the rest the source's palette colour,
    // which passes over the colours the layout named, so the plain source never reads as Planned.
    expect(band(page, 'Unplanned')).toBe('var(--color-v-orange)')
    expect(band(page, 'Training')).toBe('var(--color-v-green)')
    expect(page).toMatch(/fill="var\(--color-v-green\)"><title>All hours: 120/)
    expect(page).toMatch(/fill="var\(--color-orbit\)"><title>Planned: 90/)
    expect(drawEdition({ ...head, blocks: [b] }, 'email')).toContain('bgcolor="#bc4c00"')
    expect(drawEdition({ ...head, blocks: [built(flow())] }, 'web')).not.toContain('--color-ink-500')
  })

  it('colours a band by the end it enters where the layout names both', () => {
    const b = built(flow('colors: { Planned: blue, "All hours": plain }'))
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toMatch(/fill="var\(--color-orbit\)" fill-opacity="0.38" class="rp-flow-band"><title>All hours → Planned/)
    expect(page).toMatch(/fill="var\(--color-ink-500\)"><title>All hours: 120/)
    expect(drawEdition({ ...head, blocks: [b] }, 'email')).toMatch(/→ Planned<\/td><td[^>]*><table[^>]*><tr><td bgcolor="#0969da"/)
  })

  it('draws a node named plain in plain ink, and plain the bands whose only named end it is', () => {
    const b = built(flow('colors: { "All hours": plain }'))
    expect((b as { nodes: { name: string; color?: string }[] }).nodes[0]).toMatchObject({ name: 'All hours', color: 'plain' })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    for (const to of ['Planned', 'Unplanned', 'Training']) expect(page).toMatch(new RegExp(`fill="var\\(--color-ink-500\\)" fill-opacity="0.38" class="rp-flow-band"><title>All hours → ${to}`))
    expect(drawEdition({ ...head, blocks: [b] }, 'email')).toMatch(/→ Training<\/td><td[^>]*><table[^>]*><tr><td bgcolor="#8c959f"/)
    expect(problems(flow('colors: { "All hours": plain }'))).toEqual([])
  })

  it('refuses a flow colour that is no colour word', () => {
    expect(problems(flow('colors: { Planned: mauve }'))).toEqual([expect.stringContaining('colors of "Planned" is a role')])
    expect(problems(flow('colors: [blue]'))).toEqual([expect.stringContaining('colors is a map of node names')])
  })

  it('draws a chip before each row\'s label on bars of rows, one series, stacked, or grouped, and none where the row holds none', () => {
    for (const y of ['y: planned', 'y: [planned, unplanned]', 'y: [planned, unplanned]\nstack: false']) {
      const b = built(fence('chart', 'type: bars', 'data: crews', 'x: crew', y, 'tag: shift'))
      expect(b).toMatchObject({ tags: ['Night', null, 'Day'] })
      const page = drawEdition({ ...head, blocks: [b] }, 'web')
      expect(page).toContain('<div class="rp-bar-label rp-bar-tagged" title="Night: North yard"><span class="rp-tag">Night</span><span class="rp-bar-words">North yard</span></div>')
      expect(page).toContain('<div class="rp-bar-label rp-bar-tagged" title="South yard"><span class="rp-bar-words">South yard</span></div>')
      expect(drawEdition({ ...head, blocks: [b] }, 'email')).toMatch(/>Night<\/span>&nbsp;North yard/)
      expect(drawMarkdown([b])).not.toContain('Night')
    }
    expect(drawEdition({ ...head, blocks: [built(fence('chart', 'type: bars', 'data: crews', 'x: crew', 'y: planned'))] }, 'web')).not.toContain('rp-bar-tagged')
  })

  it('refuses a chip on a chart with no row labels', () => {
    expect(problems(fence('chart', 'type: bars', 'direction: columns', 'data: crews', 'x: crew', 'y: planned', 'tag: shift'))).toEqual([expect.stringContaining('tag goes on bars drawn as rows')])
    expect(problems(fence('chart', 'type: trend', 'data: crews', 'x: crew', 'y: planned', 'tag: shift'))).toEqual([expect.stringContaining('tag goes on bars drawn as rows')])
  })

  it('writes a plain cell in the tone and the weight its row names, beside a tag, and no mark', () => {
    const b = built(fence('table', 'data: crews', 'columns: [crew, change]', 'cells:', '  crew: { strong: below, tag: shift }', '  change: { tone: fall }'))
    expect(b).toMatchObject({ cells: [{ as: 'tag' }, null], looks: [[null, { ink: 'good' }], [{ strong: true }, { ink: 'bad' }], [null, null]] })
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toContain('<span class="rp-ink-bad">-4.3</span>')
    expect(page).toContain('<span class="rp-strong">South yard</span>')
    expect(page).not.toMatch(/rp-mark/)
    // A column that only takes a tone still lines up as numbers.
    expect(page).toMatch(/<td class="rp-num"[^>]*><div class="rp-cut"><span class="rp-ink-good">12.5<\/span>/)
    const mail = drawEdition({ ...head, blocks: [b] }, 'email')
    expect(mail).toContain('color:#cf222e">-4.3</td>')
    expect(mail).toContain('font-weight:700"><span style="white-space:nowrap">South</span> yard</td>')
    expect(drawMarkdown([b])).toContain('| South yard | -4.3 |')
  })

  it('takes a tone and a weight on a scorecard\'s cells too', () => {
    const b = built(fence('scorecard', 'data: crews', 'label: crew', 'columns: [change]', 'cells:', '  change: { tone: fall, strong: below }'))
    expect(b).toMatchObject({ rows: [{ cells: [{ look: { ink: 'good' } }] }, { cells: [{ look: { ink: 'bad', strong: true } }] }, { cells: [{ text: '0.0' }] }] })
    expect(drawEdition({ ...head, blocks: [b] }, 'web')).toContain('<span class="rp-ink-bad rp-strong">-4.3</span>')
  })

  it('writes a signed column with a plus on a gain, a true minus on a fall, and no sign on zero, in its own format', () => {
    const b = built(fence('table', 'data: crews', 'columns: [crew, change, cost]', 'signed: [change, cost]', 'totals: { columns: { cost: sum } }'))
    expect((b as { rows: string[][] }).rows.map((r) => r.slice(1))).toEqual([['+12.5', '+$1,200.00'], ['−4.3', '−$300.00'], ['0.0', '$0.00']])
    expect((b as { totals: { cells: string[] } }).totals.cells[2]).toBe('+$900.00')
    expect(drawEdition({ ...head, blocks: [b] }, 'web')).toMatch(/<td class="rp-num"[^>]*><div class="rp-cut">−4.3<\/div>/)
    const card = built(fence('scorecard', 'data: crews', 'label: crew', 'columns: [change]', 'signed: [change]'))
    expect(card).toMatchObject({ rows: [{ cells: [{ text: '+12.5' }] }, { cells: [{ text: '−4.3' }] }, { cells: [{ text: '0.0' }] }] })
    expect(signedOf(-0.01, { decimals: 1 })).toBe('0.0')
  })

  it('refuses a signed column the block does not show', () => {
    expect(problems(fence('table', 'data: crews', 'columns: [crew]', 'signed: [change]'))).toEqual([expect.stringContaining('signed names columns the block shows')])
  })

  it('says a fall in a stat\'s change and a delta chart with a down mark, never a minus', () => {
    expect(changeOf({ value: 3, was: 7 })!.text).toBe('▼ 4')
  })

  it('reads back every new option as it was written', () => {
    const text = declared + [
      flow('colors: { Planned: blue }'),
      fence('chart', 'type: bars', 'data: crews', 'x: crew', 'y: [planned, unplanned]', 'tag: shift'),
      fence('table', 'data: crews', 'columns: [crew, change]', 'cells:', '  change: { tone: fall, strong: below, tag: shift }', 'signed: [change]'),
      fence('scorecard', 'data: crews', 'label: crew', 'columns: [change]', 'signed: [change]'),
    ].join('\n\n')
    const first = parseLayout(text)
    expect(first.issues).toEqual([])
    expect(draftOf(parseLayout(printLayout(draftOf(first.layout!))).layout!)).toEqual(draftOf(first.layout!))
  })

  it('draws a layout that asks for none of them as before', () => {
    const b = built(fence('table', 'data: crews', 'columns: [crew, change]'))
    expect(b).not.toHaveProperty('looks')
    expect((b as { rows: string[][] }).rows[0]![1]).toBe('12.5')
  })
})
