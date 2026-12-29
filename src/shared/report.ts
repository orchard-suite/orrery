// A report's layout, and what one edition of it holds. The layout is a short
// Markdown document: front matter that names the report's data sets and the
// tool that writes its prose, then headings, plain paragraphs, and fenced
// blocks (`stats`, `chart`, `flow`, `table`, `scorecard`, `narrative`), each a
// small YAML map.
// Nobody writes HTML: the hub draws every edition from what this file works
// out (`report-draw.ts`). Numbers come from data sets alone; only a narrative
// block's prose comes from a model, written on a runner.
//
// `parseLayout` reads a layout and names every problem in one pass, each with
// its line, so whoever wrote it mends it from the message. `buildContent`
// turns a layout and the data sets one run gathered into the blocks an
// edition keeps: everything drawing needs, so an edition reads the same for
// as long as it is kept, whatever the data does after.
//
// Beyond each block's plain drawing, a layout may opt into richer ones
// (ORY-5023): stacked bars, a trend's fixed axis, gridlines, and labelled
// ends, a scorecard's small line and its mark as a word, a table's column
// groups, totals row, and dashes, and a stat's note. A layout may also draw
// what a mockup draws (ORY-5026): a stat's small line (`spark`), a chart's
// dashed lines at a value or at one point along its bottom (`lines`), bars
// standing upright as columns (`direction: columns`), and a table's or a
// scorecard's cells drawn as a bar against a target, a split bar, a small
// line, or a code (`cells`). A layout that names none draws as before. A layout that covers a period may name it in its words,
// `{{ period.month }}` and the rest of `PERIOD_WORDS`, filled in on each
// edition (`fillPeriod`).

import { LineCounter, parseDocument, isMap, isScalar, isSeq, stringify, type YAMLMap } from 'yaml'
import { formatCurrency } from './currency.ts'
import { linkIcon, linksOf, siteName } from './icons.ts'
import { withUnit, type FieldFormat } from './model.ts'
import { PERIOD_KINDS, PERIOD_WORDS, periodSaid, periodWords, type Period, type PeriodKind, type PeriodWord } from './period.ts'

/** An id of a data set, a stat, or a column a layout names. */
const NAME = /^[a-z][a-z0-9_]*$/

/**
 * Where a data set's rows come from: a saved query, read as the report's
 * owner, or a runner tool's answer, called as them. `behind` names the saved
 * query that holds the rows its numbers are worked out from, which a reader
 * opens on the Query page for the edition's period; a query data set's rows
 * are its own query's unless it names another.
 */
export type DataSetDef = ({ query: string } | { tool: string; entity?: string; inputs?: Record<string, unknown> }) & { behind?: string }

export const STAT_OF = ['count', 'sum', 'avg', 'min', 'max', 'first', 'last'] as const
export type StatOf = (typeof STAT_OF)[number]

/** One number of a `stats` block. Its `name` is the headline number every edition keeps under it. */
export interface StatItem {
  name: string
  title?: string
  /** The data set it counts, where it is not its block's. */
  data?: string
  /** How the rows become one number: how many there are, or the sum, mean, least, most, first, or last of a column. */
  of: StatOf
  column?: string
  /** Written after the number, such as `%` or ` ms`. */
  unit?: string
  /** Places after the point. Left out: none for a whole number, else up to two. */
  decimals?: number
  /** Which way is better, so a change since the last edition reads as good or bad. Left out, a change is only a change. */
  better?: 'up' | 'down'
  /** The marks the number is judged by, so it reads as on track, to watch, or off track. Both or neither. */
  good?: number
  bad?: number
  /** A text column whose value in the first row of its data set is written small under the title, such as `4 of 21 resolved`. Text alone: the number is unchanged. */
  note?: string
  /**
   * A small line under the number: `editions`, the number's own values across the report's editions, the last of each day (or the newest revision of each period), this one last; or a number column of the item's data set, its values in row order, oldest first, written bare or as `{ column }` (a column named editions is written `{ column: editions }`). The last `SPARK_MAX`.
   */
  spark?: string | { column: string }
  /** How far it moved read from its data set, in place of the change since the edition before: the first row of a number column, said after the change with its `words`, such as `since yesterday`. */
  change?: StatChange
  /** A second number beside the first, after a soft slash, such as hours worked of hours open: `of` over another column, said by its own `unit` and `decimals` where they differ. Its change and its mark follow the first. */
  also?: AlsoDef
  /** The block's lead number, drawn larger than the rest. One a block. */
  lead?: true
}

/** A stat's change read from its data: the first row of `column`, said with `words`. */
export interface StatChange {
  column: string
  words?: string
}

/** The word a stat's `spark` takes for the number's own values across the report's editions. */
export const SPARK_EDITIONS = 'editions'

/** The column a stat's small line reads, or null where it reads the report's editions. */
export function sparkColumn(spark: StatItem['spark']): string | null {
  if (spark === undefined || spark === SPARK_EDITIONS) return null
  return typeof spark === 'string' ? spark : spark.column
}

/** A stat's second number: `of` over `column`, said by its own `unit` and `decimals`, else the first number's. */
export interface AlsoDef {
  column: string
  unit?: string
  decimals?: number
}

export const TONES = ['good', 'warn', 'bad'] as const
/** Where a number stands against the marks its layout sets. */
export type Tone = (typeof TONES)[number]

/** The two marks a number is judged by. Higher is better where `good` is the larger, lower where it is the smaller. */
export interface Health {
  good: number
  bad: number
}

/** A number against its marks: good at or past `good`, bad short of `bad`, and to watch between them. A number that is missing is not judged. */
export function toneOf(value: number | null, health: Health): Tone | null {
  if (value === null) return null
  const up = health.good > health.bad
  if (up ? value >= health.good : value <= health.good) return 'good'
  if (up ? value < health.bad : value > health.bad) return 'bad'
  return 'warn'
}

/** The worst of some tones, or null when none was judged. */
export function worstOf(tones: readonly (Tone | null | undefined)[]): Tone | null {
  return tones.includes('bad') ? 'bad' : tones.includes('warn') ? 'warn' : tones.includes('good') ? 'good' : null
}

/** The bars a scorecard draws beside each row: one a column, oldest first, each judged by the same marks when it names them. */
export interface TrendDef {
  columns: string[]
  title?: string
  good?: number
  bad?: number
  /** `line`: each row's trend as a small line with a dot on its last point, in place of small bars. */
  as?: TrendShape
}

export const TREND_SHAPES = ['bars', 'line'] as const
export type TrendShape = (typeof TREND_SHAPES)[number]

/** The hues of the charts' palette, each at its place in it: a series that names one takes the colour `series` gives the series at that place. */
export const HUES = ['blue', 'orange', 'green', 'purple', 'teal', 'pink', 'gold'] as const
export type Hue = (typeof HUES)[number]
/** The colour a series of bars of several columns takes: its series colour, a health tone (`watch` is the tone between), plain grey, or a hue of the palette. `grey` and `gray` read as `plain`. */
export const PART_COLORS = ['series', 'good', 'watch', 'bad', 'plain', ...HUES] as const
export type PartColor = (typeof PART_COLORS)[number]
/** The most parts one stacked bar holds. */
export const STACK_MAX = 8

/** The most points a small line draws: the last of its values. */
export const SPARK_MAX = 24
/** The most dashed lines one chart draws. */
export const LINES_MAX = 6

/**
 * A dashed line across a chart with an axis (ORY-5026): at a value of its
 * axis (`y`), such as a target, or at one point along its bottom (`x`), the
 * row whose `x` column says it, such as a week to note. Its `label` is the
 * words beside it; a line at a value it leaves out is named by its amount.
 * `changes` names a column of the chart's data set: a line stands upright at
 * each point whose value of it differs from the point before, its label
 * saying `{{ from }}` and `{{ to }}`, the values before and after; where it
 * never changes, nothing is drawn.
 */
export type ChartLine = { y: number | LineValue; label?: string } | { x: string; label: string } | { changes: string; label?: string }

/** The names a `changes` line's label may say: the column's value before the point and at it. */
export const CHANGE_WORDS = ['from', 'to'] as const

/** A line's value read from the chart's own data set: `of` over one of its columns, as a stats item reads one. */
export interface LineValue {
  column: string
  of: Exclude<StatOf, 'count'>
}

/**
 * A colour word a row or a cell takes from its data (ORY-5026): the same
 * words a stacked chart's `colors` takes, grey and gray read as plain. Any
 * other word, or none, is no colour.
 */
export function tintOf(v: unknown): PartColor | null {
  if (typeof v !== 'string') return null
  const word = v.trim().toLowerCase()
  const read = word === 'grey' || word === 'gray' ? 'plain' : word
  return (PART_COLORS as readonly string[]).includes(read) ? (read as PartColor) : null
}

/** A tone word a cell takes from its row: `good`, `watch`, or `bad`, in any case; any other word, or none, is no tone. */
export function toneWordOf(v: unknown): Tone | null {
  if (typeof v !== 'string') return null
  const word = v.trim().toLowerCase()
  return word === 'good' ? 'good' : word === 'watch' ? 'warn' : word === 'bad' ? 'bad' : null
}

/** Whether a row's value says yes: true, the word true, or a number that is not zero. */
export function yesOf(v: unknown): boolean {
  if (v === true) return true
  if (typeof v === 'string' && v.trim().toLowerCase() === 'true') return true
  const n = numberOf(v)
  return n !== null && n !== 0
}

/** Which way bars stand: `rows` lie along each row's label, `columns` stand upright over a bottom axis, one a row, such as one a week. */
export const BAR_DIRECTIONS = ['rows', 'columns'] as const
export type BarDirection = (typeof BAR_DIRECTIONS)[number]

/**
 * How a cell of a table or a scorecard draws (ORY-5026), by the column it
 * shows. `bar`: its number as a bar from zero to `max` (else the column's
 * largest shown), a tick at `target`. `split`: one bar of the parts `from`
 * names, columns of the same row, side by side as their shares, with a key
 * under the block. `spark`: a small line of the numbers `from` names, oldest
 * first, else of the list the cell holds. `code`: its words in a code chip.
 * Wherever a place draws no picture, the cell says its plain value.
 */
export type CellDef =
  | { as: 'bar'; max?: number; target?: number }
  | { as: 'split'; from: string[]; colors?: PartColor[] }
  | { as: 'spark'; from?: string[] }
  | { as: 'code'; split?: string }
  /** `change`: the cell's number beside what it was, `was`, a column of the same row: the was muted, then an arrow, then the number bold, in the tone `better` says when it moved. */
  | { as: 'change'; was: string; better?: 'up' | 'down' }
  /**
   * Its words, after a small square in the colour word `dot` names a column of the same row holding, and before a small chip of the words `tag` names a column of the same row holding.
   * `tone` names a column of the same row holding a tone word (`good`, `watch`, `bad`), and the words are written in that tone; `strong` names one whose true or non-zero value writes them bold.
   * `note` names a column of the same row whose words stand small and muted on a second line under the cell's own, after the fixed words `before`, such as `Next: `. At least one of the five.
   */
  | { as?: undefined; dot?: string; tag?: string; tone?: string; strong?: string; note?: string; before?: string }
export const CELL_KINDS = ['bar', 'split', 'spark', 'code', 'change'] as const

/**
 * A table's or a scorecard's rows under heading rows, one a value of the
 * column `by`, in the data's order or the `order` given (values it leaves
 * out follow, in the data's order). Each heading says the value, or the words
 * `names` gives it, and with `bar` a bar of the number the group's first row
 * holds in `bar.column`, said with its `unit`. A group with no rows is absent.
 */
export interface RowGroupDef {
  by: string
  names?: Record<string, string>
  order?: string[]
  bar?: { column: string; max?: number; unit?: string }
}

/** Which rows a table or a scorecard keeps of a tool's data set: those whose value of `column` is one of `is`, or none of `not`. */
export interface RowWhere {
  column: string
  is?: (string | number | boolean)[]
  not?: (string | number | boolean)[]
}

/** A header over some of a table's columns, side by side. */
export interface TableGroup {
  title: string
  columns: string[]
}

export const TOTAL_OF = ['sum', 'avg', 'min', 'max'] as const
/** How a totals row works out one column: over every row the data set kept, or one column's sum over another's, as a percentage. */
export type TotalOf = (typeof TOTAL_OF)[number] | { ratio: { of: string; over: string } }

/** A table's last row: its first cell says `title`, and each named column its total. */
export interface TotalsDef {
  title?: string
  columns: Record<string, TotalOf>
}

/** A scorecard's mark as its own last column: a pill with the mark's shape and a word. Left out, the title is Health and each word the mark's own name. */
export interface MarkDef {
  title?: string
  names?: Partial<Record<'good' | 'watch' | 'bad', string>>
}

export const CHART_TYPES = ['trend', 'bars', 'delta'] as const
export type ChartType = (typeof CHART_TYPES)[number]

/** One end of a flow's link: a column, whose value in each row names the node, or one node the layout names itself. */
export type FlowEnd = { column: string } | { node: string }

/** One list of a flow's links: each row of its data set is one link, `from` one node `to` another, as wide as its `value`. */
export interface FlowLinks {
  data: string
  from: FlowEnd
  to: FlowEnd
  value: string
}

/** One block of a layout, with the line it starts on. */
export type LayoutBlock = { line: number } & (
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'text'; text: string }
  /** With no `items`, it shows the numbers its data set brings: a saved query's own totals, or how many rows it holds. */
  /** `data` is the data set its items count, unless an item names its own: a block whose every item does names none. */
  | { kind: 'stats'; data?: string; title?: string; items: StatItem[] }
  /** `trend`: a line for each `y` column along `x`, in the rows' order. `bars`: one bar a row, `x` its label. `delta`: each row's `y` beside the last edition's, matched by `x`. */
  /** What it leaves out it takes from its data set: a saved query's own chart, else bars of the first number column by the first column. */
  /**
   * `bars` with several `y`: each row's values stacked left to right on one scale, `colors` naming each part's colour and `note` a text column written after each bar in place of its amount.
   * `stack: false` draws each `y` as its own bar, side by side under the row's label, each with its own amount, and takes no `note`.
   * `trend` takes `max` and `min` to fix its axis, `axes: full` for even gridlines with their values and labels along the bottom, and `ends` to name each line at its end with its last value.
   * `bars` with `direction: columns` stand upright over a bottom axis with its gridlines, and take `max`; a trend or columns take `lines`, dashed lines at a value or at one point along the bottom.
   */
  /** A trend's `dashed` names the `y` columns drawn dashed; bars drawn as rows of one column take `color`, a column holding each row's colour word; bars of several `y` columns take `key: amounts`, each part's total after its name in the key; bars drawn as rows take `tag`, a column whose words stand in a small chip before each row's label. */
  | { kind: 'chart'; type?: ChartType; data: string; title?: string; x?: string; y: string[]; note?: string; colors?: PartColor[]; stack?: false; max?: number; min?: number; axes?: 'full'; ends?: true; direction?: 'columns'; lines?: ChartLine[]; dashed?: string[]; color?: string; key?: 'amounts'; tag?: string }
  /** One graph from every list of links: nodes of one name are one node, laid out in columns by their depth from the nodes nothing flows into. `colors` names a node's colour, by its name, which its bands take too. */
  | { kind: 'flow'; title?: string; links: FlowLinks[]; colors?: Record<string, PartColor> }
  /** `health` judges a column's numbers by two marks, and each is marked so. */
  /** `groups` heads columns side by side; `totals` adds a last row over every row the data set kept; `blanks: dash` writes a dash in a number column's empty cell. */
  /** `cells` draws the cells of the columns it names: a bar against a target, a split bar, a small line, or a code (`CellDef`). */
  /** `wrap` names the columns whose cells show their whole text on as many lines as it takes; every other cell is cut to one line. */
  /** `signed` names number columns written with a sign: `+` on a gain, a true minus on a fall, none on zero. */
  /** `group` heads its rows by a column (`RowGroupDef`); `where` keeps only the rows of a tool's data set whose value of a column is, or is not, one given (`RowWhere`). */
  | { kind: 'table'; data: string; title?: string; columns?: string[]; limit: number; health?: Record<string, Health>; groups?: TableGroup[]; totals?: TotalsDef; blanks?: 'dash'; cells?: Record<string, CellDef>; wrap?: string[]; signed?: string[]; group?: RowGroupDef; where?: RowWhere }
  /** One row a thing: its name (`label`, else the first column), a mark for the worst of its judged numbers, its numbers, and its trend as small bars. */
  /** `mark` draws the row's mark as its own last column, a pill with a word, in place of beside its name. */
  | { kind: 'scorecard'; data: string; title?: string; label?: string; columns?: string[]; limit: number; health?: Record<string, Health>; trend?: TrendDef; mark?: MarkDef; cells?: Record<string, CellDef>; wrap?: string[]; signed?: string[]; group?: RowGroupDef; where?: RowWhere }
  | { kind: 'narrative'; data: string[]; title?: string; instruction: string }
  /** Where the narrative before it goes on: that one then stands as its first paragraph alone, the lead, and the rest of its prose is drawn here. */
  | { kind: 'rest'; title?: string }
)

export interface ReportLayout {
  /** The runner tool that writes the prose of every narrative block. */
  writer?: string
  /**
   * What each edition covers: a number of days, its publish day the last, or
   * a kind of period (day, week, month, quarter), which an edition is published for
   * by name, the one that last closed unless it names another (ORY-5012).
   */
  covers?: number | PeriodKind
  /**
   * False: a past period reads only what the hub's history kept. Unset, a
   * period before the history is whole reads each entity's earliest known
   * state carried back to it, and the edition marks what rests on it as an
   * estimate (ORY-3005).
   */
  carry?: false
  data: Record<string, DataSetDef>
  blocks: LayoutBlock[]
}

export interface LayoutIssue {
  line: number
  message: string
}

/** The blocks a layout may hold. */
export const BLOCK_KINDS = ['stats', 'chart', 'flow', 'table', 'scorecard', 'narrative'] as const
/** The most rows a table block shows. */
export const TABLE_ROWS_MAX = 200
export const TABLE_ROWS_DEFAULT = 20
/** The most bars a scorecard's trend draws beside a row. */
export const TREND_BARS_MAX = 12
/** The most days an edition may say it covers. */
export const COVERS_MAX = 3660
/** The longest layout the hub keeps. */
export const LAYOUT_MAX = 50_000
/** The most data sets one report reads. */
export const DATA_SETS_MAX = 24
/** The most lists of links one flow reads. */
export const FLOW_LINKS_MAX = 24
/** The most nodes one flow draws. */
export const FLOW_NODES_MAX = 80

/** Reads a layout, naming every problem with its line. The layout is null when there is any. */
/** A name in a layout's words, `{{ period.month }}`, filled in on each edition (ORY-5023). */
const PLACE = /\{\{\s*(.*?)\s*\}\}/g

/** The word a name stands for, or null where it is no name a layout knows. */
function wordOf(name: string): PeriodWord | null {
  const word = name.startsWith('period.') ? name.slice('period.'.length) : ''
  return (PERIOD_WORDS as readonly string[]).includes(word) ? (word as PeriodWord) : null
}

/** What is wrong with the names in one line of a layout's words. */
function placesIn(text: string, covers: boolean, own: readonly string[] = []): string[] {
  const out: string[] = []
  for (const [, name] of text.matchAll(PLACE)) {
    if (own.includes(name!)) continue
    if (!wordOf(name!)) out.push(`{{ ${name} }} is no name a layout knows: it knows ${[...PERIOD_WORDS.map((w) => `{{ period.${w} }}`), ...own.map((w) => `{{ ${w} }}`)].join(', ')}`)
    else if (!covers) out.push(`{{ ${name} }} names the period an edition covers, and this layout covers none: say covers: ${PERIOD_KINDS.join(', ')} in the front matter`)
  }
  return out
}

/** Words with the period's names filled in, for the period an edition covers; as written where it covers none. */
export function fillPeriod(text: string, period: string | undefined): string {
  if (!period) return text
  const said = periodSaid(period)
  return text.replace(PLACE, (whole, name: string) => {
    const word = wordOf(name)
    return word ? said[word] : whole
  })
}

/**
 * A block with every word a layout writes on it passed through `say`: a
 * heading's and a paragraph's text, its title, and each title and name nested
 * in it (a stat's title, a scorecard's trend and mark titles and mark words,
 * a table's group and totals titles). The one list of a block's words, which
 * the check reads and each edition fills in.
 */
