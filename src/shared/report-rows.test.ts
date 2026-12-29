import { describe, expect, it } from 'vitest'
import { buildContent, changeOf, draftOf, parseLayout, pastOf, printLayout, type DataSet, type EditionBlock } from './report.ts'
import { drawEdition, drawMarkdown } from './report-draw.ts'

const head = { title: 'T', number: 1, publishedAt: '2026-03-20T12:00:00Z' }
const fence = (kind: string, ...lines: string[]) => ['```' + kind, ...lines, '```'].join('\n')

const parts: DataSet = {
  columns: [{ id: 'part', title: 'Part' }, { id: 'pillar', title: 'Pillar' }, { id: 'read', title: 'Read' }, { id: 'state', title: 'State' }, { id: 'next', title: 'Next step' }, { id: 'mttr', title: 'MTTR', unit: 'h' }, { id: 'mttr_before', title: 'MTTR before', unit: 'h' }],
  rows: [
    ['Backups', 'reliability', 77, 'met', 'Add a restore drill', 1.2, 0.6],
    ['Alerts', 'security', 40, 'partial', 'Add a check', 2, 3],
    ['Docs', 'reliability', 77, 'not_applicable', null, 1, 1],
    ['Keys', 'security', 40, 'missing', 'Name a source', null, 4],
    ['Runbooks', 'reliability', 77, 'partial', null, null, null],
  ],
  total: 5,
  truncated: false,
}
const tool = '---\ndata:\n  parts: { tool: rubric_parts }\n---\n'
const built = (text: string, data: Record<string, DataSet> = { parts }, past = {}) => {
  const { layout, issues } = parseLayout(`---\ndata:\n${Object.keys(data).map((k) => `  ${k}: { tool: rubric_${k} }`).join('\n')}\n---\n${text}`)
  expect(issues).toEqual([])
  return buildContent(layout!, data, new Map(), null, head, past).blocks[0]!
}
const problems = (front: string, text: string) => parseLayout(front + text).issues.map((i) => i.message)