function sayingWords<B extends LayoutBlock>(b: B, say: (text: string, own?: readonly string[]) => string): B {
  const out = { ...b } as LayoutBlock
  if (out.kind === 'heading' || out.kind === 'text') out.text = say(out.text)
  if ('title' in out && typeof out.title === 'string') out.title = say(out.title)
  if (out.kind === 'stats') out.items = out.items.map((i) => (i.title !== undefined ? { ...i, title: say(i.title) } : i))
  if (out.kind === 'scorecard') {
    if (out.trend?.title !== undefined) out.trend = { ...out.trend, title: say(out.trend.title) }
    if (out.mark) {
      const names = out.mark.names ? Object.fromEntries(Object.entries(out.mark.names).map(([k, v]) => [k, v === undefined ? v : say(v)])) : undefined
      out.mark = { ...out.mark, ...(out.mark.title !== undefined ? { title: say(out.mark.title) } : {}), ...(names ? { names } : {}) }
    }
  }
  if (out.kind === 'chart' && out.lines) out.lines = out.lines.map((l) => (l.label !== undefined ? { ...l, label: say(l.label, 'changes' in l ? CHANGE_WORDS : []) } : l))
  if (out.kind === 'stats') out.items = out.items.map((i) => (i.change?.words !== undefined ? { ...i, change: { ...i.change, words: say(i.change.words) } } : i))
  if (out.kind === 'table') {
    if (out.groups) out.groups = out.groups.map((g) => ({ ...g, title: say(g.title) }))
    if (out.totals?.title !== undefined) out.totals = { ...out.totals, title: say(out.totals.title) }
  }
  if ((out.kind === 'table' || out.kind === 'scorecard') && out.group) {
    const g = out.group
    out.group = { ...g, ...(g.names ? { names: Object.fromEntries(Object.entries(g.names).map(([k, v]) => [k, say(v)])) } : {}), ...(g.bar?.unit !== undefined ? { bar: { ...g.bar, unit: say(g.bar.unit) } } : {}) }
  }
  if ((out.kind === 'table' || out.kind === 'scorecard') && out.cells) out.cells = Object.fromEntries(Object.entries(out.cells).map(([c, d]) => [c, d.as === undefined && d.before !== undefined ? { ...d, before: say(d.before) } : d]))
  return out as B
}

/** A layout with the period's names filled in every word it writes, for the period an edition covers. */
function filled(layout: ReportLayout, period: string | undefined): ReportLayout {
  return period ? { ...layout, blocks: layout.blocks.map((b) => sayingWords(b, (t) => fillPeriod(t, period))) } : layout
}

/** The line inside a block's fence that holds a name, else the line its fence opens on. */
function lineNaming(lines: readonly string[], fence: number, name: string): number {
  for (let i = fence; i < lines.length && !/^(`{3,}|~{3,})\s*$/.test(lines[i]!); i++) if (lines[i]!.includes(name)) return i + 1
  return fence
}

export function parseLayout(text: string): { layout: ReportLayout | null; issues: LayoutIssue[] } {
  const issues: LayoutIssue[] = []
  const say = (line: number, message: string) => issues.push({ line, message })
  if (text.length > LAYOUT_MAX) return { layout: null, issues: [{ line: 1, message: `a layout is at most ${LAYOUT_MAX.toLocaleString('en-US')} characters` }] }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let at = 0
  const layout: ReportLayout = { data: {}, blocks: [] }
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
    if (end < 0) say(1, 'the front matter opened on line 1 is never closed with ---')
    else {
      readFront(lines.slice(1, end), 2, layout, say)
      at = end + 1
    }
  }
  let para: { line: number; text: string[] } | null = null
  const flush = () => {
    if (para) layout.blocks.push({ kind: 'text', line: para.line, text: para.text.join('\n').trim() })
    para = null
  }
  while (at < lines.length) {
    const line = lines[at]!
    const n = at + 1
    const fence = /^(`{3,}|~{3,})\s*(\S*)\s*$/.exec(line)
    if (fence) {
      flush()
      const close = lines.findIndex((l, i) => i > at && l.trim() === fence[1])
      if (close < 0) {
        say(n, `the block opened here is never closed with ${fence[1]}`)
        break
      }
      readBlock(fence[2]!, lines.slice(at + 1, close), n, layout, say)
      at = close + 1
      continue
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (heading) {
      flush()
      if (heading[1]!.length > 3) say(n, 'a heading is #, ##, or ###')
      layout.blocks.push({ kind: 'heading', line: n, level: Math.min(3, heading[1]!.length) as 1 | 2 | 3, text: heading[2]! })
    } else if (!line.trim()) flush()
    else {
      para ??= { line: n, text: [] }
      para.text.push(line)
    }
    at++
  }
  flush()
  // What the blocks name must be declared, and each headline number named once.
  const names = new Set(Object.keys(layout.data))
  const stats = new Map<string, number>()
  let narrative = false
  // The narrative a `rest` block would go on from, until one takes it.
  let open = false
  for (const b of layout.blocks) {
    if (b.kind === 'rest') {
      if (!open) say(b.line, 'narrative block: rest goes on from the narrative block before it, and only one may')
      open = false
    }
    if (b.kind === 'narrative') open = true
    // A stats item names its own data set on its own line, so the block answers only for its own.
    const reads = b.kind === 'narrative' ? b.data : b.kind === 'flow' ? [...new Set(b.links.map((l) => l.data))] : b.kind === 'stats' ? (b.data ? [b.data] : []) : b.kind === 'chart' || b.kind === 'table' || b.kind === 'scorecard' ? [b.data] : []
    for (const d of reads) if (!names.has(d)) say(b.line, `${b.kind} reads data set "${d}", which the front matter does not declare${names.size ? `: it declares ${[...names].join(', ')}` : ''}`)
    if (b.kind === 'stats' && !b.items.length && b.data) {
      // Its numbers are named after its data set, so two of them on one data set would name each twice.
      if (stats.has(`${b.data}_`)) say(b.line, `two stats blocks show the numbers of data set "${b.data}": the other is on line ${stats.get(`${b.data}_`)}`)
      else stats.set(`${b.data}_`, b.line)
    }
    if (b.kind === 'stats')
      for (const item of b.items) {
        if (stats.has(item.name)) say(b.line, `stat "${item.name}" is named twice: once on line ${stats.get(item.name)}`)
        else stats.set(item.name, b.line)
      }
    if (b.kind === 'narrative') narrative = true
  }
  // Words that name the period are filled in on each edition, so only a layout that covers one may hold them.
  const covers = typeof layout.covers === 'string'
  for (const b of layout.blocks) {
    if (b.kind === 'heading' || b.kind === 'text') {
      b.text.split('\n').forEach((text, i) => { for (const issue of placesIn(text, covers)) say(b.line + i, issue) })
      continue
    }
    sayingWords(b, (text, own) => {
      for (const [whole] of text.matchAll(PLACE)) for (const issue of placesIn(whole, covers, own)) say(lineNaming(lines, b.line, whole), issue)
      return text
    })
  }
  if (narrative && !layout.writer) say(1, 'a narrative block needs a writer: name the runner tool that writes prose in the front matter, as writer')
  if (!layout.blocks.some((b) => b.kind !== 'heading' && b.kind !== 'text' && b.kind !== 'rest')) say(1, `a layout holds at least one block: ${BLOCK_KINDS.join(', ')}`)
  return issues.length ? { layout: null, issues: issues.sort((a, b) => a.line - b.line) } : { layout, issues }
}

/** A block as a form holds it: without the line a layout's text gives it. */
export type DraftBlock = LayoutBlock extends infer B ? (B extends unknown ? Omit<B, 'line'> : never) : never

/** A layout as a form holds it, before it is text. */
export interface LayoutDraft {
  writer?: string
  covers?: number | PeriodKind
  carry?: false
  data: Record<string, DataSetDef>
  blocks: DraftBlock[]
}

/**
 * A layout as the text `parseLayout` reads back the same: the one way a form
 * writes one, so what a person builds and what an agent writes are the same
 * document.
 */
export function printLayout(draft: LayoutDraft): string {
  const yaml = (v: unknown) => stringify(v, { lineWidth: 0 }).trimEnd()
  const out: string[] = []
  const front = { ...(draft.writer ? { writer: draft.writer } : {}), ...(draft.covers ? { covers: draft.covers } : {}), ...(draft.carry === false ? { carry: false } : {}), ...(Object.keys(draft.data).length ? { data: draft.data } : {}) }
  if (Object.keys(front).length) out.push(`---\n${yaml(front)}\n---`)
  const titled = (b: { title?: string }) => (b.title ? { title: b.title } : {})
  for (const b of draft.blocks) {
    if (b.kind === 'heading') out.push(`${'#'.repeat(b.level)} ${b.text}`)
    else if (b.kind === 'text') out.push(b.text)
    else if (b.kind === 'stats') out.push(`\`\`\`stats\n${yaml({ ...(b.data ? { data: b.data } : {}), ...titled(b), ...(b.items.length ? { items: b.items } : {}) })}\n\`\`\``)
    else if (b.kind === 'chart') out.push(`\`\`\`chart\n${yaml({ ...(b.type ? { type: b.type } : {}), data: b.data, ...titled(b), ...(b.x ? { x: b.x } : {}), ...(b.y.length ? { y: b.y.length === 1 ? b.y[0] : b.y } : {}), ...(b.note ? { note: b.note } : {}), ...(b.colors ? { colors: b.colors } : {}), ...(b.stack === false ? { stack: false } : {}), ...(b.max !== undefined ? { max: b.max } : {}), ...(b.min !== undefined ? { min: b.min } : {}), ...(b.axes ? { axes: b.axes } : {}), ...(b.ends ? { ends: true } : {}), ...(b.direction ? { direction: b.direction } : {}), ...(b.lines ? { lines: b.lines } : {}), ...(b.dashed ? { dashed: b.dashed } : {}), ...(b.color ? { color: b.color } : {}), ...(b.key ? { key: b.key } : {}), ...(b.tag ? { tag: b.tag } : {}) })}\n\`\`\``)
    else if (b.kind === 'flow') out.push(`\`\`\`flow\n${b.title ? `${yaml({ title: b.title })}\n` : ''}${b.colors ? `${yaml({ colors: b.colors })}\n` : ''}links:\n${b.links.map((l) => `  - { data: ${l.data}, from: ${endText(l.from)}, to: ${endText(l.to)}, value: ${columnText(l.value)} }`).join('\n')}\n\`\`\``)
    else if (b.kind === 'table') out.push(`\`\`\`table\n${yaml({ data: b.data, ...titled(b), ...(b.columns ? { columns: b.columns } : {}), ...(b.limit !== TABLE_ROWS_DEFAULT ? { limit: b.limit } : {}), ...(b.health ? { health: b.health } : {}), ...(b.groups ? { groups: b.groups } : {}), ...(b.totals ? { totals: b.totals } : {}), ...(b.blanks ? { blanks: b.blanks } : {}), ...(b.cells ? { cells: b.cells } : {}), ...(b.wrap ? { wrap: b.wrap } : {}), ...(b.signed ? { signed: b.signed } : {}), ...(b.group ? { group: b.group } : {}), ...(b.where ? { where: b.where } : {}) })}\n\`\`\``)
    else if (b.kind === 'scorecard') out.push(`\`\`\`scorecard\n${yaml({ data: b.data, ...titled(b), ...(b.label ? { label: b.label } : {}), ...(b.columns ? { columns: b.columns } : {}), ...(b.limit !== TABLE_ROWS_DEFAULT ? { limit: b.limit } : {}), ...(b.health ? { health: b.health } : {}), ...(b.trend ? { trend: b.trend } : {}), ...(b.mark ? { mark: b.mark } : {}), ...(b.cells ? { cells: b.cells } : {}), ...(b.wrap ? { wrap: b.wrap } : {}), ...(b.signed ? { signed: b.signed } : {}), ...(b.group ? { group: b.group } : {}), ...(b.where ? { where: b.where } : {}) })}\n\`\`\``)
    else if (b.kind === 'rest') out.push(`\`\`\`narrative\n${yaml({ rest: true, ...titled(b) })}\n\`\`\``)
    else out.push(`\`\`\`narrative\n${yaml({ data: b.data.length === 1 ? b.data[0] : b.data, ...titled(b), instruction: b.instruction })}\n\`\`\``)
  }
  return `${out.join('\n\n')}\n`
}

/** A layout read from text, as a form holds it. */
export function draftOf(layout: ReportLayout): LayoutDraft {
  return { ...(layout.writer ? { writer: layout.writer } : {}), ...(layout.covers ? { covers: layout.covers } : {}), ...(layout.carry === false ? { carry: false } : {}), data: layout.data, blocks: layout.blocks.map(({ line: _line, ...b }) => b as DraftBlock) }
}

/** Whether a name reads back as itself, written bare as a value in a one-line map. */
function bare(name: string): boolean {
  const doc = parseDocument(`{ k: ${name} }`)
  const node = doc.errors.length ? null : doc.getIn(['k'], true)
  return isScalar(node) && node.type === 'PLAIN' && node.source === name
}

/** A column as a flow's link writes it: bare where it reads back so, else spelled out. */
const columnText = (name: string): string => (bare(name) ? name : `{ column: ${JSON.stringify(name)} }`)
/** One end of a flow's link as text: a column bare, a node quoted. */
const endText = (end: FlowEnd): string => ('node' in end ? JSON.stringify(end.node) : columnText(end.column))

type Say = (line: number, message: string) => void

/**
 * A YAML map read with its lines, or null after saying why it is not one.
 * `named` reads a value that names something (a query id, a tool, an entity)
 * as it was written: YAML would read an id such as `5e3412` as a number, or
 * `0123` as 123, and the name would be lost.
 */
function yamlMap(body: string[], first: number, what: string, say: Say): { map: Record<string, unknown>; lineOf: (key: string) => number; named: (path: readonly (string | number)[]) => string | undefined; node: (path: readonly (string | number)[]) => unknown; lineAt: (path: readonly (string | number)[]) => number } | null {
  const counter = new LineCounter()
  const doc = parseDocument(body.join('\n'), { lineCounter: counter })
  if (doc.errors.length) {
    for (const e of doc.errors) say(first + (e.linePos?.[0]?.line ?? 1) - 1, `${what}: ${e.message.split('\n')[0]}`)
    return null
  }
  if (doc.contents !== null && !isMap(doc.contents)) {
    say(first, `${what} is a map of names and values`)
    return null
  }
  const lineOfKey = new Map<string, number>()
  for (const pair of (doc.contents as YAMLMap | null)?.items ?? []) {
    if (isScalar(pair.key) && pair.key.range) lineOfKey.set(String(pair.key.value), first + counter.linePos(pair.key.range[0]).line - 1)
  }
  const named = (path: readonly (string | number)[]): string | undefined => {
    const node = doc.getIn(path, true)
    if (isScalar(node) && typeof node.value === 'number' && typeof node.source === 'string') return text(node.source)
    return text(isScalar(node) ? node.value : node)
  }
  const node = (path: readonly (string | number)[]): unknown => doc.getIn(path, true)
  const lineAt = (path: readonly (string | number)[]): number => {
    const at = doc.getIn(path, true) as { range?: [number, number, number] } | undefined
    return at?.range ? first + counter.linePos(at.range[0]).line - 1 : first
  }
  return { map: (doc.toJS() ?? {}) as Record<string, unknown>, lineOf: (key) => lineOfKey.get(key) ?? first, named, node, lineAt }
}

/** Says each key a map holds that it may not, and says so as unknown, never passes over one. */
function onlyKeys(map: Record<string, unknown>, allowed: readonly string[], what: string, line: (key: string) => number, say: Say): void {
  for (const key of Object.keys(map)) if (!allowed.includes(key)) say(line(key), `${what}: unknown "${key}"; it takes ${allowed.join(', ')}`)
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined)

function readFront(body: string[], first: number, layout: ReportLayout, say: Say): void {
  const read = yamlMap(body, first, 'front matter', say)
  if (!read) return
  const { map, lineOf, named } = read
  onlyKeys(map, ['writer', 'covers', 'carry', 'data'], 'front matter', lineOf, say)
  if (map.carry !== undefined) {
    if (map.carry === false) layout.carry = false
    else if (map.carry !== true) say(lineOf('carry'), 'carry is true or false: false reads a past period only from what the history kept, never an estimate carried back')
  }
  if (map.covers !== undefined) {
    if (typeof map.covers === 'string' && (PERIOD_KINDS as readonly string[]).includes(map.covers)) layout.covers = map.covers as PeriodKind
    else if (typeof map.covers !== 'number' || !Number.isInteger(map.covers) || map.covers < 1 || map.covers > COVERS_MAX) say(lineOf('covers'), `covers is what each edition covers: ${PERIOD_KINDS.join(', ')}, or a whole number of days from 1 to ${COVERS_MAX.toLocaleString('en-US')}`)
    else layout.covers = map.covers
  }
  if (map.writer !== undefined) {
    const writer = named(['writer'])
    if (!writer) say(lineOf('writer'), 'writer names a runner tool by its action id')
    else layout.writer = writer
  }
  const data = map.data
  if (data === undefined || data === null) return
  if (typeof data !== 'object' || Array.isArray(data)) {
    say(lineOf('data'), 'data is a map of data sets by name')
    return
  }
  const entries = Object.entries(data as Record<string, unknown>)
  if (entries.length > DATA_SETS_MAX) say(lineOf('data'), `a report reads at most ${DATA_SETS_MAX} data sets`)
  // The line of each data set is where its name stands under data.
  const lineOfSet = (name: string) => {
    const i = body.findIndex((l) => new RegExp(`^\\s+${name}\\s*:`).test(l))
    return i < 0 ? lineOf('data') : first + i
  }
  for (const [name, def] of entries) {
    const line = lineOfSet(name)
    if (!NAME.test(name)) say(line, `data set "${name}": a name is lowercase letters, digits, and _`)
    if (!def || typeof def !== 'object' || Array.isArray(def)) {
      say(line, `data set "${name}" names a query or a tool`)
      continue
    }
    const d = def as Record<string, unknown>
    onlyKeys(d, ['query', 'tool', 'entity', 'inputs', 'behind'], `data set "${name}"`, () => line, say)
    const query = named(['data', name, 'query'])
    const tool = named(['data', name, 'tool'])
    const behind = named(['data', name, 'behind'])
    if (d.behind !== undefined && !behind) say(line, `data set "${name}": behind names the saved query that holds the rows behind its numbers`)
    const rows = behind ? { behind } : {}
    if (!!query === !!tool) say(line, `data set "${name}" names one query or one tool`)
    else if (query) {
      if (d.entity !== undefined || d.inputs !== undefined) say(line, `data set "${name}": a query takes no entity or inputs; its view is saved with it`)
      layout.data[name] = { query, ...rows }
    } else {
      const entity = named(['data', name, 'entity'])
      if (d.entity !== undefined && (!entity || !/^[^:]+:.+$/.test(entity))) say(line, `data set "${name}": entity is blueprint:key`)
      if (d.inputs !== undefined && (!d.inputs || typeof d.inputs !== 'object' || Array.isArray(d.inputs))) say(line, `data set "${name}": inputs is a map of the tool's inputs`)
      layout.data[name] = { tool: tool!, ...(entity ? { entity } : {}), ...(d.inputs && typeof d.inputs === 'object' ? { inputs: d.inputs as Record<string, unknown> } : {}), ...rows }
    }
  }
}

function readBlock(kind: string, body: string[], line: number, layout: ReportLayout, say: Say): void {
  if (!(BLOCK_KINDS as readonly string[]).includes(kind)) {
    say(line, kind ? `unknown block "${kind}": a block is ${BLOCK_KINDS.join(', ')}` : `a block names its kind after the fence: ${BLOCK_KINDS.join(', ')}`)
    return
  }
  const read = yamlMap(body, line + 1, `${kind} block`, say)
  if (!read) return
  const { map, lineOf, lineAt } = read
  const title = text(map.title)
  if (kind === 'chart' && map.type === 'flow') {
    say(lineOf('type'), 'chart block: a flow is a block of its own, ```flow, with links in place of data, x, and y')
    return
  }
  const data = text(map.data)
  const where = (key: string) => lineOf(key)
  if (kind === 'stats') {
    onlyKeys(map, ['data', 'title', 'items'], 'stats block', where, say)
    const raw = map.items
    if (raw !== undefined && (!Array.isArray(raw) || !raw.length)) {
      say(where('items'), 'stats block: items is a list of the numbers it shows; leave it out to show the numbers its data set brings')
      return
    }
    const items: StatItem[] = []
    for (const [i, entry] of ((raw as unknown[] | undefined) ?? []).entries()) {
      const what = `stats item ${i + 1}`
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        say(where('items'), `${what} is a map: name, of, column`)
        continue
      }
      const e = entry as Record<string, unknown>
      const at = lineAt(['items', i])
      onlyKeys(e, ['name', 'title', 'data', 'of', 'column', 'unit', 'decimals', 'better', 'good', 'bad', 'note', 'spark', 'also', 'lead', 'change'], what, () => at, say)
      const own = e.data === undefined ? undefined : text(e.data)
      if (e.data !== undefined && !own) say(at, `${what}: data names the data set it counts`)
      else if (own && !Object.hasOwn(layout.data, own)) say(at, `${what} reads data set "${own}", which the front matter does not declare${Object.keys(layout.data).length ? `: it declares ${Object.keys(layout.data).join(', ')}` : ''}`)
      else if (!own && !data) say(at, `${what}: name its data set, as data on the item or on the block`)
      const name = text(e.name)
      const of = text(e.of)
      const column = text(e.column)
      if (!name || !NAME.test(name)) say(at, `${what}: name is lowercase letters, digits, and _, the headline number's id`)
      if (!of || !(STAT_OF as readonly string[]).includes(of)) say(at, `${what}: of is one of ${STAT_OF.join(', ')}`)
      else if (of !== 'count' && !column) say(at, `${what}: ${of} reads a column; name it`)
      if (e.decimals !== undefined && !(Number.isInteger(e.decimals) && (e.decimals as number) >= 0 && (e.decimals as number) <= 4)) say(at, `${what}: decimals is 0 to 4`)
      if (e.better !== undefined && e.better !== 'up' && e.better !== 'down') say(at, `${what}: better is up or down`)
      const marks = readMarks(e, what, at, say)
      const note = e.note === undefined ? undefined : text(e.note)
      if (e.note !== undefined && !note) say(at, `${what}: note names a text column, whose value in the first row is written under the title`)
      const sparkMap = e.spark !== null && typeof e.spark === 'object' && !Array.isArray(e.spark) ? (e.spark as Record<string, unknown>) : null
      if (sparkMap) onlyKeys(sparkMap, ['column'], `${what}: spark`, () => at, say)
      const sparkNamed = sparkMap ? text(sparkMap.column) : typeof e.spark === 'string' ? text(e.spark) : undefined
      const spark: StatItem['spark'] = sparkNamed === undefined ? undefined : sparkMap ? { column: sparkNamed } : sparkNamed
      if (e.spark !== undefined && !spark) say(at, `${what}: spark is ${SPARK_EDITIONS}, the number's own values across the report's editions, or a number column of its data set drawn oldest row first, bare or as { column }`)
      let change: StatChange | undefined
      if (e.change !== undefined) {
        const c = e.change !== null && typeof e.change === 'object' && !Array.isArray(e.change) ? (e.change as Record<string, unknown>) : null
        if (c) onlyKeys(c, ['column', 'words'], `${what}: change`, () => at, say)
        const column = c ? text(c.column) : undefined
        if (!column) say(at, `${what}: change is { column, words }: a number column whose first row is how far it moved, read in place of the change since the edition before, and the words said after it, such as since yesterday`)
        else if (c!.words !== undefined && (typeof c!.words !== 'string' || !c!.words.trim())) say(at, `${what}: change: words are said after the change, such as since yesterday`)
        else change = { column, ...(typeof c!.words === 'string' ? { words: c!.words.trim() } : {}) }
      }
      const also = e.also === undefined ? undefined : readAlso(e.also, what, at, say)
      if (also && of === 'count') say(at, `${what}: also reads a column the way of does, so it goes on an item whose of reads one, not count`)
      if (e.lead !== undefined && e.lead !== true) say(at, `${what}: lead is true, on the one item drawn larger than the rest`)
      else if (e.lead === true && items.some((it) => it.lead)) say(at, `${what}: a stats block has one lead item`)
      if (name && of) items.push({ ...(marks ?? {}), ...(also && of !== 'count' ? { also } : {}), ...(e.lead === true && !items.some((it) => it.lead) ? { lead: true as const } : {}), ...(note ? { note } : {}), ...(spark ? { spark } : {}), ...(change ? { change } : {}), name, ...(text(e.title) ? { title: text(e.title)! } : {}), ...(own ? { data: own } : {}), of: of as StatOf, ...(column ? { column } : {}), ...(typeof e.unit === 'string' ? { unit: e.unit } : {}), ...(typeof e.decimals === 'number' ? { decimals: e.decimals } : {}), ...(e.better === 'up' || e.better === 'down' ? { better: e.better } : {}) })
    }
    if (!data && raw === undefined) say(line, 'stats block: data names the data set it counts, unless every item names its own')
    if (data || items.length) layout.blocks.push({ kind: 'stats', line, ...(data ? { data } : {}), items, ...(title ? { title } : {}) })
    return
  }
  if (kind === 'chart') {
    onlyKeys(map, ['type', 'data', 'title', 'x', 'y', 'note', 'colors', 'stack', 'max', 'min', 'axes', 'ends', 'direction', 'lines', 'dashed', 'color', 'key', 'tag'], 'chart block', where, say)
    const type = text(map.type)
    const x = text(map.x)
    const y = Array.isArray(map.y) ? map.y.map(text).filter((v): v is string => !!v) : text(map.y) ? [text(map.y)!] : []
    const typed = type !== undefined && (CHART_TYPES as readonly string[]).includes(type)
    if (map.type !== undefined && !typed) say(where('type'), `chart block: type is one of ${CHART_TYPES.join(', ')}`)
    if (!data) say(line, 'chart block: data names the data set it draws')
    if (map.x !== undefined && !x) say(where('x'), 'chart block: x names the column along the bottom, or each bar\'s label')
    if (map.y !== undefined && !y.length) say(where('y'), 'chart block: y names the number column it draws')
    else if (type === 'delta' && y.length > 1) say(where('y'), 'chart block: a delta chart draws one column')
    else if (type === 'bars' && y.length > STACK_MAX) say(where('y'), `chart block: a bars chart stacks at most ${STACK_MAX} columns`)
    const several = type === 'bars' && y.length > 1
    if (map.stack !== undefined && (typeof map.stack !== 'boolean' || !several)) say(where('stack'), 'chart block: stack is true or false, on a bars chart whose y names several columns: false draws each column as its own bar, side by side under its label')
    const grouped = several && map.stack === false
    if (map.direction !== undefined && (!(BAR_DIRECTIONS as readonly unknown[]).includes(map.direction) || type !== 'bars')) say(where('direction'), `chart block: direction is ${BAR_DIRECTIONS.join(' or ')}, on a bars chart: columns stand each row's bar upright over a bottom axis, as one a week`)
    const columns = type === 'bars' && map.direction === 'columns'
    // An axis is what a dashed line is read against: a trend has one, and so do columns.
    const axised = type === 'trend' || columns
    const note = map.note === undefined ? undefined : text(map.note)
    if (map.note !== undefined && (!note || type !== 'bars')) say(where('note'), 'chart block: note goes on a bars chart and names a text column, written after each bar in place of its amount')
    else if (note && grouped) say(where('note'), 'chart block: note goes on stacked bars or bars of one column; grouped bars say each bar\'s own amount')
    else if (note && columns) say(where('note'), 'chart block: note goes on bars drawn as rows, where words follow each bar; columns say each amount on their axis')
    let colors: PartColor[] | undefined
    if (map.colors !== undefined) {
      const raw = Array.isArray(map.colors) ? map.colors.map((c) => (c === 'grey' || c === 'gray' ? 'plain' : c)) : null
      if (!several) say(where('colors'), 'chart block: colors goes on a bars chart whose y names several columns, one colour a column')
      else if (!raw || raw.length !== y.length || raw.some((c) => !(PART_COLORS as readonly unknown[]).includes(c))) say(where('colors'), `chart block: colors is a list as long as y, each a role (series, good, watch, bad, plain or grey) or a hue (${HUES.join(', ')})`)
      else colors = raw as PartColor[]
    }
    const axis = (key: 'max' | 'min'): number | undefined => {
      const v = map[key]
      if (v === undefined) return undefined
      if (type !== 'trend' && !(key === 'max' && columns)) say(where(key), key === 'max' ? 'chart block: max goes on a trend chart or bars drawn as columns, where it fixes the top of its axis' : 'chart block: min goes on a trend chart, where it fixes the bottom of its axis; columns stand on zero')
      else if (typeof v !== 'number' || !Number.isFinite(v)) say(where(key), `chart block: ${key} is a number`)
      else return v
      return undefined
    }
    const max = axis('max')
    const min = axis('min')
    if (max !== undefined && min !== undefined && max <= min) say(where('max'), 'chart block: max is above min')
    if (map.axes !== undefined && (map.axes !== 'full' || type !== 'trend')) say(where('axes'), 'chart block: axes is full, on a trend chart: even gridlines with their values, and labels along the bottom')
    if (map.ends !== undefined && (typeof map.ends !== 'boolean' || type !== 'trend')) say(where('ends'), 'chart block: ends is true or false, on a trend chart: each line named at its end with its last value')
    const lines = map.lines === undefined ? null : readLines(read, axised, say)
    let dashed: string[] | undefined
    if (map.dashed !== undefined) {
      const raw = Array.isArray(map.dashed) ? map.dashed.map(text) : text(map.dashed) ? [text(map.dashed)] : null
      if (type !== 'trend') say(where('dashed'), 'chart block: dashed goes on a trend chart, naming the y columns drawn as dashed lines')
      else if (!raw || !raw.length || raw.some((c) => !c)) say(where('dashed'), 'chart block: dashed is a list of y columns, each drawn as a dashed line, such as the same week a year before')
      else if (!y.length) say(where('dashed'), 'chart block: dashed names columns of y, so name y too')
      else if (raw.some((c) => !y.includes(c!))) say(where('dashed'), `chart block: dashed names columns of y: ${raw.filter((c) => !y.includes(c!)).join(', ')} is not among ${y.join(', ')}`)
      else dashed = raw as string[]
    }
    const color = map.color === undefined ? undefined : text(map.color)
    if (map.color !== undefined && (!color || typeof map.color !== 'string')) say(where('color'), 'chart block: color names a column holding each row\'s colour word')
    else if (color && (type !== 'bars' || columns || y.length > 1)) say(where('color'), 'chart block: color goes on bars drawn as rows of one y column, naming a column that holds each row\'s colour word; bars of several columns take colors')
    const key = map.key === undefined ? undefined : map.key === 'amounts' && type === 'bars' && y.length > 1 ? 'amounts' as const : null
    if (key === null) say(where('key'), map.key === 'amounts' ? 'chart block: key goes on bars of several y columns, whose key names each part' : 'chart block: key is amounts, writing each part\'s total after its name in the key; left out, the key names the parts alone')
    const tag = map.tag === undefined ? undefined : text(map.tag)
    if (map.tag !== undefined && (!tag || typeof map.tag !== 'string')) say(where('tag'), 'chart block: tag names a column whose words stand in a small chip before each row\'s label')
    else if (tag && (type !== 'bars' || columns)) say(where('tag'), 'chart block: tag goes on bars drawn as rows, where each row has a label for its chip to stand before')
    if (data) layout.blocks.push({ kind: 'chart', line, data, y, ...(typed ? { type: type as ChartType } : {}), ...(x ? { x } : {}), ...(title ? { title } : {}), ...(note && type === 'bars' && !grouped && !columns ? { note } : {}), ...(colors ? { colors } : {}), ...(grouped ? { stack: false as const } : {}), ...(max !== undefined ? { max } : {}), ...(min !== undefined ? { min } : {}), ...(map.axes === 'full' && type === 'trend' ? { axes: 'full' as const } : {}), ...(map.ends === true && type === 'trend' ? { ends: true as const } : {}), ...(columns ? { direction: 'columns' as const } : {}), ...(lines?.length ? { lines } : {}), ...(dashed ? { dashed } : {}), ...(color && type === 'bars' && !columns && y.length <= 1 ? { color } : {}), ...(key ? { key } : {}), ...(tag && type === 'bars' && !columns ? { tag } : {}) })
    return
  }
  if (kind === 'flow') {
    readFlow(read, line, title, layout, say)
    return
  }
  if (kind === 'table' || kind === 'scorecard') {
    const what = `${kind} block`
    onlyKeys(map, kind === 'table' ? ['data', 'title', 'columns', 'limit', 'health', 'groups', 'totals', 'blanks', 'cells', 'wrap', 'signed', 'group', 'where'] : ['data', 'title', 'label', 'columns', 'limit', 'health', 'trend', 'mark', 'cells', 'wrap', 'signed', 'group', 'where'], what, where, say)
    if (!data) say(line, `${what}: data names the data set it lists`)
    const columns = map.columns === undefined ? undefined : Array.isArray(map.columns) ? map.columns.map(text).filter((v): v is string => !!v) : null
    if (columns === null || (columns && !columns.length)) say(where('columns'), `${what}: columns is a list of column names`)
    const limit = map.limit === undefined ? TABLE_ROWS_DEFAULT : map.limit
    if (!(Number.isInteger(limit) && (limit as number) >= 1 && (limit as number) <= TABLE_ROWS_MAX)) say(where('limit'), `${what}: limit is 1 to ${TABLE_ROWS_MAX}`)
    const health = readHealth(map.health, what, where('health'), say)
    const cells = readCells(read, what, columns ?? undefined, kind === 'scorecard' ? text(map.label) : undefined, say)
    let wrap: string[] | undefined
    if (map.wrap !== undefined) {
      const raw = Array.isArray(map.wrap) ? map.wrap.map(text) : text(map.wrap) ? [text(map.wrap)] : null
      if (!raw || !raw.length || raw.some((c) => !c)) say(where('wrap'), `${what}: wrap is a list of the columns whose cells show their whole text on as many lines as it takes`)
      else if (columns && raw.some((c) => !columns.includes(c!))) say(where('wrap'), `${what}: wrap names columns the block shows: ${raw.filter((c) => !columns.includes(c!)).join(', ')} is not among ${columns.join(', ')}`)
      else wrap = raw as string[]
    }
    let signed: string[] | undefined
    if (map.signed !== undefined) {
      const raw = Array.isArray(map.signed) ? map.signed.map(text) : text(map.signed) ? [text(map.signed)] : null
      if (!raw || !raw.length || raw.some((c) => !c)) say(where('signed'), `${what}: signed is a list of number columns, each written with + on a gain and − on a fall`)
      else if (columns && raw.some((c) => !columns.includes(c!))) say(where('signed'), `${what}: signed names columns the block shows: ${raw.filter((c) => !columns.includes(c!)).join(', ')} is not among ${columns.join(', ')}`)
      else signed = raw as string[]
    }
    const group = readRowGroup(read, what, say)
    const kept = readWhere(read, what, data ? layout.data[data] : undefined, say)
    const shared = { line, limit: limit as number, ...(columns ? { columns } : {}), ...(title ? { title } : {}), ...(health ? { health } : {}), ...(cells ? { cells } : {}), ...(wrap ? { wrap } : {}), ...(signed ? { signed } : {}), ...(group ? { group } : {}), ...(kept ? { where: kept } : {}) }
    if (kind === 'table') {
      const groups = readGroups(map.groups, columns ?? undefined, where('groups'), say)
      const totals = readTotals(map.totals, where('totals'), say)
      if (map.blanks !== undefined && map.blanks !== 'dash') say(where('blanks'), 'table block: blanks is dash: an empty cell of a number column is written as a dash')
      if (data) layout.blocks.push({ kind: 'table', data, ...shared, ...(groups ? { groups } : {}), ...(totals ? { totals } : {}), ...(map.blanks === 'dash' ? { blanks: 'dash' as const } : {}) })
      return
    }
    const label = text(map.label)
    if (map.label !== undefined && !label) say(where('label'), 'scorecard block: label names the column each row is named by')
    const trend = readTrend(map.trend, where('trend'), say)
    const mark = readMark(map.mark, where('mark'), say)
    if (data) layout.blocks.push({ kind: 'scorecard', data, ...shared, ...(label ? { label } : {}), ...(trend ? { trend } : {}), ...(mark ? { mark } : {}) })
    return
  }
  if (map.rest !== undefined) {
    onlyKeys(map, ['rest', 'title'], 'narrative block that goes on', where, say)
    if (map.rest !== true) say(where('rest'), 'narrative block: rest is true, on a block that goes on from the narrative before it')
    else layout.blocks.push({ kind: 'rest', line, ...(title ? { title } : {}) })
    return
  }
  onlyKeys(map, ['data', 'title', 'instruction'], 'narrative block', where, say)
  const sets = Array.isArray(map.data) ? map.data.map(text).filter((v): v is string => !!v) : data ? [data] : []
  const instruction = text(map.instruction)
  if (!sets.length) say(line, 'narrative block: data names the data sets its prose is written from')
  if (!instruction) say(line, 'narrative block: instruction says what the prose should say')
  if (sets.length && instruction) layout.blocks.push({ kind: 'narrative', line, data: sets, instruction, ...(title ? { title } : {}) })
}

/**
 * A flow block: a title, and links, a list of maps each with `data`, `from`,
 * `to`, and `value`. A bare `from` or `to` names a column, whose value in each
 * row names the node; a quoted one names the node itself. Links between nodes
 * the layout names itself must not loop: that is known before any data is read.
 */
function readFlow(read: NonNullable<ReturnType<typeof yamlMap>>, line: number, title: string | undefined, layout: ReportLayout, say: Say): void {
  const { map, lineOf, node, lineAt } = read
  const what = 'flow block'
  onlyKeys(map, ['title', 'links', 'colors'], what, lineOf, say)
  let colors: Record<string, PartColor> | undefined
  if (map.colors !== undefined) {
    const given = map.colors
    const words = given && typeof given === 'object' && !Array.isArray(given) ? Object.entries(given as Record<string, unknown>) : null
    const bad = words?.find(([, w]) => tintOf(w) === null)
    if (!words || !words.length) say(lineOf('colors'), `${what}: colors is a map of node names, each to its colour word: a role (series, good, watch, bad, plain or grey) or a hue (${HUES.join(', ')})`)
    else if (bad) say(lineAt(['colors', bad[0]]), `${what}: colors of "${bad[0]}" is a role (series, good, watch, bad, plain or grey) or a hue (${HUES.join(', ')})`)
    else colors = Object.fromEntries(words.map(([name, w]) => [name, tintOf(w)!]))
  }
  const raw = node(['links'])
  if (!isSeq(raw) || !raw.items.length) {
    say(map.links === undefined ? line : lineOf('links'), `${what}: links is a list of the links it draws, each { data, from, to, value }`)
    return
  }
  if (raw.items.length > FLOW_LINKS_MAX) say(lineOf('links'), `${what} reads at most ${FLOW_LINKS_MAX} lists of links`)
  const links: FlowLinks[] = []
  const lines: number[] = []
  const column = (at: number, key: string, n: number): string | null => {
    const v = node(['links', at, key])
    // A value is always a column, so it may be quoted as well as bare.
    if (isScalar(v)) {
      const said = v.type === 'PLAIN' && typeof v.source === 'string' && v.source.trim() ? v.source.trim() : text(v.value)
      if (said) return said
    } else if (isMap(v)) {
      const m = (v.toJSON() ?? {}) as Record<string, unknown>
      if (Object.keys(m).length === 1 && text(m.column)) return text(m.column)!
    }
    say(n, `flow link ${at + 1}: ${key} names a number column of its data set`)
    return null
  }
  const end = (at: number, key: 'from' | 'to', n: number): FlowEnd | null => {
    const v = node(['links', at, key])
    if (isScalar(v) && (v.type === 'QUOTE_DOUBLE' || v.type === 'QUOTE_SINGLE')) {
      const name = text(v.value)
      if (name) return { node: name }
    } else if (isScalar(v) && v.type === 'PLAIN') {
      const name = typeof v.source === 'string' && v.source.trim() ? v.source.trim() : text(v.value)
      if (name) return { column: name }
    } else if (isMap(v)) {
      const m = (v.toJSON() ?? {}) as Record<string, unknown>
      const keys = Object.keys(m)
      if (keys.length === 1 && keys[0] === 'node' && text(m.node)) return { node: text(m.node)! }
      if (keys.length === 1 && keys[0] === 'column' && text(m.column)) return { column: text(m.column)! }
    }
    say(n, `flow link ${at + 1}: ${key} is a column, whose value in each row names the node, or a node's own name in quotes, as "Total"`)
    return null
  }
  for (const [at, item] of raw.items.entries()) {
    const n = lineAt(['links', at])
    if (!isMap(item)) {
      say(n, `flow link ${at + 1} is a map: data, from, to, value`)
      continue
    }
    const e = (item.toJSON() ?? {}) as Record<string, unknown>
    onlyKeys(e, ['data', 'from', 'to', 'value'], `flow link ${at + 1}`, () => n, say)
    const data = text(e.data)
    if (!data) say(n, `flow link ${at + 1}: data names the data set whose rows are its links`)
    const from = e.from === undefined ? (say(n, `flow link ${at + 1}: from names where it flows from`), null) : end(at, 'from', n)
    const to = e.to === undefined ? (say(n, `flow link ${at + 1}: to names where it flows to`), null) : end(at, 'to', n)
    const value = e.value === undefined ? (say(n, `flow link ${at + 1}: value names the number column that says how much flows`), null) : column(at, 'value', n)
    if (from && to && 'column' in from && 'column' in to && from.column === to.column) say(n, `flow link ${at + 1}: from and to read the same column, so each row would flow into itself`)
    if (data && from && to && value) {
      links.push({ data, from, to, value })
      lines.push(n)
    }
  }
  // Links between named nodes are known now: a loop among them is refused at the link that closes it.
  const next = new Map<string, string[]>()
  for (const [i, l] of links.entries()) {
    if (!('node' in l.from) || !('node' in l.to)) continue
    next.set(l.from.node, [...(next.get(l.from.node) ?? []), l.to.node])
    const loop = pathBetween(next, l.to.node, l.from.node)
    if (loop) {
      say(lines[i]!, `flow link ${i + 1}: the links make a loop, ${[l.from.node, ...loop].join(' → ')}; a flow only moves on`)
      next.get(l.from.node)!.pop()
    }
  }
  layout.blocks.push({ kind: 'flow', line, links, ...(title ? { title } : {}), ...(colors ? { colors } : {}) })
}