describe('rows a table keeps and heads', () => {
  const grouped = fence('table', 'data: parts', 'columns: [part, state]', 'where: { column: state, not: not_applicable }', 'group:', '  by: pillar', '  names: { reliability: Reliability, security: Security }', '  order: [security]', '  bar: { column: read, max: 100, unit: "% read" }')

  it('leaves out the rows its where names, and heads the rest by a column in the order given', () => {
    const b = built(grouped) as Extract<EditionBlock, { kind: 'table' }>
    expect(b.rows.map((r) => r[0])).toEqual(['Alerts', 'Keys', 'Backups', 'Runbooks'])
    expect(b.sections).toEqual([{ at: 0, title: 'Security', bar: { value: 40, max: 100, text: '40% read' } }, { at: 2, title: 'Reliability', bar: { value: 77, max: 100, text: '77% read' } }])
    expect(b.total).toBe(4)
    expect(b.sheet).toEqual({ rows: [1, 3, 0, 4], group: { title: 'Pillar', names: ['Security', 'Security', 'Reliability', 'Reliability'] } })
  })

  it('keeps the data\'s order where it gives none, names a group by its value where it gives no words, and draws no group with no rows', () => {
    const b = built(fence('table', 'data: parts', 'columns: [part]', 'where: { column: state, is: [met, partial] }', 'group: pillar')) as Extract<EditionBlock, { kind: 'table' }>
    expect(b.rows.map((r) => r[0])).toEqual(['Backups', 'Runbooks', 'Alerts'])
    expect(b.sections).toEqual([{ at: 0, title: 'reliability' }, { at: 2, title: 'security' }])
    const none = built(fence('table', 'data: parts', 'where: { column: state, is: nothing }', 'group: pillar')) as Extract<EditionBlock, { kind: 'table' }>
    expect(none.rows).toEqual([])
    expect(none.sections).toEqual([])
  })

  it('draws each heading row on the page, in a mail, and in Markdown, a table a group', () => {
    const b = built(grouped)
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toContain('<tr class="rp-section"><th scope="rowgroup" colspan="2" tabindex="-1"><div class="rp-section-head"><span class="rp-section-title">Security</span><span class="rp-meter rp-section-bar" aria-hidden="true"><span class="rp-meter-fill" style="width:40.0%"></span></span><span class="rp-section-value">40% read</span></div></th></tr>')
    const mail = drawEdition({ ...head, blocks: [b] }, 'email')
    expect(mail).toMatch(/<tr><td colspan="2" style="[^"]*font-weight:600[^"]*">Reliability &nbsp;<table[^>]*>.*?<\/table> <span[^>]*>77% read<\/span><\/td><\/tr>/)
    const md = drawMarkdown([b])
    expect(md).toContain('**Security** 40% read\n\n| Part | State |')
    expect(md).toContain('**Reliability** 77% read\n\n| Part | State |\n| --- | --- |\n| Backups | met |')
  })

  it('heads a scorecard\'s rows the same way', () => {
    const b = built(fence('scorecard', 'data: parts', 'label: part', 'columns: [state]', 'group: { by: pillar, bar: read }')) as Extract<EditionBlock, { kind: 'scorecard' }>
    expect(b.sections).toEqual([{ at: 0, title: 'reliability', bar: { value: 77, max: 77, text: '77' } }, { at: 3, title: 'security', bar: { value: 40, max: 77, text: '40' } }])
    expect(b.rows.map((r) => r.label)).toEqual(['Backups', 'Docs', 'Runbooks', 'Alerts', 'Keys'])
    expect(drawEdition({ ...head, blocks: [b] }, 'web')).toContain('<span class="rp-section-title">security</span>')
  })

  it('takes where only on a tool\'s data set: a saved query filters its own rows', () => {
    expect(problems('---\ndata:\n  parts: { query: q1 }\n---\n', fence('table', 'data: parts', 'where: { column: state, not: not_applicable }'))).toEqual(['table block: where leaves out rows of a tool\'s data set; a saved query filters its own rows, so set the filter on query q1 (ORY-5005)'])
    expect(problems(tool, fence('table', 'data: parts', 'where: { column: state }'))).toEqual([expect.stringContaining('where is { column, is } or { column, not }')])
    expect(problems(tool, fence('table', 'data: parts', 'group: { by: pillar, order: [a, a] }'))).toEqual([expect.stringContaining('order is a list of the column\'s values, each once')])
    expect(problems(tool, fence('table', 'data: parts', 'group: { by: pillar, bar: { column: read, max: 0 } }'))).toEqual([expect.stringContaining('max is the number a full bar stands for')])
  })

  it('says a column it cannot find as the block\'s gap', () => {
    expect(built(fence('table', 'data: parts', 'where: { column: nope, is: x }'))).toMatchObject({ gap: 'no column "nope" to keep rows by' })
    expect(built(fence('table', 'data: parts', 'group: nope'))).toMatchObject({ gap: 'no column "nope" to group rows by' })
  })

  it('writes group and where back as it reads them', () => {
    const { layout } = parseLayout(tool + grouped)
    expect(parseLayout(printLayout(draftOf(layout!))).layout!.blocks[0]).toMatchObject({ where: { column: 'state', not: ['not_applicable'] }, group: { by: 'pillar', order: ['security'], bar: { column: 'read', max: 100, unit: '% read' } } })
  })
})