/** The nodes from one node to another along the links, both ends kept, or null when none leads there. */
function pathBetween(next: ReadonlyMap<string, readonly string[]>, from: string, to: string): string[] | null {
  const came = new Map<string, string | null>([[from, null]])
  const queue = [from]
  while (queue.length) {
    const at = queue.shift()!
    if (at === to) {
      const path = [at]
      for (let p = came.get(at); p !== null && p !== undefined; p = came.get(p)) path.unshift(p)
      return path
    }
    for (const n of next.get(at) ?? []) if (!came.has(n)) {
      came.set(n, at)
      queue.push(n)
    }
  }
  return null
}

/**
 * A chart's `lines`: a list of dashed lines, each `{ y, label }` at a value
 * of its axis or `{ x, label }` at the point along its bottom whose `x` says
 * it. `x` is read as it was written, so a day or a week number keeps its form.
 */
/** A stats item's `also`: a column, or a map of its column and the `unit` and `decimals` it is said by. */
function readAlso(raw: unknown, what: string, at: number, say: Say): AlsoDef | null {
  const about = `${what}: also`
  if (typeof raw === 'string' && raw.trim()) return { column: raw.trim() }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    say(at, `${about} names the column of a second number, written after the first with a slash, or is a map { column, unit, decimals }`)
    return null
  }
  const e = raw as Record<string, unknown>
  onlyKeys(e, ['column', 'unit', 'decimals'], about, () => at, say)
  const column = text(e.column)
  if (!column) say(at, `${about}: column names the column of the second number`)
  if (e.unit !== undefined && typeof e.unit !== 'string') say(at, `${about}: unit is the words written after the second number, such as " h"`)
  if (e.decimals !== undefined && !(Number.isInteger(e.decimals) && (e.decimals as number) >= 0 && (e.decimals as number) <= 4)) say(at, `${about}: decimals is 0 to 4`)
  if (!column) return null
  return { column, ...(typeof e.unit === 'string' ? { unit: e.unit } : {}), ...(Number.isInteger(e.decimals) && (e.decimals as number) >= 0 && (e.decimals as number) <= 4 ? { decimals: e.decimals as number } : {}) }
}

function readLines(read: NonNullable<ReturnType<typeof yamlMap>>, axised: boolean, say: Say): ChartLine[] | null {
  const { map, lineOf, named, lineAt } = read
  const what = 'chart block: lines'
  if (!axised) {
    say(lineOf('lines'), `${what} go on a chart with an axis: a trend, or bars drawn as columns (direction: columns)`)
    return null
  }
  const raw = map.lines
  if (!Array.isArray(raw) || !raw.length) {
    say(lineOf('lines'), `${what} is a list of dashed lines, each { y: <value>, label } across at a value, { x: <point>, label } at one point along the bottom, or { changes: <column>, label } at each point where a column's value changes`)
    return null
  }
  if (raw.length > LINES_MAX) say(lineOf('lines'), `${what}: a chart draws at most ${LINES_MAX}`)
  const out: ChartLine[] = []
  for (const [i, entry] of raw.entries()) {
    const at = lineAt(['lines', i])
    const about = `${what}: line ${i + 1}`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      say(at, `${about} is a map: { y, label } or { x, label }`)
      continue
    }
    const e = entry as Record<string, unknown>
    onlyKeys(e, ['x', 'y', 'changes', 'label'], about, () => at, say)
    const label = e.label === undefined ? undefined : text(e.label)
    if (e.label !== undefined && !label) say(at, `${about}: label is the words beside it`)
    const places = [e.x, e.y, e.changes].filter((v) => v !== undefined).length
    if (places !== 1) say(at, `${about} names one place: y, a value its axis reads; x, the point along the bottom whose x says it; or changes, a column whose every change of value it marks`)
    else if (e.changes !== undefined) {
      const changes = named(['lines', i, 'changes'])
      if (!changes) say(at, `${about}: changes names a column of the chart's data set; a line stands at each point where its value differs from the point before, its label saying {{ from }} and {{ to }}`)
      else out.push({ changes, ...(label ? { label } : {}) })
    }
    else if (e.y !== undefined && e.y !== null && typeof e.y === 'object' && !Array.isArray(e.y)) {
      const v = e.y as Record<string, unknown>
      const from = `${about}: y`
      onlyKeys(v, ['column', 'of'], from, () => at, say)
      const column = text(v.column)
      const of = v.of === undefined ? 'first' : text(v.of)
      const ofs = STAT_OF.filter((o) => o !== 'count')
      if (!column) say(at, `${from} names a column of the chart's data set: { column, of }, its value where the line stands`)
      else if (!of || !(ofs as readonly string[]).includes(of)) say(at, `${from}: of is one of ${ofs.join(', ')}; left out, first`)
      else out.push({ y: { column, of: of as LineValue['of'] }, ...(label ? { label } : {}) })
    } else if (e.y !== undefined) {
      if (typeof e.y !== 'number' || !Number.isFinite(e.y)) say(at, `${about}: y is a number on the chart's axis, such as 0.75 for a target of 75%, or { column, of }, a value of the chart's data set`)
      else out.push({ y: e.y, ...(label ? { label } : {}) })
    } else {
      const x = named(['lines', i, 'x'])
      if (!x) say(at, `${about}: x is the value of the chart's x column at the point it marks, such as 2026-03-02`)
      else if (!label) say(at, `${about}: a line at a point along the bottom says why with a label`)
      else out.push({ x, label })
    }
  }
  return out.length === raw.length ? out : null
}

/**
 * A table's or a scorecard's `cells`: by a column it shows, how its cells
 * draw. A column it draws must be one the block shows (not a scorecard's
 * label), and a split's parts are columns of the same data set.
 */
function readCells(read: NonNullable<ReturnType<typeof yamlMap>>, what: string, shown: readonly string[] | undefined, label: string | undefined, say: Say): Record<string, CellDef> | null {
  const { map, lineOf, lineAt } = read
  if (map.cells === undefined) return null
  const about = `${what}: cells`
  const raw = map.cells
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length) {
    say(lineOf('cells'), `${about} is a map of the columns it draws, each { as: ${CELL_KINDS.join(' | ')} }, or plain words with any of { dot, tag, tone, strong, note }, each naming a column of the same row`)
    return null
  }
  const out: Record<string, CellDef> = {}
  const listOf = (v: unknown): string[] | null => (Array.isArray(v) && v.length ? v.map(text).filter((c): c is string => !!c) : null)
  for (const [column, entry] of Object.entries(raw as Record<string, unknown>)) {
    const at = lineAt(['cells', column])
    const cell = `${about}: "${column}"`
    // A scorecard's label names each row: it takes a chip after its words and a note under them, and nothing else.
    const isLabel = label !== undefined && column === label
    const labelOnly = !!entry && typeof entry === 'object' && !Array.isArray(entry) && Object.keys(entry).length > 0 && Object.keys(entry).every((k) => k === 'tag' || k === 'note' || k === 'before')
    if (isLabel && !labelOnly) say(at, `${cell} is the scorecard's label, which names each row; it takes only tag, a chip after its words, and note with before, a second line under them`)
    else if (!isLabel && shown && !shown.includes(column)) say(at, `${cell} is not among the columns the block shows: ${shown.join(', ')}`)
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      say(at, `${cell} is a map: { as: ${CELL_KINDS.join(' | ')} }, or plain words with any of { dot, tag, tone, strong, note }`)
      continue
    }
    const e = entry as Record<string, unknown>
    const as = e.as
    if (as === undefined && (e.dot !== undefined || e.tag !== undefined || e.tone !== undefined || e.strong !== undefined || e.note !== undefined || e.before !== undefined)) {
      onlyKeys(e, ['dot', 'tag', 'tone', 'strong', 'note', 'before'], cell, () => at, say)
      const named = (k: 'dot' | 'tag' | 'tone' | 'strong' | 'note') => (typeof e[k] === 'string' ? text(e[k]) : undefined)
      const [dot, tag, tone, strong, note] = [named('dot'), named('tag'), named('tone'), named('strong'), named('note')]
      const before = typeof e.before === 'string' && e.before.trim() ? e.before : undefined
      if (e.dot !== undefined && !dot) say(at, `${cell}: dot names a column of the same row holding a colour word, drawn as a small square before the words`)
      else if (e.tag !== undefined && !tag) say(at, `${cell}: tag names a column of the same row whose words stand in a small chip after the cell's own`)
      else if (e.tone !== undefined && !tone) say(at, `${cell}: tone names a column of the same row holding good, watch, or bad, the tone its words are written in`)
      else if (e.strong !== undefined && !strong) say(at, `${cell}: strong names a column of the same row whose true or non-zero value writes its words bold`)
      else if (e.note !== undefined && !note) say(at, `${cell}: note names a column of the same row whose words stand small and muted on a second line under the cell's own`)
      else if (e.before !== undefined && (!before || !note)) say(at, `${cell}: before is the fixed words written ahead of the note, such as "Next: ", on a cell that names a note`)
      else out[column] = { ...(dot ? { dot } : {}), ...(tag ? { tag } : {}), ...(tone ? { tone } : {}), ...(strong ? { strong } : {}), ...(note ? { note } : {}), ...(before ? { before } : {}) }
    } else if (as === 'change') {
      onlyKeys(e, ['as', 'was', 'better'], cell, () => at, say)
      const was = typeof e.was === 'string' ? text(e.was) : undefined
      if (!was) say(at, `${cell}: was names a number column of the same row holding what the cell's number was before, written muted ahead of it: 0.6 → 1.2 h`)
      else if (e.better !== undefined && e.better !== 'up' && e.better !== 'down') say(at, `${cell}: better is up or down, so a move reads as good or bad; left out, a move is only a move`)
      else {
        const better: 'up' | 'down' | undefined = e.better === 'up' || e.better === 'down' ? e.better : undefined
        out[column] = { as: 'change', was, ...(better ? { better } : {}) }
      }
    } else if (as === 'bar') {
      onlyKeys(e, ['as', 'max', 'target'], cell, () => at, say)
      const bad = (k: 'max' | 'target') => e[k] !== undefined && (typeof e[k] !== 'number' || !Number.isFinite(e[k]))
      if (bad('max') || (typeof e.max === 'number' && e.max <= 0)) say(at, `${cell}: max is the number a full bar stands for, above zero; left out, the column's largest shown`)
      else if (bad('target')) say(at, `${cell}: target is a number, marked on the bar with a tick`)
      else out[column] = { as: 'bar', ...(typeof e.max === 'number' ? { max: e.max } : {}), ...(typeof e.target === 'number' ? { target: e.target } : {}) }
    } else if (as === 'split') {
      onlyKeys(e, ['as', 'from', 'colors'], cell, () => at, say)
      const from = listOf(e.from)
      if (!from || from.length < 2) say(at, `${cell}: from is a list of at least two number columns of the same row, the parts of its bar`)
      else if (from.length > STACK_MAX) say(at, `${cell}: a split bar holds at most ${STACK_MAX} parts`)
      else {
        const colors = e.colors === undefined ? undefined : Array.isArray(e.colors) ? e.colors.map((c) => (c === 'grey' || c === 'gray' ? 'plain' : c)) : null
        if (colors !== undefined && (!colors || colors.length !== from.length || colors.some((c) => !(PART_COLORS as readonly unknown[]).includes(c)))) say(at, `${cell}: colors is a list as long as from, each a role (series, good, watch, bad, plain or grey) or a hue (${HUES.join(', ')})`)
        else out[column] = { as: 'split', from, ...(colors ? { colors: colors as PartColor[] } : {}) }
      }
    } else if (as === 'spark') {
      onlyKeys(e, ['as', 'from'], cell, () => at, say)
      const from = e.from === undefined ? undefined : listOf(e.from)
      if (from === null || (from && from.length < 2)) say(at, `${cell}: from is a list of at least two number columns of the same row, oldest first; left out, the cell's own list of numbers`)
      else if (from && from.length > SPARK_MAX) say(at, `${cell}: a small line draws at most ${SPARK_MAX} points`)
      else out[column] = { as: 'spark', ...(from ? { from } : {}) }
    } else if (as === 'code') {
      onlyKeys(e, ['as', 'split'], cell, () => at, say)
      if (e.split !== undefined && (typeof e.split !== 'string' || !e.split.trim())) say(at, `${cell}: split is the text between the codes a value holds, such as ", ", each drawn as its own chip`)
      else out[column] = { as: 'code', ...(typeof e.split === 'string' ? { split: e.split } : {}) }
    } else say(at, `${cell}: as is ${CELL_KINDS.join(', ')}; or leave as out for plain words and name dot (a coloured square before them), tag (a chip after them), tone (a column of good, watch, or bad they are written in), strong (a column whose true value writes them bold), or note (a column whose words stand under them, after before)`)
  }
  return Object.keys(out).length === Object.keys(raw).length ? out : null
}

/** A table's or a scorecard's `group`: the column it heads its rows by, bare or as `{ by, names, order, bar }`. */
function readRowGroup(read: NonNullable<ReturnType<typeof yamlMap>>, what: string, say: Say): RowGroupDef | null {
  const { map, lineOf, named } = read
  if (map.group === undefined) return null
  const at = lineOf('group')
  const about = `${what}: group`
  if (typeof map.group === 'string' || typeof map.group === 'number') {
    const by = named(['group'])
    if (by) return { by }
  }
  if (!map.group || typeof map.group !== 'object' || Array.isArray(map.group)) {
    say(at, `${about} names the column its rows are headed by, bare or as { by, names, order, bar }`)
    return null
  }
  const g = map.group as Record<string, unknown>
  onlyKeys(g, ['by', 'names', 'order', 'bar'], about, () => at, say)
  const by = named(['group', 'by'])
  if (!by) {
    say(at, `${about}: by names the column whose value heads each group of rows`)
    return null
  }
  let names: Record<string, string> | undefined
  if (g.names !== undefined) {
    const raw = g.names
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length || Object.values(raw).some((v) => typeof v !== 'string' || !v.trim())) {
      say(at, `${about}: names is a map of each value to the words its heading says, such as { reliability: Reliability }`)
      return null
    }
    names = Object.fromEntries(Object.entries(raw as Record<string, string>).map(([k, v]) => [k, v.trim()]))
  }
  let order: string[] | undefined
  if (g.order !== undefined) {
    const raw = Array.isArray(g.order) ? g.order.map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null)) : null
    if (!raw || !raw.length || raw.some((v) => v === null) || new Set(raw).size !== raw.length) {
      say(at, `${about}: order is a list of the column's values, each once, in the order their groups stand; values it leaves out follow in the data's order`)
      return null
    }
    order = raw as string[]
  }
  let bar: RowGroupDef['bar']
  if (g.bar !== undefined) {
    const raw = g.bar !== null && typeof g.bar === 'object' && !Array.isArray(g.bar) ? (g.bar as Record<string, unknown>) : null
    if (raw) onlyKeys(raw, ['column', 'max', 'unit'], `${about}: bar`, () => at, say)
    const column = raw ? named(['group', 'bar', 'column']) : typeof g.bar === 'string' ? named(['group', 'bar']) : undefined
    if (!column) say(at, `${about}: bar is { column, max, unit }: a number column whose value in the group's first row its heading draws as a bar and says, such as 77% read`)
    else if (raw && raw.max !== undefined && (typeof raw.max !== 'number' || !Number.isFinite(raw.max) || raw.max <= 0)) say(at, `${about}: bar: max is the number a full bar stands for, above zero; left out, the largest of the headings'`)
    else if (raw && raw.unit !== undefined && typeof raw.unit !== 'string') say(at, `${about}: bar: unit is written after the number, such as "% read"`)
    else bar = { column, ...(raw && typeof raw.max === 'number' ? { max: raw.max } : {}), ...(raw && typeof raw.unit === 'string' ? { unit: raw.unit } : {}) }
    if (!bar) return null
  }
  return { by, ...(names ? { names } : {}), ...(order ? { order } : {}), ...(bar ? { bar } : {}) }
}

/**
 * A table's or a scorecard's `where`: the rows of a tool's data set it keeps,
 * by one column's value. A saved query filters its own rows (ORY-5005), so a
 * block over one takes no `where`.
 */
function readWhere(read: NonNullable<ReturnType<typeof yamlMap>>, what: string, def: DataSetDef | undefined, say: Say): RowWhere | null {
  const { map, lineOf, named } = read
  if (map.where === undefined) return null
  const at = lineOf('where')
  const about = `${what}: where`
  if (def && 'query' in def) {
    say(at, `${about} leaves out rows of a tool's data set; a saved query filters its own rows, so set the filter on query ${def.query} (ORY-5005)`)
    return null
  }
  const w = map.where !== null && typeof map.where === 'object' && !Array.isArray(map.where) ? (map.where as Record<string, unknown>) : null
  if (w) onlyKeys(w, ['column', 'is', 'not'], about, () => at, say)
  const column = w ? named(['where', 'column']) : undefined
  const listOf = (v: unknown): (string | number | boolean)[] | null => {
    const all = Array.isArray(v) ? v : [v]
    return all.length && all.every((x) => typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') ? (all as (string | number | boolean)[]) : null
  }
  const is = w?.is === undefined ? undefined : listOf(w.is)
  const not = w?.not === undefined ? undefined : listOf(w.not)
  if (!w || !column || (w.is === undefined) === (w.not === undefined) || is === null || not === null) {
    say(at, `${about} is { column, is } or { column, not }: the rows it keeps are those whose value of the column is one of is, or none of not, a value or a list, such as { column: state, not: not_applicable }`)
    return null
  }
  return { column, ...(is ? { is } : {}), ...(not ? { not } : {}) }
}

/** The marks a map sets, `good` and `bad` together, or null where it sets none or says them wrongly. */
function readMarks(e: Record<string, unknown>, what: string, line: number, say: Say): Health | null {
  if (e.good === undefined && e.bad === undefined) return null
  if (typeof e.good !== 'number' || typeof e.bad !== 'number' || !Number.isFinite(e.good) || !Number.isFinite(e.bad)) say(line, `${what}: good and bad are two numbers, set together`)
  else if (e.good === e.bad) say(line, `${what}: good and bad differ; higher is better where good is the larger`)
  else return { good: e.good, bad: e.bad }
  return null
}

/** A block's `health`: the marks of each column it names. */
function readHealth(raw: unknown, what: string, line: number, say: Say): Record<string, Health> | null {
  if (raw === undefined) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length) {
    say(line, `${what}: health is a map of columns, each with good and bad`)
    return null
  }
  const out: Record<string, Health> = {}
  for (const [column, entry] of Object.entries(raw as Record<string, unknown>)) {
    const about = `${what}: health of "${column}"`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      say(line, `${about} is a map: good, bad`)
      continue
    }
    onlyKeys(entry as Record<string, unknown>, ['good', 'bad'], about, () => line, say)
    const marks = readMarks(entry as Record<string, unknown>, about, line, say)
    if (marks) out[column] = marks
    else if ((entry as Record<string, unknown>).good === undefined && (entry as Record<string, unknown>).bad === undefined) say(line, `${about} sets good and bad`)
  }
  return Object.keys(out).length ? out : null
}

/** A scorecard's `trend`: the columns its bars are drawn from, oldest first. */
function readTrend(raw: unknown, line: number, say: Say): TrendDef | null {
  if (raw === undefined) return null
  const what = 'scorecard block: trend'
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    say(line, `${what} is a map: columns, title, good, bad`)
    return null
  }
  const t = raw as Record<string, unknown>
  onlyKeys(t, ['columns', 'title', 'good', 'bad', 'as'], what, () => line, say)
  if (t.as !== undefined && !(TREND_SHAPES as readonly unknown[]).includes(t.as)) say(line, `${what}: as is ${TREND_SHAPES.join(' or ')}`)
  const columns = Array.isArray(t.columns) ? t.columns.map(text).filter((v): v is string => !!v) : []
  if (!columns.length) say(line, `${what}: columns is a list of number columns, oldest first`)
  else if (columns.length > TREND_BARS_MAX) say(line, `${what} draws at most ${TREND_BARS_MAX} bars`)
  const marks = readMarks(t, what, line, say)
  const title = text(t.title)
  return columns.length ? { columns, ...(title ? { title } : {}), ...(marks ?? {}), ...(t.as === 'line' || t.as === 'bars' ? { as: t.as } : {}) } : null
}

/** A table's `groups`: a list of headers, each over columns side by side, none in two. Where the block names its columns, each group's are among them, next to each other and in their order. */
function readGroups(raw: unknown, shown: readonly string[] | undefined, line: number, say: Say): TableGroup[] | null {
  if (raw === undefined) return null
  const what = 'table block: groups'
  if (!Array.isArray(raw) || !raw.length) {
    say(line, `${what} is a list of headers, each { title, columns }`)
    return null
  }
  const out: TableGroup[] = []
  const taken = new Set<string>()
  for (const [i, g] of raw.entries()) {
    const about = `${what}: group ${i + 1}`
    if (!g || typeof g !== 'object' || Array.isArray(g)) {
      say(line, `${about} is a map: title, columns`)
      continue
    }
    const e = g as Record<string, unknown>
    onlyKeys(e, ['title', 'columns'], about, () => line, say)
    const title = text(e.title)
    const columns = Array.isArray(e.columns) ? e.columns.map(text).filter((v): v is string => !!v) : []
    if (!title) say(line, `${about}: title is the words over its columns`)
    if (!columns.length) {
      say(line, `${about}: columns is a list of the columns under it, side by side`)
      continue
    }
    const twice = columns.find((c) => taken.has(c))
    if (twice) say(line, `${about}: column "${twice}" is under another group already`)
    for (const c of columns) taken.add(c)
    if (shown) {
      const at = columns.map((c) => shown.indexOf(c))
      const missing = columns.find((_c, k) => at[k]! < 0)
      if (missing) say(line, `${about}: column "${missing}" is not among the columns the table shows`)
      else if (at.some((p, k) => k > 0 && p !== at[k - 1]! + 1)) say(line, `${about}: its columns stand side by side, in the order the table shows them`)
    }
    if (title) out.push({ title, columns })
  }
  return out.length === raw.length ? out : null
}

/** A table's `totals`: the words of its first cell, and how each column it names is worked out. */
function readTotals(raw: unknown, line: number, say: Say): TotalsDef | null {
  if (raw === undefined) return null
  const what = 'table block: totals'
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    say(line, `${what} is a map: title, columns`)
    return null
  }
  const t = raw as Record<string, unknown>
  onlyKeys(t, ['title', 'columns'], what, () => line, say)
  const title = text(t.title)
  if (t.title !== undefined && !title) say(line, `${what}: title is the words its first cell says`)
  const cols = t.columns
  if (!cols || typeof cols !== 'object' || Array.isArray(cols) || !Object.keys(cols).length) {
    say(line, `${what}: columns is a map of columns, each ${TOTAL_OF.join(', ')}, or { ratio: { of, over } }`)
    return null
  }
  const columns: Record<string, TotalOf> = {}
  for (const [column, how] of Object.entries(cols as Record<string, unknown>)) {
    if (typeof how === 'string' && (TOTAL_OF as readonly string[]).includes(how)) {
      columns[column] = how as TotalOf
      continue
    }
    const ratio = how && typeof how === 'object' && !Array.isArray(how) && Object.keys(how).length === 1 ? (how as { ratio?: unknown }).ratio : undefined
    const r = ratio && typeof ratio === 'object' && !Array.isArray(ratio) ? (ratio as Record<string, unknown>) : null
    const of = r ? text(r.of) : undefined
    const over = r ? text(r.over) : undefined
    if (r && of && over && Object.keys(r).length === 2) columns[column] = { ratio: { of, over } }
    else say(line, `${what}: "${column}" is ${TOTAL_OF.join(', ')}, or { ratio: { of: <column>, over: <column> } }, the sum of one over the sum of the other as a percentage`)
  }
  return Object.keys(columns).length === Object.keys(cols).length ? { ...(title ? { title } : {}), columns } : null
}

/** A scorecard's `mark`: its column's title and the word for each mark. */
function readMark(raw: unknown, line: number, say: Say): MarkDef | null {
  if (raw === undefined) return null
  const what = 'scorecard block: mark'
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    say(line, `${what} is a map: title, names`)
    return null
  }
  const m = raw as Record<string, unknown>
  onlyKeys(m, ['title', 'names'], what, () => line, say)
  const title = text(m.title)
  if (m.title !== undefined && !title) say(line, `${what}: title heads its column`)
  const names: MarkDef['names'] = {}
  if (m.names !== undefined) {
    if (!m.names || typeof m.names !== 'object' || Array.isArray(m.names)) say(line, `${what}: names is a map of good, watch, and bad, each a word`)
    else {
      onlyKeys(m.names as Record<string, unknown>, ['good', 'watch', 'bad'], `${what}: names`, () => line, say)
      for (const k of ['good', 'watch', 'bad'] as const) {
        const v = (m.names as Record<string, unknown>)[k]
        if (v === undefined) continue
        const word = text(v)
        if (!word) say(line, `${what}: names: ${k} is a word`)
        else names[k] = word
      }
    }
  }
  return { ...(title ? { title } : {}), ...(Object.keys(names).length ? { names } : {}) }
}

// What a report run asks -----------------------------------------------------

/** What a run of an action with the `report` backend asks of the hub. Its inputs, each by its fixed name, are checked by the action's own kinds first. */
export const REPORT_VERBS = ['create', 'edit', 'recipients', 'readers', 'close', 'hand', 'move', 'remove', 'publish', 'preview'] as const
export type ReportVerb = (typeof REPORT_VERBS)[number]

/** The inputs each verb reads, by name, and whether it needs them. */
export const REPORT_INPUTS: Record<ReportVerb, { name: string; required: boolean; kinds: string[] }[]> = {
  create: [
    { name: 'title', required: true, kinds: ['string', 'text'] },
    { name: 'home', required: true, kinds: ['entity', 'string'] },
    { name: 'layout', required: true, kinds: ['markdown', 'text', 'attachment'] },
    { name: 'recipients', required: false, kinds: ['email'] },
    { name: 'note', required: false, kinds: ['string', 'text', 'markdown'] },
    { name: 'closed', required: false, kinds: ['boolean'] },
  ],
  edit: [
    { name: 'layout', required: false, kinds: ['markdown', 'text', 'attachment'] },
    { name: 'version', required: false, kinds: ['number'] },
    { name: 'note', required: false, kinds: ['string', 'text', 'markdown'] },
  ],
  recipients: [{ name: 'recipients', required: true, kinds: ['email'] }],
  readers: [{ name: 'readers', required: true, kinds: ['string', 'email'] }],
  close: [{ name: 'closed', required: true, kinds: ['boolean'] }],
  hand: [{ name: 'owner', required: true, kinds: ['email'] }],
  move: [{ name: 'home', required: true, kinds: ['entity', 'string'] }],
  remove: [],
  publish: [],
  preview: [{ name: 'fresh', required: false, kinds: ['boolean'] }],
}

// What a run gathers ---------------------------------------------------------

export interface DataColumn {
  id: string
  title: string
  /** How its numbers are said, where its source says: a unit after each, and how many places. */
  unit?: string
  decimals?: number
  /** How its numbers are shown, such as money: a saved query's column brings its field's. It wins over `unit` and `decimals`. */
  format?: FieldFormat
  /** Its cells are links: a saved query's column of a url field brings this, with the field's own `icon`. */
  link?: { icon?: string | false }
  /** Its cells are moments in time: a saved query's column of a datetime field brings this, so each is said in the report's clock. */
  time?: true
}

/** The rows of one data set as one run read them: what an edition keeps of it. */
export interface DataSet {
  columns: DataColumn[]
  rows: unknown[][]
  /** How many rows it had before any were left out. */
  total: number
  /** More rows than an edition keeps; the first are kept. */
  truncated: boolean
  /** Why it holds nothing, when it could not be read. */
  error?: string
  /** What its source already worked out of it: a saved query's totals and chart. */
  shape?: DataShape
  /** Read from the past where the history was not whole (ORY-3004, ORY-3005): the columns it could not fill or filled by carrying the earliest known state back, the rows (by index) that hold such a value, and why. */
  estimated?: { columns: string[]; rows: number[]; why: string }
}

/** What a data set's source says of it beyond its rows, so a block that says nothing of its own shows it as its source does. */
export interface DataShape {
  /** One number over every row, such as a saved query's total of a column. */
  totals?: { name: string; title: string; value: number | null; format?: FieldFormat }[]
  chart?: { type?: ChartType; x: string; y: string[] }
}

/** A name a headline number may take, from any text. */
export function nameOf(text: string): string {
  const name = text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return /^[a-z]/.test(name) ? name : `n_${name}`
}

/** The data sets a stats block reads: its own, and each its items name, once each. */
export function statsReads(block: Pick<Extract<LayoutBlock, { kind: 'stats' }>, 'data' | 'items'>): string[] {
  const own = block.items.length ? block.items.map((i) => i.data ?? block.data) : [block.data]
  return [...new Set(own.filter((d): d is string => !!d))]
}

/**
 * The numbers a stats block shows: its own items, each over its own data set
 * or else the block's, or what the block's data set brings, else how many
 * rows it holds. Each brings the format its column or total is shown with,
 * such as money; a count is a count whatever it counts.
 */
export function statsOf(block: Extract<LayoutBlock, { kind: 'stats' }>, data: Record<string, DataSet>): { item: StatItem; value: number | null; gap?: string; format?: FieldFormat }[] {
  const setOf = (name: string | undefined) => (name && data[name]) || gap('not read')
  if (block.items.length)
    return block.items.map((item) => {
      const set = setOf(item.data ?? block.data)
      return { item, ...statOf(item, set), ...shownAs(item.of === 'count' ? undefined : set.columns[columnIndex(set, item.column!)]?.format) }
    })
  const set = setOf(block.data)
  if (set.error) return [{ item: { name: `${block.data}_rows`, title: 'Rows', of: 'count' }, value: null, gap: set.error }]
  const totals = set.shape?.totals ?? []
  if (!totals.length) return [{ item: { name: `${block.data}_rows`, title: 'Rows', of: 'count' }, value: set.total }]
  return totals.map((t) => ({ item: { name: `${block.data}_${nameOf(t.name)}`, title: t.title, of: 'first' as const }, value: t.value, ...shownAs(t.format) }))
}

const shownAs = (format: FieldFormat | undefined): { format?: FieldFormat } => (format ? { format } : {})

/** The one format every amount of a block is said in: the format its columns share, else none, so columns of mixed formats read as plain numbers. */
export function sharedFormat(formats: readonly (FieldFormat | undefined)[]): FieldFormat | undefined {
  return formats.length && formats.every((f) => JSON.stringify(f) === JSON.stringify(formats[0])) ? formats[0] : undefined
}

/** What a chart block draws: its own type and columns, else its data set's chart, else bars of the first number column by the first column. */
export function chartOf(block: Extract<LayoutBlock, { kind: 'chart' }>, set: DataSet): { type: ChartType; x: string; y: string[] } | { gap: string } {
  const hint = set.shape?.chart
  const type = block.type ?? hint?.type ?? 'bars'
  const x = block.x ?? hint?.x ?? set.columns[0]?.id
  if (x === undefined) return { gap: 'no column to draw' }
  const xi = columnIndex(set, x)
  const numbers = set.columns.filter((_c, i) => i !== xi && set.rows.some((r) => typeof r[i] === 'number')).map((c) => c.id)
  // Bars stack their columns only where the layout itself asks for bars of several.
  const most = type === 'trend' ? 4 : type === 'bars' && block.type === 'bars' && block.y.length > 1 ? STACK_MAX : 1
  const y = (block.y.length ? block.y : hint?.y?.length ? hint.y : numbers).slice(0, most)
  return y.length ? { type, x, y } : { gap: 'no number column to draw' }
}

/** The most rows of one data set an edition keeps. */
export const DATA_ROWS_MAX = 5_000

/** The rows a runner tool answered with: a JSON list of objects, or `{ columns, rows }`, or `{ rows: [objects] }`. */
export function tableOf(answer: string): DataSet {
  let parsed: unknown
  try {
    parsed = JSON.parse(answer)
  } catch {
    return gap('the tool did not answer with JSON')
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && Array.isArray((parsed as { rows?: unknown }).rows) ? (parsed as { rows: unknown[] }).rows : null
  const named = parsed && typeof parsed === 'object' && Array.isArray((parsed as { columns?: unknown }).columns) ? (parsed as { columns: unknown[] }).columns.map(columnOf) : null
  if (!list) return gap('the tool answered JSON that is not a list of rows')
  if (named) {
    if (named.some((c) => c === null) || list.some((r) => !Array.isArray(r))) return gap('the tool named columns, so each row is a list of values')
    const twice = named.find((c, i) => named.findIndex((d) => d!.id === c!.id) !== i)
    if (twice) return gap(`the tool named column "${twice.id}" twice: each column's id names it alone, and only its title may repeat`)
    return capped(named as DataColumn[], list as unknown[][])
  }
  if (list.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) return gap('each row the tool answered is an object of column values')
  const ids: string[] = []
  for (const r of list as Record<string, unknown>[]) for (const k of Object.keys(r)) if (!ids.includes(k)) ids.push(k)
  return capped(ids.map((id) => ({ id, title: id })), (list as Record<string, unknown>[]).map((r) => ids.map((id) => r[id] ?? null)))
}

/** A column as a tool names it: its id alone, or its id with the title and the unit and places its numbers are said with. */
function columnOf(c: unknown): DataColumn | null {
  if (typeof c === 'string') return c ? { id: c, title: c } : null
  if (!c || typeof c !== 'object') return null
  const { id, title, unit, decimals, format } = c as Record<string, unknown>
  if (typeof id !== 'string' || !id) return null
  const money = moneyOf(format)
  return { id, title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 80) : id, ...(typeof unit === 'string' && unit ? { unit: unit.slice(0, 12) } : {}), ...(typeof decimals === 'number' && Number.isInteger(decimals) && decimals >= 0 && decimals <= 6 ? { decimals } : {}), ...(money ? { format: money } : {}) }
}

/** A column's format as a tool says it: money, `{ kind: currency, currency, minor }`, with a currency code the runtime knows. */
function moneyOf(v: unknown): FieldFormat | null {
  if (!v || typeof v !== 'object') return null
  const { kind, currency, minor } = v as Record<string, unknown>
  if (kind !== 'currency' || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return null
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency })
  } catch {
    return null
  }
  return { kind: 'currency', currency, ...(minor === true ? { minor: true } : {}) }
}

/** A number as a column says it: as its format says, such as money, else with its unit and places. */
export function amountOf(value: number | null, column: Pick<DataColumn, 'unit' | 'decimals' | 'format'> | undefined): string {
  if (value !== null && column?.format?.kind === 'currency') return formatCurrency(value, column.format, 'en-US')
  return formatNumber(value, column?.decimals, column?.unit)
}

/**
 * A cell as its column says it: a moment in the report's clock (`zone`) where
 * the column holds times, a number as its format, unit, or places say where it
 * names any, else as `cellText` says any value.
 */
export function cellOf(v: unknown, column: DataColumn | undefined, zone?: string): string {
  if (column?.time) return Array.isArray(v) ? v.map((x) => timeText(x, zone)).join(', ') : timeText(v, zone)
  return typeof v === 'number' && Number.isFinite(v) && column && (column.format || column.unit !== undefined || column.decimals !== undefined) ? amountOf(v, column) : cellText(v)
}

/** A day alone, such as `2026-11-30`: it names no moment, so it is said as that day in every clock. */
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A moment as an ISO time names it, or null where the value names none. */
export function momentOf(v: unknown): { at: Date; day: boolean } | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null
  const at = DAY.test(v) ? new Date(`${v}T00:00:00Z`) : new Date(v)
  return Number.isFinite(at.getTime()) ? { at, day: DAY.test(v) } : null
}

/** A moment as a person reads it in `zone` (UTC where none is given), such as `Nov 30, 2026, 9:09 AM CST`; a day alone as `Nov 30, 2026`. Anything else as `cellText` says it. */
export function timeText(v: unknown, zone?: string): string {
  const m = momentOf(v)
  if (!m) return cellText(v)
  return new Intl.DateTimeFormat('en-US', m.day ? { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: zone ?? 'UTC' }).format(m.at)
}

/** A moment as a writer is given it: as a reader says it in `zone`, its weekday first, such as `Mon, Nov 30, 2026, 9:09 AM CST`; a day alone as `Mon, Nov 30, 2026`. Anything else as it is. */
function writerTime(v: unknown, zone?: string): unknown {
  const m = momentOf(v)
  if (!m) return v
  return new Intl.DateTimeFormat('en-US', m.day ? { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' } : { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: zone ?? 'UTC' }).format(m.at)
}

/** A data set of these rows, the first `DATA_ROWS_MAX` kept. */
export function capped(columns: DataColumn[], rows: unknown[][], total = rows.length): DataSet {
  return { columns, rows: rows.slice(0, DATA_ROWS_MAX), total, truncated: rows.length > DATA_ROWS_MAX || total > rows.length }
}

/** A data set that could not be read, saying why. */
export function gap(error: string): DataSet {
  return { columns: [], rows: [], total: 0, truncated: false, error }
}

/** The index of a column by its id, or by its title without regard to case; -1 when it has none. */
export function columnIndex(set: DataSet, name: string): number {
  const byId = set.columns.findIndex((c) => c.id === name)
  if (byId >= 0) return byId
  const lower = name.toLowerCase()
  return set.columns.findIndex((c) => c.title.toLowerCase() === lower)
}

/** A cell as a number, or null when it is not one. */
export function numberOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v)
  if (typeof v === 'boolean') return v ? 1 : 0
  return null
}

/** A cell as text a person reads. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v)) return v.map(cellText).join(', ')
  if (typeof v === 'object') return JSON.stringify(v)
  // A number that is not whole is said to two places: a mean of a column is no place for fourteen digits.
  if (typeof v === 'number' && !Number.isInteger(v)) return String(Math.round(v * 100) / 100)
  return String(v)
}

/** A link column's cell as its links, each said by its place; null for a column of anything else. */
function linksIn(v: unknown, column: DataColumn): EditionLink[] | null {
  if (!column.link) return null
  return linksOf(v).map((url) => {
    const icon = linkIcon(column.link, url)
    return { url, label: siteName(url), ...(icon ? { icon } : {}) }
  })
}

/** Every icon an edition's links wear. */
export function iconsOf(content: Pick<EditionContent, 'blocks'>): string[] {
  const names = new Set<string>()
  for (const b of content.blocks) if (b.kind === 'table') for (const row of b.links ?? []) for (const cell of row) for (const l of cell ?? []) if (l.icon) names.add(l.icon)
  return [...names]
}

/** One stat's number over a data set, or null with why. */
export function statOf(item: StatItem, set: DataSet): { value: number | null; gap?: string } {
  if (set.error) return { value: null, gap: set.error }
  if (item.of === 'count') return { value: set.total }
  const i = columnIndex(set, item.column!)
  if (i < 0) return { value: null, gap: `no column "${item.column}"` }
  const values = set.rows.map((r) => numberOf(r[i])).filter((v): v is number => v !== null)
  if (!values.length) return { value: null }
  switch (item.of) {
    case 'sum': return { value: values.reduce((a, b) => a + b, 0) }
    case 'avg': return { value: values.reduce((a, b) => a + b, 0) / values.length }
    case 'min': return { value: Math.min(...values) }
    case 'max': return { value: Math.max(...values) }
    case 'first': return { value: values[0]! }
    case 'last': return { value: values[values.length - 1]! }
  }
}

// What an edition keeps --------------------------------------------------------

export interface EditionStat {
  name: string
  title: string
  value: number | null
  /** The same number in the edition before, when there was one. */
  was: number | null
  unit?: string
  decimals?: number
  /** How it is shown, such as money: its column's or its total's format, unless its item names a `unit`. */
  format?: FieldFormat
  better?: 'up' | 'down'
  /** Where the number stands against its marks, when its layout set them. */
  tone?: Tone
  /** The words its item's `note` column held in the first row, written under its number. */
  note?: string
  /** Its item's `spark` column, row by row, the last `SPARK_MAX`: drawn as a small line under the number. */
  spark?: (number | null)[]
  /** Its item's second number, written after the first with a soft slash, said by its own unit and places where its item gave them. */
  also?: { value: number | null; unit?: string; decimals?: number; format?: FieldFormat }
  /** The block's lead number, drawn larger. */
  lead?: true
  /** How far it moved as its data set says, where its item reads its change from a column: said in place of the change since `was`, with its `words`. */
  change?: { by: number | null; words?: string }
}

/** A dashed line an edition's chart draws: across at `y`, a value of its axis, or upright at `at`, the index of a point along its bottom. */
export type EditionLine = { y: number; label?: string } | { at: number; label: string }

/**
 * How one column's cells draw, as an edition keeps it: a bar up to `max`
 * with a tick at `target`; a split bar of `parts`, the titles of the columns
 * its pieces come from; a small line; or a code chip. The cell's text is
 * still its plain value, which every place that cannot draw shows.
 */
export type EditionCell =
  | { as: 'bar'; max: number; target?: number }
  | { as: 'split'; parts: string[]; colors?: PartColor[] }
  | { as: 'spark' }
  | { as: 'code'; split?: string }
  | { as: 'dot' }
  /** Its words, then a chip of the row's `tags`; after a coloured square too where `dot`. */
  | { as: 'tag'; dot?: true }
  /** What it was, muted, an arrow, then what it is, bold: the row's `shifts` say each. */
  | { as: 'change' }

/** A cell's number beside what it was, as words: `tone` where it moved and its layout said which way is better. */
export interface CellShift {
  was: string
  now: string
  tone?: Tone
}

/** A heading row a table or a scorecard draws before its row `at`: the group's words, and its bar where the layout asked for one, `text` saying its number. */
export interface RowSection {
  at: number
  title: string
  bar?: { value: number | null; max: number; text: string }
}