describe('a cell\'s note and a cell that says what it was', () => {
  it('writes a muted second line under a cell and a scorecard\'s label, after its fixed words', () => {
    const b = built(fence('table', 'data: parts', 'columns: [part, state]', 'cells:', '  part: { note: next, before: "Next: " }')) as Extract<EditionBlock, { kind: 'table' }>
    expect(b.notes?.map((r) => r[0])).toEqual(['Next: Add a restore drill', 'Next: Add a check', null, 'Next: Name a source', null])
    expect(drawEdition({ ...head, blocks: [b] }, 'web')).toContain('Backups<span class="rp-cell-note">Next: Add a restore drill</span>')
    expect(drawEdition({ ...head, blocks: [b] }, 'email')).toContain('Backups<div style="font-size:12px;font-weight:400;color:#57606a;white-space:normal">Next: Add a restore drill</div></td>')
    expect(drawMarkdown([b])).toContain('| Backups · Next: Add a restore drill | met |')
    const card = built(fence('scorecard', 'data: parts', 'label: part', 'columns: [state]', 'cells:', '  part: { note: next, before: "Next: " }')) as Extract<EditionBlock, { kind: 'scorecard' }>
    expect(card.rows[0]).toMatchObject({ label: 'Backups', note: 'Next: Add a restore drill' })
    expect(drawEdition({ ...head, blocks: [card] }, 'web')).toContain('Backups<span class="rp-cell-note">Next: Add a restore drill</span>')
  })

  it('says a number beside what it was, the shared unit once, toned by which way is better and plain when unchanged', () => {
    const b = built(fence('table', 'data: parts', 'columns: [part, mttr]', 'cells:', '  mttr: { as: change, was: mttr_before, better: down }')) as Extract<EditionBlock, { kind: 'table' }>
    expect(b.rows.map((r) => r[1])).toEqual(['0.6 → 1.2 h', '3 → 2 h', '1 → 1 h', '4 h → none', ''])
    expect(b.shifts?.map((r) => r[1])).toEqual([{ was: '0.6', now: '1.2 h', tone: 'bad' }, { was: '3', now: '2 h', tone: 'good' }, { was: '1', now: '1 h' }, { was: '4 h', now: 'none' }, null])
    const page = drawEdition({ ...head, blocks: [b] }, 'web')
    expect(page).toContain('<span class="rp-was">0.6</span> <span class="rp-arrow" aria-hidden="true">→</span><span class="sr-only"> to </span> <span class="rp-now rp-ink-bad"><span class="rp-mark rp-tone-bad"')
    const mail = drawEdition({ ...head, blocks: [b] }, 'email')
    expect(mail).toContain('<span style="color:#57606a">3</span> → <span style="font-weight:700;color:#1a7f37">')
    expect(drawMarkdown([b])).toContain('| Alerts | ● 3 → 2 h |')
  })

  it('refuses a change cell that names no column it was', () => {
    expect(problems(tool, fence('table', 'data: parts', 'cells:', '  mttr: { as: change }'))).toEqual([expect.stringContaining('was names a number column of the same row')])
    expect(problems(tool, fence('table', 'data: parts', 'cells:', '  mttr: { as: change, was: mttr_before, better: sideways }'))).toEqual([expect.stringContaining('better is up or down')])
    expect(problems(tool, fence('table', 'data: parts', 'cells:', '  part: { before: "Next: " }'))).toEqual([expect.stringContaining('before is the fixed words written ahead of the note')])
  })
})

describe('a stat\'s change and its line', () => {
  const score: DataSet = { columns: [{ id: 'score', title: 'Score' }, { id: 'change', title: 'Change' }], rows: [[45, -2]], total: 1, truncated: false }

  it('reads its change from a column of its data, with its words, in place of the change since the edition before', () => {
    const b = built(fence('stats', 'data: score', 'items: [{ name: score, of: first, column: score, better: up, change: { column: change, words: since yesterday } }]'), { parts, score }) as Extract<EditionBlock, { kind: 'stats' }>
    expect(b.items[0]).toMatchObject({ value: 45, change: { by: -2, words: 'since yesterday' } })
    expect(changeOf(b.items[0]!)).toEqual({ text: '▼ 2 since yesterday · worse', tone: 'bad' })
    expect(changeOf({ ...b.items[0]!, change: { by: 0 } })).toEqual({ text: 'no change', tone: 'flat' })
    expect(drawMarkdown([b])).toContain('(▼ 2 since yesterday · worse)')
  })

  it('draws its own values across the report\'s editions, the last of each day, this one last', () => {
    const editions = [
      { publishedAt: '2026-03-17T12:00:00Z', headline: { score: 40 } },
      { publishedAt: '2026-03-18T09:00:00Z', headline: { score: 41 } },
      { publishedAt: '2026-03-18T20:00:00Z', headline: { score: 43 } },
      { publishedAt: '2026-03-20T08:00:00Z', headline: { score: 44 } },
    ]
    const past = pastOf(editions, { publishedAt: head.publishedAt }, 'UTC')
    expect(past).toEqual({ score: [40, 43] })
    const b = built(fence('stats', 'data: score', 'items: [{ name: score, of: first, column: score, spark: editions }]'), { parts, score }, past) as Extract<EditionBlock, { kind: 'stats' }>
    expect(b.items[0]!.spark).toEqual([40, 43, 45])
    // A day is the report's own: late on the 18th in Chicago is still the 18th.
    expect(pastOf([{ publishedAt: '2026-03-19T03:00:00Z', headline: { score: 1 } }, { publishedAt: '2026-03-18T20:00:00Z', headline: { score: 2 } }], { publishedAt: head.publishedAt }, 'America/Chicago')).toEqual({ score: [1] })
  })

  it('draws a column named editions as a column', () => {
    const runs: DataSet = { columns: [{ id: 'editions', title: 'Editions' }], rows: [[1], [2]], total: 2, truncated: false }
    const b = built(fence('stats', 'data: runs', 'items: [{ name: n, of: last, column: editions, spark: { column: editions } }]'), { parts, runs }) as Extract<EditionBlock, { kind: 'stats' }>
    expect(b.items[0]!.spark).toEqual([1, 2])
  })
})