/** Which rows of its data set a table's download holds, in the order it shows them, where it keeps some or heads them by a column: `group` the heading column's title and each row's heading. */
export interface TableSheet {
  rows: number[]
  group?: { title: string; names: string[] }
}

/** How a plain cell's words are written, read from its row: in a tone, with no mark, and bold. */
export interface CellLook {
  ink?: Tone
  strong?: true
}

/** One cell of a scorecard's row, and where it stands when its column is judged. */
export interface ScoreCell {
  text: string
  tone?: Tone
  /** The numbers it draws, where its column draws as a bar, a split, or a small line. */
  values?: (number | null)[]
  /** The colour of the square before its words, where its column draws a dot and its row named one. */
  tint?: PartColor
  /** The words of the chip after its own, where its column draws a tag and its row holds some. */
  tag?: string
  /** How its words are written, where its column reads a tone or a weight from its row. */
  look?: CellLook
  /** Its second line, small and muted, where its column names a note. */
  note?: string
  /** What it was and is, where its column draws as a change. */
  shift?: CellShift
}

/** One row of a scorecard. `tone` is the worst of its judged cells, or null when none was. */
export interface ScoreRow {
  label: string
  /** The words of the chip after its label, where the label takes a tag and the row holds some. */
  tag?: string
  /** The label's second line, small and muted, where the label names a note. */
  note?: string
  tone: Tone | null
  cells: ScoreCell[]
  trend?: { label: string; value: number | null; tone?: Tone }[]
}

/** One node of a flow: its name, its column (how many links lie between it and a node nothing flows into, the most there are), and the most of what flows into or out of it. */
export interface FlowNode {
  name: string
  depth: number
  value: number
  /** Its colour, where the layout names one for it: its bands take it too. */
  color?: PartColor
}

/** One link of a flow, between two nodes by their place in its list of nodes: every row that links the two, added up. */
export interface FlowEdge {
  from: number
  to: number
  value: number
}

export interface ChartPoint {
  label: string
  value: number | null
  /** For a delta: the same label's value in the edition before. */
  was?: number | null
}

/** A block as an edition keeps it: everything drawing needs, and nothing it must read again. `gap` says why a block holds nothing. */
export type EditionBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'stats'; title?: string; items: EditionStat[]; gap?: string; estimated?: string }
  /** `format` is how every amount is said, where every `y` column shares one, such as money. */
  /**
   * `stacked`: bars whose series lie end to end in each row, `colors` naming each series' colour and `notes` each row's words after its bar.
   * `grouped`: bars a series each, side by side under each row's label, `colors` naming each series' colour.
   * `max`, `min`, `axes`, and `ends` say how a trend's axis and lines are drawn, as its layout asked.
   * `columns` stands bars upright over a bottom axis (`max` fixes its top); `lines` are the dashed lines drawn across it.
   * `dashed` names the series, by index, drawn as dashed lines; `tints` lies over the points of bars of one series, each row's colour or null; `amounts` is each series' total, written after its name in the key.
   */
  | { kind: 'chart'; type: ChartType; title?: string; x: string; series: { name: string; points: ChartPoint[] }[]; format?: FieldFormat; gap?: string; estimated?: string; stacked?: true; grouped?: true; colors?: PartColor[]; notes?: string[]; max?: number; min?: number; axes?: 'full'; ends?: true; columns?: true; lines?: EditionLine[]; dashed?: number[]; tints?: (PartColor | null)[]; amounts?: number[]; tags?: (string | null)[] }
  /** `format` is how every amount is said, where every list of links reads a column of one format; `below` counts the rows left out for flowing less than nothing. */
  | { kind: 'flow'; title?: string; nodes: FlowNode[]; links: FlowEdge[]; format?: FieldFormat; below?: number; gap?: string; estimated?: string }
  /**
   * `tones` lies over `rows`, cell for cell, when the layout judged a column; `links` does, where a column's cells are links. `marked` names the rows, by index, that hold an estimate.
   * `data` names the data set it shows and `ids` its columns there, in the order shown, so its download is the kept rows of what it shows (`tableSource`).
   */
  /**
   * `groups` heads the columns, each header over `span` of them, a null title over columns under none. `totals` is the last row, its first cell its title, worked out over every row the data set kept (`values`, the numbers its download holds).
   * `dashes` marks the columns whose empty cells are written as a dash.
   * `cells` says, column by column, how a column's cells draw (null where they are text), and `drawn` lies over `rows` with the numbers each drawn cell draws; `tints` the colour of each dot, and `tags` the words of each chip.
   * `wraps` marks the columns whose cells show their whole text on several lines.
   * `looks` lies over `rows`: how each cell's words are written, where its column reads a tone or a weight from its row.
   * `notes` lies over `rows`: each cell's second line, where its column names one; `shifts` what each change cell was and is.
   * `sections` are the heading rows it draws between its rows, where the layout heads them by a column; `sheet` the rows its download holds.
   */
  | { kind: 'table'; title?: string; columns: string[]; rows: string[][]; tones?: (Tone | null)[][]; links?: (EditionLink[] | null)[][]; total: number; gap?: string; estimated?: string; marked?: number[]; data?: string; ids?: string[]; groups?: { title: string | null; span: number }[]; totals?: { cells: string[]; values: (number | null)[] }; dashes?: boolean[]; cells?: (EditionCell | null)[]; drawn?: ((number | null)[] | null)[][]; tints?: (PartColor | null)[][]; tags?: (string | null)[][]; wraps?: boolean[]; looks?: (CellLook | null)[][]; notes?: (string | null)[][]; shifts?: (CellShift | null)[][]; sections?: RowSection[]; sheet?: TableSheet }
  /** `line` draws each row's trend as a small line; `mark` draws each row's mark as its own last column, with a word for each tone. `cells` says how each column's cells draw, whose numbers each cell keeps as `values`. */
  | { kind: 'scorecard'; title?: string; label: string; columns: string[]; trend?: string; rows: ScoreRow[]; total: number; gap?: string; estimated?: string; line?: true; mark?: { title: string; names: Partial<Record<Tone, string>> }; cells?: (EditionCell | null)[]; wraps?: boolean[]; sections?: RowSection[] }
  /** `lead` marks the one paragraph that stands before the rest of its prose, which a later block draws. */
  | { kind: 'narrative'; title?: string; text: string | null; gap?: string; lead?: boolean }

/** A link a cell holds, said by the place it points into, never its address; `icon` names the picture it wears, kept in the edition's `icons`. */
export interface EditionLink {
  url: string
  label: string
  icon?: string
}

/** A picture an edition draws, as a data URI: `light` where the light theme draws it in another ink. */
export interface EditionIcon {
  dark: string
  light?: string
}

export interface EditionContent {
  title: string
  number: number
  publishedAt: string
  /** The title of the report's home, as its owner sees it. */
  home?: string
  /** The time zone its date is said in: the schedule's that fired it, else its owner's. */
  zone?: string
  /** What it covers: a number of days, its publish day the last, or the kind of period it is published for. */
  covers?: number | PeriodKind
  /** The period it covers, by key, such as `2026-03` (ORY-5012). */
  period?: string
  /** Which publish of its period it is: the first is 1, and publishing the period again makes the next. */
  revision?: number
  /** The edition its numbers' changes are against, as it was when this one was published: for a period, the standing revision of the period before (ORY-5012). Absent where none was, and on an edition kept before it said so. */
  before?: { number: number; period?: string; revision?: number }
  blocks: EditionBlock[]
  /** The pictures its links wear, by icon name, so drawing reads nothing again. */
  icons?: Record<string, EditionIcon>
}

/** A name of a section as a person or an address writes it: its words, any case, spaces or hyphens alike. */
const sectionKey = (name: string): string => name.trim().toLowerCase().replace(/[\s_-]+/g, '-')

/** The names a section of these blocks answers to: every heading's words, and every titled block's title, in order. */
export function sectionNames(blocks: readonly EditionBlock[]): string[] {
  return [...new Set(blocks.flatMap((b) => (b.kind === 'heading' ? [b.text] : 'title' in b && b.title ? [b.title] : [])))]
}

/**
 * One section of an edition, by name: a heading and every block under it
 * until the next heading as high or higher, or one block by its title. A
 * heading wins a name a block's title shares. The heading itself is left out:
 * whoever shows the section names it. Null when nothing answers to the name.
 */
export function sectionOf(blocks: readonly EditionBlock[], name: string): { title: string; blocks: EditionBlock[] } | null {
  const key = sectionKey(name)
  const at = blocks.findIndex((b) => b.kind === 'heading' && sectionKey(b.text) === key)
  const head = blocks[at]
  if (head?.kind === 'heading') {
    const end = blocks.findIndex((b, i) => i > at && b.kind === 'heading' && b.level <= head.level)
    return { title: head.text, blocks: blocks.slice(at + 1, end < 0 ? undefined : end) }
  }
  const one = blocks.find((b) => b.kind !== 'heading' && 'title' in b && b.title && sectionKey(b.title) === key)
  return one && 'title' in one && one.title ? { title: one.title, blocks: [{ ...one, title: undefined } as EditionBlock] } : null
}

/** What the edition before this one kept, for a change since then. */
export interface Before {
  /** Which edition it is, so the edition kept names what its changes are against; absent for a draft's numbers before. */
  number?: number
  period?: string
  revision?: number
  headline: Record<string, number | null>
  data: Record<string, DataSet>
}

/** The headline numbers of a layout over these data sets, by stat name. */
export function headlineOf(blocks: readonly EditionBlock[]): Record<string, number | null> {
  return Object.fromEntries(blocks.flatMap((b) => (b.kind === 'stats' ? b.items.map((i) => [i.name, i.value]) : [])))
}

/** The prose each narrative block was given, by its index among the layout's blocks; a block given none says why. */
export type Prose = Map<number, { text: string } | { gap: string }>

/**
 * The blocks an edition keeps, from a layout, the data sets one run read,
 * the prose written for its narrative blocks, and the edition before it.
 */
export function buildContent(written: ReportLayout, data: Record<string, DataSet>, prose: Prose, before: Before | null, head: Pick<EditionContent, 'title' | 'number' | 'publishedAt' | 'home' | 'zone' | 'period' | 'revision'>, past: Past = {}): EditionContent {
  const layout = filled(written, head.period)
  // The rows a table or a scorecard keeps and heads, by its index: what it draws and what marks its estimates.
  const shaped = new Map<number, DataSet>()
  const blocks = layout.blocks.map((b, index): EditionBlock => {
    switch (b.kind) {
      case 'heading':
        return { kind: 'heading', level: b.level, text: b.text }
      case 'text':
        return { kind: 'text', text: b.text }
      case 'stats': {
        const worked = statsOf(b, data)
        // An item's own unit says how it reads, over the format its column brings.
        const notes = worked.map(({ item }) => noteOf(item.note, data[item.data ?? b.data ?? ''], head.zone))
        const sparks = worked.map(({ item, value }) => (item.spark === SPARK_EDITIONS ? { values: [...(past[item.name] ?? []), value].slice(-SPARK_MAX) } : sparkOf(sparkColumn(item.spark) ?? undefined, data[item.data ?? b.data ?? ''])))
        const changes = worked.map(({ item }) => statChangeOf(item.change, data[item.data ?? b.data ?? '']))
        const alsos = worked.map(({ item, format }) => alsoOf(item, format, data[item.data ?? b.data ?? '']))
        const items = worked.map(({ item, value, format }, k): EditionStat => ({ ...(alsos[k]!.also ? { also: alsos[k]!.also } : {}), ...(item.lead ? { lead: true as const } : {}), name: item.name, title: item.title ?? item.name, value, was: before?.headline[item.name] ?? null, ...(item.unit !== undefined ? { unit: item.unit } : shownAs(format)), ...(item.decimals !== undefined ? { decimals: item.decimals } : {}), ...(item.better ? { better: item.better } : {}), ...toned(item.good !== undefined && item.bad !== undefined ? toneOf(value, { good: item.good, bad: item.bad }) : null), ...(notes[k]!.text ? { note: notes[k]!.text } : {}), ...(sparks[k]!.values ? { spark: sparks[k]!.values } : {}), ...(changes[k]!.change ? { change: changes[k]!.change } : {}) }))
        const missing = [...worked.map((w) => w.gap), ...notes.map((n) => n.gap), ...sparks.map((n) => n.gap), ...alsos.map((n) => n.gap), ...changes.map((n) => n.gap)].find((g) => g)
        return { kind: 'stats', items, ...(b.title ? { title: b.title } : {}), ...(missing ? { gap: missing } : {}) }
      }
      case 'chart': {
        const set = data[b.data] ?? gap('not read')
        const title = b.title ? { title: b.title } : {}
        if (set.error) return { kind: 'chart', type: b.type ?? 'bars', x: b.x ?? '', series: [], gap: set.error, ...title }
        const drawn = chartOf(b, set)
        if ('gap' in drawn) return { kind: 'chart', type: b.type ?? 'bars', x: b.x ?? '', series: [], gap: drawn.gap, ...title }
        const xi = columnIndex(set, drawn.x)
        const missing = [drawn.x, ...drawn.y, ...(b.note ? [b.note] : []), ...(b.color ? [b.color] : []), ...(b.tag ? [b.tag] : [])].find((c) => columnIndex(set, c) < 0)
        if (missing) return { kind: 'chart', type: drawn.type, x: drawn.x, series: [], gap: `no column "${missing}"`, ...title }
        const series = drawn.y.map((y) => {
          const yi = columnIndex(set, y)
          const points: ChartPoint[] = set.rows.slice(0, TABLE_ROWS_MAX).map((r) => ({ label: cellText(r[xi]), value: numberOf(r[yi]) }))
          if (drawn.type === 'delta') {
            const prev = before?.data[b.data]
            const pxi = prev ? columnIndex(prev, drawn.x) : -1
            const pyi = prev ? columnIndex(prev, y) : -1
            const was = new Map(pxi >= 0 && pyi >= 0 ? prev!.rows.map((r) => [cellText(r[pxi]), numberOf(r[pyi])]) : [])
            for (const p of points) p.was = was.get(p.label) ?? null
          }
          return { name: set.columns[yi]!.title, points }
        })
        const format = sharedFormat(drawn.y.map((y) => set.columns[columnIndex(set, y)]!.format))
        const ni = b.note ? columnIndex(set, b.note) : -1
        const drawing = {
          ...(drawn.type === 'bars' && series.length > 1 ? (b.stack === false ? { grouped: true as const } : { stacked: true as const }) : {}),
          ...(b.colors && series.length > 1 ? { colors: b.colors.slice(0, series.length) } : {}),
          ...(ni >= 0 && drawn.type === 'bars' ? { notes: set.rows.slice(0, TABLE_ROWS_MAX).map((r) => cellOf(r[ni], set.columns[ni], head.zone)) } : {}),
          ...(drawn.type === 'trend' ? { ...(b.max !== undefined ? { max: b.max } : {}), ...(b.min !== undefined ? { min: b.min } : {}), ...(b.axes ? { axes: b.axes } : {}), ...(b.ends ? { ends: b.ends } : {}) } : {}),
          ...(drawn.type === 'bars' && b.direction === 'columns' ? { columns: true as const, ...(b.max !== undefined ? { max: b.max } : {}) } : {}),
        }
        const axised = drawn.type === 'trend' || (drawn.type === 'bars' && b.direction === 'columns')
        const lines = axised && b.lines ? linesOf(valuedLines(b.lines, set), set.rows.slice(0, TABLE_ROWS_MAX).map((r) => [cellText(r[xi]), cellOf(r[xi], set.columns[xi], head.zone)])) : []
        const changed = axised && b.lines ? changeLines(b.lines, set, TABLE_ROWS_MAX, head.zone) : null
        if (changed && 'gap' in changed) return { kind: 'chart', type: drawn.type, x: drawn.x, series: [], gap: changed.gap, ...title }
        if (changed) lines.push(...changed.lines)
        if (lines.length) Object.assign(drawing, { lines })
        const dashed = drawn.type === 'trend' && b.dashed ? drawn.y.flatMap((y, k) => (b.dashed!.includes(y) ? [k] : [])) : []
        if (dashed.length) Object.assign(drawing, { dashed })
        if (b.key === 'amounts' && series.length > 1) Object.assign(drawing, { amounts: series.map((s) => s.points.reduce((a, p) => a + (p.value ?? 0), 0)) })
        const ci = b.color && drawn.type === 'bars' && b.direction !== 'columns' && series.length === 1 ? columnIndex(set, b.color) : -1
        if (ci >= 0) Object.assign(drawing, { tints: set.rows.slice(0, TABLE_ROWS_MAX).map((r) => tintOf(r[ci])) })
        const gi = b.tag && drawn.type === 'bars' && b.direction !== 'columns' ? columnIndex(set, b.tag) : -1
        const tags = gi >= 0 ? set.rows.slice(0, TABLE_ROWS_MAX).map((r) => tagText(r[gi])) : []
        if (tags.some((t) => t)) Object.assign(drawing, { tags })
        return { kind: 'chart', type: drawn.type, x: set.columns[xi]!.title, series, ...shownAs(format), ...title, ...drawing }
      }
      case 'flow':
        return { kind: 'flow', ...flowOf(b, data), ...(b.title ? { title: b.title } : {}) }
      case 'table': {
        const read = data[b.data] ?? gap('not read')
        const title = b.title ? { title: b.title } : {}
        const source = tableSource(b, read)
        if (read.error) return { kind: 'table', columns: [], rows: [], total: 0, gap: read.error, ...title, ...source }
        const kept = keptRows(b, read)
        if ('gap' in kept) return { kind: 'table', columns: [], rows: [], total: read.total, gap: kept.gap, ...title, ...source }
        const set = kept.set
        if (kept.set !== read) shaped.set(index, set)
        const wanted = b.columns ?? set.columns.map((c) => c.id)
        const missing = wanted.find((c) => columnIndex(set, c) < 0)
        if (missing) return { kind: 'table', columns: [], rows: [], total: set.total, gap: `no column "${missing}"`, ...title, ...source }
        const idx = wanted.map((c) => columnIndex(set, c))
        const marks = marksOf(b.health, set, idx)
        if ('gap' in marks) return { kind: 'table', columns: [], rows: [], total: set.total, gap: marks.gap, ...title, ...source }
        const rows = set.rows.slice(0, b.limit)
        const linked = idx.some((i) => set.columns[i]!.link)
        const groups = b.groups ? groupsOf(b.groups, set, idx) : null
        if (groups && 'gap' in groups) return { kind: 'table', columns: [], rows: [], total: set.total, gap: groups.gap, ...title, ...source }
        const totals = b.totals ? totalsOf(b.totals, set, idx, head.zone) : null
        if (totals && 'gap' in totals) return { kind: 'table', columns: [], rows: [], total: set.total, gap: totals.gap, ...title, ...source }
        const dashes = b.blanks === 'dash' ? idx.map((i) => set.rows.some((r) => typeof r[i] === 'number')) : null
        const cells = b.cells ? cellsOf(b.cells, set, idx, rows, head.zone) : null
        if (cells && 'gap' in cells) return { kind: 'table', columns: [], rows: [], total: set.total, gap: cells.gap, ...title, ...source }
        const sections = b.group ? sectionsOf(b.group, set, rows.length, head.zone) : null
        const sheet = kept.set !== read ? { rows: kept.order, ...(b.group ? { group: { title: set.columns[columnIndex(set, b.group.by)]!.title, names: set.rows.map((r) => groupTitle(b.group!, r[columnIndex(set, b.group!.by)], set.columns[columnIndex(set, b.group!.by)], head.zone)) } } : {}) } : null
        const wraps = b.wrap ? idx.map((i) => b.wrap!.some((c) => columnIndex(set, c) === i)) : null
        const unwrapped = b.wrap?.find((c) => !idx.includes(columnIndex(set, c)))
        if (unwrapped) return { kind: 'table', columns: [], rows: [], total: set.total, gap: `no column "${unwrapped}" shown to wrap`, ...title, ...source }
        const signs = signsOf(b.signed, set, idx)
        if ('gap' in signs) return { kind: 'table', columns: [], rows: [], total: set.total, gap: signs.gap, ...title, ...source }
        if (totals) totals.cells = totals.cells.map((c, k) => (signs.by[k] && totals.values[k] !== null && totals.values[k] !== undefined ? signedOf(totals.values[k]!, set.columns[idx[k]!]) : c))
        return { ...(cells ? { cells: cells.plan, drawn: cells.drawn, ...(cells.tints ? { tints: cells.tints } : {}), ...(cells.tags ? { tags: cells.tags } : {}), ...(cells.looks ? { looks: cells.looks } : {}), ...(cells.notes ? { notes: cells.notes } : {}), ...(cells.shifts ? { shifts: cells.shifts } : {}) } : {}), ...(wraps ? { wraps } : {}), ...(sections ? { sections } : {}), ...(sheet ? { sheet } : {}), kind: 'table', columns: idx.map((i) => set.columns[i]!.title), rows: rows.map((r, n) => idx.map((i, k) => { const shift = cells?.shifts?.[n]?.[k]; return shift ? shiftText(shift) : signs.by[k] ? signedCell(r[i], set.columns[i], head.zone) : cellOf(r[i], set.columns[i], head.zone) })), ...(b.health ? { tones: rows.map((r) => idx.map((i, k) => (marks.by[k] ? toneOf(numberOf(r[i]), marks.by[k]) : null))) } : {}), ...(linked ? { links: rows.map((r) => idx.map((i) => linksIn(r[i], set.columns[i]!))) } : {}), total: set.total, ...title, ...source, ...(groups ? { groups: groups.spans } : {}), ...(totals ? { totals } : {}), ...(dashes ? { dashes } : {}) }
      }
      case 'scorecard': {
        const read = data[b.data] ?? gap('not read')
        const title = b.title ? { title: b.title } : {}
        const empty = (why: string): EditionBlock => ({ kind: 'scorecard', label: '', columns: [], rows: [], total: read.error ? 0 : read.total, gap: why, ...title })
        if (read.error) return empty(read.error)
        const kept = keptRows(b, read)
        if ('gap' in kept) return empty(kept.gap)
        const set = kept.set
        if (kept.set !== read) shaped.set(index, set)
        if (!set.columns.length) return empty('no columns')
        const bars = b.trend?.columns ?? []
        const missing = [...(b.label ? [b.label] : []), ...(b.columns ?? []), ...bars].find((c) => columnIndex(set, c) < 0)
        if (missing) return empty(`no column "${missing}"`)
        const li = b.label ? columnIndex(set, b.label) : 0
        const ti = bars.map((c) => columnIndex(set, c))
        const idx = b.columns ? b.columns.map((c) => columnIndex(set, c)) : set.columns.map((_c, i) => i).filter((i) => i !== li && !ti.includes(i))
        // A scorecard judges a row by every column its health names, shown or not: one it does not show marks the row and colours no cell.
        const unknown = Object.keys(b.health ?? {}).find((c) => columnIndex(set, c) < 0)
        if (unknown) return empty(`no column "${unknown}"`)
        const shownHealth = Object.fromEntries(Object.entries(b.health ?? {}).filter(([c]) => idx.includes(columnIndex(set, c))))
        const unseen = Object.entries(b.health ?? {}).filter(([c]) => !idx.includes(columnIndex(set, c))).map(([c, marks]) => ({ at: columnIndex(set, c), marks }))
        const marks = marksOf(shownHealth, set, idx)
        if ('gap' in marks) return empty(marks.gap)
        const judged = b.trend && b.trend.good !== undefined && b.trend.bad !== undefined ? { good: b.trend.good, bad: b.trend.bad } : null
        const shown = set.rows.slice(0, b.limit)
        // The label's chip is its own: the label stands outside the columns that draw.
        const labelDef = b.label ? b.cells?.[b.label] : undefined
        const labelTag = labelDef && labelDef.as === undefined ? labelDef.tag : undefined
        if (labelTag && columnIndex(set, labelTag) < 0) return empty(`no column "${labelTag}"`)
        const labelNote = labelDef && labelDef.as === undefined ? labelDef.note : undefined
        if (labelNote && columnIndex(set, labelNote) < 0) return empty(`no column "${labelNote}"`)
        const cellDefs = b.cells && b.label && b.label in b.cells ? Object.fromEntries(Object.entries(b.cells).filter(([c]) => c !== b.label)) : b.cells
        const drawing = cellDefs && Object.keys(cellDefs).length ? cellsOf(cellDefs, set, idx, shown, head.zone) : null
        if (drawing && 'gap' in drawing) return empty(drawing.gap)
        const signs = signsOf(b.signed, set, idx)
        if ('gap' in signs) return empty(signs.gap)
        const rows = shown.map((r, n): ScoreRow => {
          const shift = (k: number) => drawing?.shifts?.[n]?.[k] ?? null
          const cells = idx.map((i, k): ScoreCell => ({ text: shift(k) ? shiftText(shift(k)!) : signs.by[k] ? signedCell(r[i], set.columns[i], head.zone) : cellOf(r[i], set.columns[i], head.zone), ...(shift(k) ? { shift: shift(k)! } : {}), ...(drawing?.notes?.[n]?.[k] ? { note: drawing.notes[n]![k]! } : {}), ...(drawing?.looks?.[n]?.[k] ? { look: drawing.looks[n]![k]! } : {}), ...toned(marks.by[k] ? toneOf(numberOf(r[i]), marks.by[k]) : null), ...(drawing?.drawn[n]?.[k] ? { values: drawing.drawn[n]![k]! } : {}), ...(drawing?.tints?.[n]?.[k] ? { tint: drawing.tints[n]![k]! } : {}), ...(drawing?.tags?.[n]?.[k] ? { tag: drawing.tags[n]![k]! } : {}) }))
          const trend = ti.map((i) => ({ label: set.columns[i]!.title, value: numberOf(r[i]), ...toned(judged ? toneOf(numberOf(r[i]), judged) : null) }))
          const tag = labelTag ? tagText(r[columnIndex(set, labelTag)]) : null
          const note = labelNote ? noteText(r[columnIndex(set, labelNote)], labelDef && labelDef.as === undefined ? labelDef.before : undefined) : null
          return { label: cellOf(r[li], set.columns[li], head.zone), ...(tag ? { tag } : {}), ...(note ? { note } : {}), tone: worstOf([...cells.map((c) => c.tone), ...unseen.map((u) => toneOf(numberOf(r[u.at]), u.marks))]), cells, ...(trend.length ? { trend } : {}) }
        })
        const unwrapped = b.wrap?.find((c) => !idx.includes(columnIndex(set, c)))
        if (unwrapped) return empty(`no column "${unwrapped}" shown to wrap`)
        const wraps = b.wrap ? idx.map((i) => b.wrap!.some((c) => columnIndex(set, c) === i)) : null
        const mark = b.mark ? { title: b.mark.title ?? 'Health', names: { ...(b.mark.names?.good ? { good: b.mark.names.good } : {}), ...(b.mark.names?.watch ? { warn: b.mark.names.watch } : {}), ...(b.mark.names?.bad ? { bad: b.mark.names.bad } : {}) } } : null
        const sections = b.group ? sectionsOf(b.group, set, rows.length, head.zone) : null
        return { ...(sections ? { sections } : {}), kind: 'scorecard', label: set.columns[li]!.title, columns: idx.map((i) => set.columns[i]!.title), ...(ti.length ? { trend: b.trend?.title ?? 'Trend' } : {}), ...(ti.length && b.trend?.as === 'line' ? { line: true as const } : {}), ...(mark ? { mark } : {}), ...(drawing ? { cells: drawing.plan } : {}), ...(wraps ? { wraps } : {}), rows, total: set.total, ...title }
      }
      case 'narrative': {
        const written = prose.get(index)
        const title = b.title ? { title: b.title } : {}
        if (!written || !('text' in written)) return { kind: 'narrative', text: null, gap: written?.gap ?? 'no prose was written', ...title }
        // A block that goes on from this one leaves it its first paragraph alone, as the lead.
        return goesOn(layout.blocks, index) ? { kind: 'narrative', text: leadOf(written.text).lead, lead: true, ...title } : { kind: 'narrative', text: written.text, ...title }
      }
      case 'rest': {
        const from = layout.blocks.slice(0, index).findLastIndex((x) => x.kind === 'narrative')
        const written = prose.get(from)
        // Where its narrative has no prose, that block says why: this one says nothing twice.
        return { kind: 'narrative', text: written && 'text' in written ? leadOf(written.text).rest : '', ...(b.title ? { title: b.title } : {}) }
      }
    }
  })
  return { ...head, ...(layout.covers ? { covers: layout.covers } : {}), ...(before?.number ? { before: { number: before.number, ...(before.period ? { period: before.period, ...(before.revision ? { revision: before.revision } : {}) } : {}) } } : {}), blocks: blocks.map((b, i) => { const def = layout.blocks[i]!; const own = shaped.get(i); return estimatedIn(b, def, own && 'data' in def && typeof def.data === 'string' ? { ...data, [def.data]: own } : data) }) }
}

/** A stat's number in the report's earlier editions, by its name, oldest first: one an edition, the last of each day. The edition being drawn is not among them. */
export type Past = Record<string, (number | null)[]>

/**
 * The numbers a stat's `spark: editions` draws before this edition's own, from
 * the report's earlier editions: by period, the newest revision of each; else
 * the last edition of each day on the report's clock. An edition of the day
 * this one falls on is left out, since this one is that day's last.
 */
export function pastOf(editions: readonly { publishedAt: string; period?: string | null; headline: Record<string, number | null> }[], now: { publishedAt: string; period?: string }, zone: string | undefined): Past {
  const day = (at: string) => new Date(at).toLocaleDateString('en-CA', { timeZone: zone ?? 'UTC' })
  const keyOf = (e: { publishedAt: string; period?: string | null }) => (e.period ? `p:${e.period}` : `d:${day(e.publishedAt)}`)
  const own = keyOf(now)
  const last = new Map<string, (typeof editions)[number]>()
  for (const e of [...editions].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt))) if (keyOf(e) !== own) last.set(keyOf(e), e)
  const kept = [...last.values()].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt)).slice(-(SPARK_MAX - 1))
  const names = new Set(kept.flatMap((e) => Object.keys(e.headline)))
  return Object.fromEntries([...names].map((n) => [n, kept.map((e) => e.headline[n] ?? null)]))
}

/** A stat's change read from its data set: the first row of its column. */
function statChangeOf(def: StatChange | undefined, set: DataSet | undefined): { change?: EditionStat['change']; gap?: string } {
  if (!def || !set || set.error) return {}
  const i = columnIndex(set, def.column)
  if (i < 0) return { gap: `no column "${def.column}"` }
  return { change: { by: set.rows.length ? numberOf(set.rows[0]![i]) : null, ...(def.words ? { words: def.words } : {}) } }
}

/** A value matched as a layout writes it: a word, a number, or true or false. */
const sameValue = (v: unknown, x: string | number | boolean): boolean => v !== null && v !== undefined && String(v) === String(x)

/**
 * The rows a table or a scorecard draws from its data set: those its `where`
 * keeps, under its `group`'s headings in their order. `order` is where each
 * kept row stands in the data set; estimates follow their rows. A block that
 * does neither draws the data set as it is.
 */
function keptRows(b: { where?: RowWhere; group?: RowGroupDef }, set: DataSet): { set: DataSet; order: number[] } | { gap: string } {
  if (!b.where && !b.group) return { set, order: set.rows.map((_r, i) => i) }
  let order = set.rows.map((_r, i) => i)
  if (b.where) {
    const w = b.where
    const at = columnIndex(set, w.column)
    if (at < 0) return { gap: `no column "${w.column}" to keep rows by` }
    order = order.filter((i) => {
      const v = set.rows[i]![at]
      return w.is ? w.is.some((x) => sameValue(v, x)) : !w.not!.some((x) => sameValue(v, x))
    })
  }
  if (b.group) {
    const g = b.group
    const at = columnIndex(set, g.by)
    if (at < 0) return { gap: `no column "${g.by}" to group rows by` }
    if (g.bar && columnIndex(set, g.bar.column) < 0) return { gap: `no column "${g.bar.column}" for a group's bar` }
    const keyOf = (i: number) => cellText(set.rows[i]![at])
    const seen = [...new Set(order.map(keyOf))]
    const keys = [...(g.order ?? []).filter((k) => seen.includes(k)), ...seen.filter((k) => !(g.order ?? []).includes(k))]
    order = keys.flatMap((k) => order.filter((i) => keyOf(i) === k))
  }
  const place = new Map(order.map((i, n) => [i, n]))
  const estimated = set.estimated ? { ...set.estimated, rows: set.estimated.rows.flatMap((i) => (place.has(i) ? [place.get(i)!] : [])) } : undefined
  return { set: { ...set, rows: order.map((i) => set.rows[i]!), total: set.total - (set.rows.length - order.length), ...(estimated ? { estimated } : {}) }, order }
}

/** The words a group's heading says: the layout's words for its value, else the value as its column says it. */
function groupTitle(g: RowGroupDef, v: unknown, column: DataColumn | undefined, zone: string | undefined): string {
  return g.names?.[cellText(v)] ?? (cellOf(v, column, zone) || 'None')
}

/** The heading rows a grouped block draws over its first `shown` rows, already in their groups' order: one before the first row of each group, with its bar. */
function sectionsOf(g: RowGroupDef, set: DataSet, shown: number, zone: string | undefined): RowSection[] {
  const at = columnIndex(set, g.by)
  const bi = g.bar ? columnIndex(set, g.bar.column) : -1
  const starts = set.rows.slice(0, shown).flatMap((r, n) => (n === 0 || cellText(r[at]) !== cellText(set.rows[n - 1]![at]) ? [n] : []))
  const values = starts.map((n) => (bi >= 0 ? numberOf(set.rows[n]![bi]) : null))
  const max = g.bar?.max ?? Math.max(1, ...values.map((v) => v ?? 0))
  return starts.map((n, k) => {
    const title = groupTitle(g, set.rows[n]![at], set.columns[at], zone)
    if (!g.bar) return { at: n, title }
    const v = values[k]!
    const said = v === null ? 'not read' : g.bar.unit !== undefined ? formatNumber(v, undefined, g.bar.unit) : cellOf(v, set.columns[bi], zone)
    return { at: n, title, bar: { value: v, max, text: said } }
  })
}

/** A note as a cell writes it: its words after the fixed ones before them, or null where the row holds none. */
function noteText(v: unknown, before: string | undefined): string | null {
  const t = tagText(v)
  return t ? `${before ?? ''}${t}` : null
}

/** A change cell as plain words, for every place that draws none: what it was, an arrow, and what it is. */
export function shiftText(s: CellShift): string {
  return `${s.was} → ${s.now}`
}

/**
 * A change cell's two numbers as words: each as its column says it, the unit
 * the two share said once, after the second. An empty one is "none". The
 * second takes a tone only where the layout says which way is better and the
 * two differ as they are written.
 */
function shiftOf(now: unknown, nowColumn: DataColumn | undefined, was: unknown, wasColumn: DataColumn | undefined, better: 'up' | 'down' | undefined, zone: string | undefined): CellShift | null {
  const [n, w] = [numberOf(now), numberOf(was)]
  if (n === null && w === null) return null
  const nowText = n === null ? 'none' : cellOf(now, nowColumn, zone)
  let wasText = w === null ? 'none' : cellOf(was, wasColumn, zone)
  // The unit the two share, such as " h" or "%", is said once, after the second.
  const tail = n !== null && w !== null ? (/[\d.](\D*)$/.exec(nowText)?.[1] ?? '') : ''
  if (tail.trim() && wasText.endsWith(tail) && /[\d.]$/.test(wasText.slice(0, -tail.length))) wasText = wasText.slice(0, -tail.length)
  const moved = n !== null && w !== null && wasText !== nowText.slice(0, nowText.length - tail.length)
  const tone: Tone | undefined = moved && better ? ((n > w) === (better === 'up') ? 'good' : 'bad') : undefined
  return { was: wasText, now: nowText, ...(tone ? { tone } : {}) }
}

/**
 * A trend's upright lines where a column changes: one at each point whose
 * value differs from the last one before it that held any, its label saying
 * the two (`{{ from }}`, `{{ to }}`), by default `from → to`.
 */
function changeLines(lines: readonly ChartLine[], set: DataSet, most: number, zone: string | undefined): { lines: EditionLine[] } | { gap: string } {
  const out: EditionLine[] = []
  for (const l of lines) {
    if (!('changes' in l)) continue
    const at = columnIndex(set, l.changes)
    if (at < 0) return { gap: `no column "${l.changes}" to mark changes of` }
    let last: string | null = null
    set.rows.slice(0, most).forEach((r, n) => {
      const said = cellOf(r[at], set.columns[at], zone)
      if (!said.trim()) return
      if (last !== null && said !== last) {
        const [from, to] = [last, said]
        out.push({ at: n, label: (l.label ?? '{{ from }} → {{ to }}').replace(/\{\{\s*(from|to)\s*\}\}/g, (_w, k: string) => (k === 'from' ? from : to)) })
      }
      last = said
    })
  }
  return { lines: out }
}

/** A stats item's small line: its `spark` column, row by row, the last `SPARK_MAX`. */
function sparkOf(column: string | undefined, set: DataSet | undefined): { values?: (number | null)[]; gap?: string } {
  if (!column || !set || set.error) return {}
  const i = columnIndex(set, column)
  if (i < 0) return { gap: `no column "${column}"` }
  return { values: set.rows.slice(-SPARK_MAX).map((r) => numberOf(r[i])) }
}

/** A stats item's second number: `of` over its `also` column, said by its own unit and places, else the first number's. */
function alsoOf(item: StatItem, format: FieldFormat | undefined, set: DataSet | undefined): { also?: EditionStat['also']; gap?: string } {
  if (!item.also || !set || set.error) return {}
  const i = columnIndex(set, item.also.column)
  if (i < 0) return { gap: `no column "${item.also.column}"` }
  const { value } = statOf({ ...item, column: item.also.column }, set)
  const unit = item.also.unit ?? item.unit
  const decimals = item.also.decimals ?? item.decimals
  return { also: { value, ...(unit !== undefined ? { unit } : shownAs(set.columns[i]!.format ?? format)), ...(decimals !== undefined ? { decimals } : {}) } }
}

/** A chart's lines with each value read from its data set worked out: `of` over the column it names. A value the data set does not hold leaves its line out. */
function valuedLines(lines: readonly ChartLine[], set: DataSet): ({ y: number; label?: string } | { x: string; label: string })[] {
  return lines.flatMap((l): ({ y: number; label?: string } | { x: string; label: string })[] => {
    if ('changes' in l) return []
    if (!('y' in l)) return [l]
    if (typeof l.y === 'number') return [{ y: l.y, ...(l.label ? { label: l.label } : {}) }]
    const { value } = statOf({ name: 'line', of: l.y.of, column: l.y.column }, set)
    return value === null ? [] : [{ y: value, ...(l.label ? { label: l.label } : {}) }]
  })
}

/**
 * A chart's dashed lines as an edition keeps them: a line across at its
 * value, and a line at a point where some point's x, as written or as shown,
 * is the one it names. A line at a point this edition has not is left out:
 * a weekly chart outgrows the week its note was written for.
 */
export function linesOf(lines: readonly ({ y: number; label?: string } | { x: string; label: string })[], xs: readonly (readonly string[])[]): EditionLine[] {
  return lines.flatMap((l): EditionLine[] => {
    if ('y' in l) return [{ y: l.y, ...(l.label ? { label: l.label } : {}) }]
    const at = xs.findIndex((said) => said.includes(l.x))
    return at < 0 ? [] : [{ at, label: l.label }]
  })
}

/** The words a chip holds: a value said as text, a list joined, or null where it says nothing. */
function tagText(v: unknown): string | null {
  const t = v === null || v === undefined ? '' : Array.isArray(v) ? v.map(String).join(', ') : String(v)
  return t.trim() || null
}

/** The numbers a cell's own value lists, in order, for a small line drawn from one cell. */
const numbersIn = (v: unknown): (number | null)[] => (Array.isArray(v) ? v.map(numberOf) : typeof v === 'string' && v.includes(',') ? v.split(',').map((x) => numberOf(x.trim())) : [numberOf(v)])

/**
 * How a table's or a scorecard's drawn columns draw, column by column of
 * those it shows (`idx`), and the numbers each shown row's drawn cell draws.
 * A bar's `max` is the largest it shows, or its target where that is larger.
 */