describe('a trend\'s line where a column changes', () => {
  const days: DataSet = {
    columns: [{ id: 'day', title: 'Day' }, { id: 'score', title: 'Score' }, { id: 'read', title: 'Read' }, { id: 'version', title: 'Version' }],
    rows: [['2026-03-16', 40, 70, 1], ['2026-03-17', 41, 72, 1], ['2026-03-18', null, 72, null], ['2026-03-19', 44, 75, 3], ['2026-03-20', 45, 77, 3]],
    total: 5,
    truncated: false,
  }
  const text = fence('chart', 'type: trend', 'data: days', 'x: day', 'y: [score, read]', 'axes: full', 'ends: true', 'lines: [{ changes: version, label: "Version {{ to }} replaced version {{ from }}" }]')

  it('stands a line at each point whose value differs from the last one before it, its label saying both', () => {
    const b = built(text, { parts, days })
    expect(b).toMatchObject({ lines: [{ at: 3, label: 'Version 3 replaced version 1' }] })
    expect(built(fence('chart', 'type: trend', 'data: days', 'x: day', 'y: score', 'lines: [{ changes: score }]'), { parts, days })).toMatchObject({ lines: [{ at: 1, label: '40 → 41' }, { at: 3, label: '41 → 44' }, { at: 4, label: '44 → 45' }] })
    const flat: DataSet = { ...days, rows: days.rows.map((r) => [...r.slice(0, 3), 1]) }
    expect(built(text, { parts, days: flat })).not.toHaveProperty('lines')
  })

  it('draws the mail\'s trend as the page\'s, both lines on one axis with their names at their ends and the line in it', () => {
    const b = built(text, { parts, days })
    const pictures: { svg: string; w: number; h: number }[] = []
    const mail = drawEdition({ ...head, blocks: [b] }, 'email', undefined, undefined, false, undefined, (svg, w, h) => { pictures.push({ svg, w, h }); return 'cid:trend@orrery' })
    expect(pictures).toHaveLength(1)
    const { svg, w, h } = pictures[0]!
    expect([w, h]).toEqual([600, 250])
    expect(svg).toContain('>Version 3 replaced version 1</text>')
    expect(svg).toContain('>Score 45</text>')
    expect(svg).toContain('>Read 77</text>')
    expect(svg.match(/<path [^>]*stroke-width="1.75"/g)).toHaveLength(2)
    expect(mail).toContain('alt="Score: 40 on 2026-03-16 to 45 on 2026-03-20; Read: 70 on 2026-03-16 to 77 on 2026-03-20, by Day. 2026-03-19: Version 3 replaced version 1"')
    // Where the mail can carry no more pictures, the trend is table cells again.
    expect(drawEdition({ ...head, blocks: [b] }, 'email', undefined, undefined, false, undefined, () => null)).toMatch(/<td height="\d+" bgcolor="#0969da"/)
  })
})

describe('small lines in a mail', () => {
  it('draws a stat\'s line, a scorecard\'s line, and a cell\'s line as the page\'s, each said in words', () => {
    const weeks: DataSet = { columns: [{ id: 'team', title: 'Team' }, { id: 'w1', title: 'W1' }, { id: 'w2', title: 'W2' }, { id: 'built', title: 'Built' }], rows: [['Atlas', 3, 5, '1,3,2'], ['Borealis', 4, 2, '4,2,1']], total: 2, truncated: false }
    const layout = parseLayout(`---\ndata:\n  weeks: { query: q }\n---\n${fence('stats', 'data: weeks', 'items: [{ name: w, of: sum, column: w2, spark: w2 }]')}\n${fence('scorecard', 'data: weeks', 'label: team', 'columns: [built]', 'cells:', '  built: { as: spark }', 'trend: { columns: [w1, w2], as: line }')}`).layout!
    const content = buildContent(layout, { weeks }, new Map(), null, head)
    const shown: string[] = []
    const mail = drawEdition(content, 'email', undefined, undefined, false, undefined, (svg, w, h) => { shown.push(`${w}x${h}`); return `cid:p${shown.length}` })
    expect(shown).toEqual(['120x26', '90x22', '64x22', '90x22', '64x22'])
    expect(mail).toContain('alt="w: 5 to 2 over 2 points"')
    expect(mail).toContain('alt="Atlas: W1: 3, W2: 5"')
    expect(mail).not.toContain('bgcolor="#8c959f"')
  })
})