function cellsOf(defs: Record<string, CellDef>, set: DataSet, idx: readonly number[], rows: readonly unknown[][], zone?: string): { plan: (EditionCell | null)[]; drawn: ((number | null)[] | null)[][]; tints?: (PartColor | null)[][]; tags?: (string | null)[][]; looks?: (CellLook | null)[][]; notes?: (string | null)[][]; shifts?: (CellShift | null)[][] } | { gap: string } {
  const byIndex = new Map<number, CellDef>()
  for (const [name, def] of Object.entries(defs)) {
    const at = columnIndex(set, name)
    if (at < 0 || !idx.includes(at)) return { gap: `no column "${name}" shown to draw` }
    const from = def.as === 'split' ? def.from : def.as === 'spark' ? (def.from ?? []) : def.as === 'change' ? [def.was] : def.as === undefined ? [def.dot, def.tag, def.tone, def.strong, def.note].filter((c): c is string => !!c) : []
    const missing = from.find((c) => columnIndex(set, c) < 0)
    if (missing) return { gap: `no column "${missing}"` }
    byIndex.set(at, def)
  }
  const values = (def: CellDef, i: number, r: readonly unknown[]): (number | null)[] | null => {
    if (def.as === 'code' || def.as === 'change' || def.as === undefined) return null
    if (def.as === 'bar') return [numberOf(r[i])]
    if (def.as === 'split') return def.from.map((c) => numberOf(r[columnIndex(set, c)]))
    return def.from ? def.from.map((c) => numberOf(r[columnIndex(set, c)])) : numbersIn(r[i]).slice(-SPARK_MAX)
  }
  const drawn = rows.map((r) => idx.map((i) => (byIndex.has(i) ? values(byIndex.get(i)!, i, r) : null)))
  const dotted = [...byIndex.values()].some((d) => d.as === undefined && d.dot)
  const tints = dotted ? rows.map((r) => idx.map((i) => { const def = byIndex.get(i); return def && def.as === undefined && def.dot ? tintOf(r[columnIndex(set, def.dot)]) : null })) : undefined
  const tagged = [...byIndex.values()].some((d) => d.as === undefined && d.tag)
  const tags = tagged ? rows.map((r) => idx.map((i) => { const def = byIndex.get(i); return def && def.as === undefined && def.tag ? tagText(r[columnIndex(set, def.tag)]) : null })) : undefined
  const looked = [...byIndex.values()].some((d) => d.as === undefined && (d.tone || d.strong))
  const looks = looked ? rows.map((r) => idx.map((i): CellLook | null => {
    const def = byIndex.get(i)
    if (!def || def.as !== undefined) return null
    const ink = def.tone ? toneWordOf(r[columnIndex(set, def.tone)]) : null
    const strong = def.strong ? yesOf(r[columnIndex(set, def.strong)]) : false
    return ink || strong ? { ...(ink ? { ink } : {}), ...(strong ? { strong: true as const } : {}) } : null
  })) : undefined
  const noted = [...byIndex.values()].some((d) => d.as === undefined && d.note)
  const notes = noted ? rows.map((r) => idx.map((i) => { const def = byIndex.get(i); return def && def.as === undefined && def.note ? noteText(r[columnIndex(set, def.note)], def.before) : null })) : undefined
  const shifted = [...byIndex.values()].some((d) => d.as === 'change')
  const shifts = shifted ? rows.map((r) => idx.map((i) => { const def = byIndex.get(i); if (def?.as !== 'change') return null; const w = columnIndex(set, def.was); return shiftOf(r[i], set.columns[i], r[w], set.columns[w], def.better, zone) })) : undefined
  const plan = idx.map((i, k): EditionCell | null => {
    const def = byIndex.get(i)
    if (!def) return null
    if (def.as === 'bar') {
      const most = Math.max(0, ...drawn.map((row) => row[k]?.[0] ?? 0), def.target ?? 0)
      return { as: 'bar', max: def.max ?? (most || 1), ...(def.target !== undefined ? { target: def.target } : {}) }
    }
    if (def.as === 'split') return { as: 'split', parts: def.from.map((c) => set.columns[columnIndex(set, c)]!.title), ...(def.colors ? { colors: def.colors } : {}) }
    if (def.as === 'code') return { as: 'code', ...(def.split ? { split: def.split } : {}) }
    // A cell that only takes a tone or a weight from its row is still plain text, lined up as what it says.
    if (def.as === undefined) return def.tag ? { as: 'tag', ...(def.dot ? { dot: true as const } : {}) } : def.dot ? { as: 'dot' } : null
    if (def.as === 'change') return { as: 'change' }
    return { as: def.as }
  })
  return { plan, drawn, ...(tints ? { tints } : {}), ...(tags ? { tags } : {}), ...(looks ? { looks } : {}), ...(notes ? { notes } : {}), ...(shifts ? { shifts } : {}) }
}

/** Which of a table's or a scorecard's shown columns (`idx`) are written with a sign. */
function signsOf(signed: readonly string[] | undefined, set: DataSet, idx: readonly number[]): { by: boolean[] } | { gap: string } {
  const at = (signed ?? []).map((c) => ({ c, i: columnIndex(set, c) }))
  const missing = at.find(({ i }) => i < 0 || !idx.includes(i))
  if (missing) return { gap: `no column "${missing.c}" shown to sign` }
  return { by: idx.map((i) => at.some((a) => a.i === i)) }
}

/** The true minus a report writes before a fall. */
export const MINUS = '\u2212'

/** A number as a signed column writes it: its column's own format of its size, after `+` on a gain and a true minus on a fall, and no sign where it is said as zero. */
export function signedOf(value: number, column: Pick<DataColumn, 'unit' | 'decimals' | 'format'> | undefined): string {
  const size = amountOf(Math.abs(value), column)
  if (value === 0 || size === amountOf(0, column)) return size
  return `${value > 0 ? '+' : MINUS}${size}`
}

/** A signed column's cell: a number signed, anything else as its column says it. */
function signedCell(v: unknown, column: DataColumn | undefined, zone?: string): string {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? numberOf(v) : null
  return n === null ? cellOf(v, column, zone) : signedOf(n, column)
}

/**
 * What a table shows of its data set: the set's name, and the ids of the
 * columns it shows there, in its order, where every one is in the set. Its
 * download reads the kept rows through it, so the sheet holds the table's
 * columns and every row the edition kept of them.
 */
export function tableSource(b: Pick<Extract<LayoutBlock, { kind: 'table' }>, 'data' | 'columns'>, set: DataSet | undefined): { data: string; ids?: string[] } {
  if (!set || set.error) return { data: b.data }
  const idx = (b.columns ?? set.columns.map((c) => c.id)).map((c) => columnIndex(set, c))
  return idx.some((i) => i < 0) ? { data: b.data } : { data: b.data, ids: idx.map((i) => set.columns[i]!.id) }
}

/**
 * An edition with what each table shows of its data set (`tableSource`),
 * worked out from the layout it was drawn from where it was kept before
 * tables said so: an edition's blocks are its layout's, one for one.
 */
export function withTableSources(content: EditionContent, layout: ReportLayout, data: Record<string, DataSet>): EditionContent {
  // A layout that is not the one it was drawn from names nothing: its blocks would not line up.
  if (!content.blocks.some((b) => b.kind === 'table' && !b.data) || layout.blocks.length !== content.blocks.length) return content
  return {
    ...content,
    blocks: content.blocks.map((b, i) => {
      const def = layout.blocks[i]
      return b.kind === 'table' && !b.data && def?.kind === 'table' && def.title === b.title ? { ...b, ...tableSource(def, data[def.data]) } : b
    }),
  }
}

/** What an estimate in a data set says on the block that shows it: a block never passes off an estimate as a measure. */
export function estimateNote(set: DataSet): string | null {
  return set.estimated ? `Estimated: ${set.estimated.why}` : null
}

/** A block with the estimate its data set holds said on it, and, for a table, the rows it shows that hold one. */
function estimatedIn(b: EditionBlock, def: LayoutBlock, data: Record<string, DataSet>): EditionBlock {
  if (b.kind === 'heading' || b.kind === 'text' || b.kind === 'narrative') return b
  const names = def.kind === 'flow' ? def.links.map((l) => l.data) : def.kind === 'stats' ? statsReads(def) : 'data' in def && typeof def.data === 'string' ? [def.data] : []
  const sets = names.map((n) => data[n]).filter((s): s is DataSet => !!s?.estimated)
  if (!sets.length) return b
  const note = sets.map((s) => estimateNote(s)!).join(' ')
  if (b.kind === 'table') {
    const rows = new Set(sets[0]!.estimated!.rows)
    const marked = b.rows.map((_r, i) => i).filter((i) => rows.has(i))
    return { ...b, estimated: note, ...(marked.length ? { marked } : {}) }
  }
  return { ...b, estimated: note }
}

/**
 * A flow's nodes and links from the rows its lists of links read. Each row is
 * one link; a row whose ends or value are empty, or whose value is zero, is
 * no link, and one below zero is left out and counted. Links between the same
 * two nodes add up. A loop the rows make, or more nodes than a flow draws, is
 * a gap: the flow draws nothing rather than draw it wrong.
 */
export function flowOf(b: Extract<LayoutBlock, { kind: 'flow' }>, data: Record<string, DataSet>): Omit<Extract<EditionBlock, { kind: 'flow' }>, 'kind' | 'title'> {
  const none = (why: string) => ({ nodes: [], links: [], gap: why })
  const names: string[] = []
  const place = new Map<string, number>()
  const nodeOf = (name: string) => {
    if (!place.has(name)) {
      place.set(name, names.length)
      names.push(name)
    }
    return place.get(name)!
  }
  const added = new Map<string, FlowEdge>()
  const formats: (FieldFormat | undefined)[] = []
  let below = 0
  for (const l of b.links) {
    const set = data[l.data] ?? gap('not read')
    if (set.error) return none(`data set "${l.data}": ${set.error}`)
    const at = (end: FlowEnd) => ('column' in end ? columnIndex(set, end.column) : -1)
    for (const c of [...('column' in l.from ? [l.from.column] : []), ...('column' in l.to ? [l.to.column] : []), l.value]) {
      if (columnIndex(set, c) < 0) return none(`no column "${c}" in data set "${l.data}"${c === l.value ? '' : `; a node's own name is quoted, as "${c}"`}`)
    }
    const fi = at(l.from)
    const ti = at(l.to)
    const vi = columnIndex(set, l.value)
    formats.push(set.columns[vi]!.format)
    for (const r of set.rows) {
      const from = 'node' in l.from ? l.from.node : cellText(r[fi]).trim()
      const to = 'node' in l.to ? l.to.node : cellText(r[ti]).trim()
      const value = numberOf(r[vi])
      if (!from || !to || value === null || value === 0) continue
      if (value < 0) {
        below++
        continue
      }
      if (from === to) return none(`the links make a loop: ${from} flows into itself`)
      const key = JSON.stringify([from, to])
      const edge = added.get(key) ?? { from: nodeOf(from), to: nodeOf(to), value: 0 }
      edge.value += value
      added.set(key, edge)
    }
  }
  const links = [...added.values()]
  const said = below ? { below } : {}
  if (!links.length) return { ...none('nothing flows'), ...said }
  if (names.length > FLOW_NODES_MAX) return { ...none(`${names.length} nodes, more than the ${FLOW_NODES_MAX} a flow draws; group the query further`), ...said }
  // Each node's column is the longest way to it from a node nothing flows into, found in the order the links allow.
  const into = names.map(() => 0)
  for (const e of links) into[e.to]!++
  const depth = names.map(() => 0)
  const ready = names.flatMap((_n, i) => (into[i] ? [] : [i]))
  let seen = 0
  while (ready.length) {
    const at = ready.shift()!
    seen++
    for (const e of links) if (e.from === at) {
      depth[e.to] = Math.max(depth[e.to]!, depth[at]! + 1)
      if (!--into[e.to]!) ready.push(e.to)
    }
  }
  if (seen < names.length) {
    // Every node left waits on another left, so walking back from any of them comes round to a node it passed: that is the loop.
    const walked: number[] = []
    let at = names.findIndex((_n, i) => into[i]! > 0)
    while (!walked.includes(at)) {
      walked.push(at)
      at = links.find((e) => e.to === at && into[e.from]! > 0)!.from
    }
    const loop = walked.slice(walked.indexOf(at)).reverse()
    return { ...none(`the links make a loop: ${[...loop, loop[0]!].map((i) => names[i]).join(' → ')}`), ...said }
  }
  const inflow = names.map(() => 0)
  const outflow = names.map(() => 0)
  for (const e of links) {
    outflow[e.from]! += e.value
    inflow[e.to]! += e.value
  }
  const nodes = names.map((name, i) => ({ name, depth: depth[i]!, value: Math.max(inflow[i]!, outflow[i]!), ...(b.colors?.[name] ? { color: b.colors[name] } : {}) }))
  return { nodes, links, ...shownAs(sharedFormat(formats)), ...said }
}

/** Whether a `rest` block goes on from the narrative at `index`: the next narrative or rest after it is a rest. */
function goesOn(blocks: readonly LayoutBlock[], index: number): boolean {
  return blocks.slice(index + 1).find((x) => x.kind === 'narrative' || x.kind === 'rest')?.kind === 'rest'
}

/** Written prose as its lead, the first paragraph, and the rest. */
export function leadOf(text: string): { lead: string; rest: string } {
  const trimmed = text.replace(/\r\n?/g, '\n').trim()
  const cut = /\n\s*\n/.exec(trimmed)
  return cut ? { lead: trimmed.slice(0, cut.index).trim(), rest: trimmed.slice(cut.index + cut[0].length).trim() } : { lead: trimmed, rest: '' }
}

const toned = (tone: Tone | null): { tone?: Tone } => (tone ? { tone } : {})

/** The marks of each shown column, by its place, or why a `health` names a column that is not shown. */
function marksOf(health: Record<string, Health> | undefined, set: DataSet, shown: readonly number[]): { by: (Health | undefined)[] } | { gap: string } {
  const by: (Health | undefined)[] = shown.map(() => undefined)
  for (const [column, marks] of Object.entries(health ?? {})) {
    const at = shown.indexOf(columnIndex(set, column))
    if (at < 0) return { gap: `health names "${column}", a column it does not show` }
    by[at] = marks
  }
  return { by }
}

/** A stat's note: the words its column holds in the first row of its data set, or why it has none. */
function noteOf(column: string | undefined, set: DataSet | undefined, zone: string | undefined): { text?: string; gap?: string } {
  if (!column || !set || set.error) return {}
  const i = columnIndex(set, column)
  if (i < 0) return { gap: `no column "${column}"` }
  const said = set.rows.length ? cellOf(set.rows[0]![i], set.columns[i], zone).trim() : ''
  return said ? { text: said } : {}
}

/** The headers over a table's shown columns, each over the columns it spans, or why its groups do not fit what it shows. */
function groupsOf(groups: readonly TableGroup[], set: DataSet, shown: readonly number[]): { spans: { title: string | null; span: number }[] } | { gap: string } {
  const owner = shown.map((): number | null => null)
  for (const [g, group] of groups.entries()) {
    const at = group.columns.map((c) => shown.indexOf(columnIndex(set, c)))
    const missing = group.columns.find((_c, k) => at[k]! < 0)
    if (missing) return { gap: `groups names "${missing}", a column it does not show` }
    if (at.some((p, k) => k > 0 && p !== at[k - 1]! + 1)) return { gap: `the columns under "${group.title}" do not stand side by side` }
    for (const p of at) owner[p] = g
  }
  const spans: { title: string | null; span: number }[] = []
  owner.forEach((g, k) => {
    const last = spans[spans.length - 1]
    if (last && k > 0 && owner[k - 1] === g) last.span++
    else spans.push({ title: g === null ? null : groups[g]!.title, span: 1 })
  })
  return { spans }
}

/** A table's totals row over every row its data set kept: its title in the first cell, each named column's total said as the column says its numbers, a ratio as a percentage. */
function totalsOf(def: TotalsDef, set: DataSet, shown: readonly number[], zone: string | undefined): { cells: string[]; values: (number | null)[] } | { gap: string } {
  const at = (c: string) => columnIndex(set, c)
  const column = (i: number) => set.rows.map((r) => numberOf(r[i])).filter((v): v is number => v !== null)
  const sum = (vs: readonly number[]) => vs.reduce((a, b) => a + b, 0)
  const values: (number | null)[] = shown.map(() => null)
  const cells: string[] = shown.map(() => '')
  for (const [name, how] of Object.entries(def.columns)) {
    const k = shown.indexOf(at(name))
    if (k < 0) return { gap: `totals names "${name}", a column it does not show` }
    if (k === 0) return { gap: `totals names "${name}", the first column, which holds the title of the totals row` }
    if (typeof how === 'object') {
      const missing = [how.ratio.of, how.ratio.over].find((c) => at(c) < 0)
      if (missing) return { gap: `no column "${missing}"` }
      const over = sum(column(at(how.ratio.over)))
      const value = over ? (sum(column(at(how.ratio.of))) / over) * 100 : null
      values[k] = value
      // Said as the cells above it where its column names a unit or places, else to one place as a percentage.
      const col = set.columns[shown[k]!]
      cells[k] = value === null ? '' : formatNumber(col?.decimals !== undefined ? value : Math.round(value * 10) / 10, col?.decimals, col?.unit ?? '%')
      continue
    }
    const vs = column(shown[k]!)
    const value = !vs.length ? null : how === 'sum' ? sum(vs) : how === 'avg' ? sum(vs) / vs.length : how === 'min' ? Math.min(...vs) : Math.max(...vs)
    values[k] = value
    cells[k] = value === null ? '' : cellOf(value, set.columns[shown[k]!], zone)
  }
  cells[0] = def.title ?? 'Total'
  return { cells, values }
}

/** The most characters of data a narrative's writer is given. */
export const WRITER_DATA_MAX = 60_000
/** The most rows of each data set a narrative's writer is given. */
const WRITER_ROWS = 200

/**
 * What a narrative's writer is given as its data: each data set it names, as
 * its columns (each id with its title, the label a chart or a table shows)
 * and a list of rows keyed by column id, the first rows of each while the
 * whole stays within `WRITER_DATA_MAX`. A row is keyed by id, never by title:
 * several columns may share a title, and each must reach the writer with its
 * own value. The headline numbers ride along, so the prose can say them
 * without working them out again. So does the period the edition covers, and
 * each moment is given as a reader says it on the report's clock, its weekday
 * first: a writer never works out a day or a clock itself.
 */
export function writerData(sets: readonly string[], data: Record<string, DataSet>, headline: Record<string, number | null>, clock: { zone?: string; period?: Period } = {}): string {
  const said = (v: unknown) => (Array.isArray(v) ? v.map((x) => writerTime(x, clock.zone)).join(', ') : writerTime(v, clock.zone))
  const period = clock.period ? { period: { name: periodWords(clock.period.key), from: writerTime(clock.period.start.toISOString(), clock.zone), until: writerTime(clock.period.end.toISOString(), clock.zone) } } : {}
  let rows = WRITER_ROWS
  for (;;) {
    const out = {
      ...period,
      headline,
      data: Object.fromEntries(sets.map((name) => {
        const set = data[name]
        if (!set || set.error) return [name, { error: set?.error ?? 'not read' }]
        return [name, { total: set.total, columns: set.columns.map((c) => ({ id: c.id, title: c.title })), rows: set.rows.slice(0, rows).map((r) => Object.fromEntries(set.columns.map((c, i) => [c.id, c.time && r[i] != null ? said(r[i]) : (r[i] ?? null)]))) }]
      })),
    }
    const text = JSON.stringify(out)
    if (text.length <= WRITER_DATA_MAX || rows <= 1) return text.slice(0, WRITER_DATA_MAX)
    rows = Math.floor(rows / 2)
  }
}

/** A number as a person reads it in a report: grouped, with the places its stat asks for, or up to two. */
export function formatNumber(value: number | null, decimals?: number, unit?: string): string {
  if (value === null) return '–'
  const places = decimals ?? (Number.isInteger(value) ? 0 : 2)
  return withUnit(value.toLocaleString('en-US', { minimumFractionDigits: decimals ?? 0, maximumFractionDigits: places }), unit)
}

/** A number whose unit is a percent: the difference of two of them is percentage points, never a percent. */
const PERCENT = new Set(['%', 'percent'])

/**
 * How far a number moved since the edition before, worked out from the two
 * values as they are shown, and the amount it moved said without its sign.
 * The one reading of a change's size: every surface that says one (a tile, the
 * line over the tiles, a comparison of two editions, the mail) says it from
 * here. A number in percent moves in points (`pt`), since the difference of two
 * shares is no share of either; any other keeps its own unit.
 */
export function movedOf(stat: Pick<EditionStat, 'value' | 'was' | 'decimals' | 'unit' | 'format' | 'change'>): { by: number; amount: string; words?: string } | null {
  const f = 10 ** (stat.decimals ?? 2)
  // A change its data set says stands in for the one since the edition before, rounded as the number is shown.
  if (stat.change) {
    if (stat.change.by === null) return null
    const by = Math.round(stat.change.by * f) / f
    const amount = stat.unit !== undefined && PERCENT.has(stat.unit.trim()) && !stat.format ? formatNumber(Math.abs(by), stat.decimals, 'pt') : amountOf(Math.abs(by), stat)
    return { by, amount, ...(stat.change.words ? { words: stat.change.words } : {}) }
  }
  if (stat.value === null || stat.was === null) return null
  const by = Math.round(stat.value * f) / f - Math.round(stat.was * f) / f
  const amount = stat.unit !== undefined && PERCENT.has(stat.unit.trim()) && !stat.format ? formatNumber(Math.abs(by), stat.decimals, 'pt') : amountOf(Math.abs(by), stat)
  return { by, amount }
}

/** A change since the edition before, said with its sign, and whether it is good, bad, or neither; worked out from the two values as they are shown, so it never disagrees with them. */
export function changeOf(stat: Pick<EditionStat, 'value' | 'was' | 'better' | 'decimals' | 'unit' | 'format' | 'change'>): { text: string; tone: 'good' | 'bad' | 'flat' } | null {
  const moved = movedOf(stat)
  if (!moved) return null
  const d = moved.by
  const words = moved.words ? ` ${moved.words}` : ''
  if (d === 0) return { text: `no change${words}`, tone: 'flat' }
  const tone = !stat.better ? 'flat' : (d > 0) === (stat.better === 'up') ? 'good' : 'bad'
  // A change judged better or worse says so in words, so its colour never stands alone.
  return { text: `${d > 0 ? '▲' : '▼'} ${moved.amount}${words}${tone === 'flat' ? '' : ` · ${tone === 'good' ? 'better' : 'worse'}`}`, tone }
}
