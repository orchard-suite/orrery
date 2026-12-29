// What the report pages work out: each headline number's trend across a
// report's editions, two editions side by side, when a report publishes next,
// a layout's blocks said in a line each, and what the form does to a draft.
// Pure, so it is tested alone; the components draw it.

import type { ReportEditionLine, ReportEditionRead, ReportLine, ReportStat } from '../shared/api.ts'
import { STATUS_LEVELS, type StatusLevel, type TrendValue } from '../shared/model.ts'
import { parsePeriod, periodWords, previousPeriod } from '../shared/period.ts'
import { inOrder, placeOf, standingOfPeriods } from '../shared/editions.ts'
import { amountOf, cellOf, cellText, changeOf, headlineOf, movedOf, nameOf, type DraftBlock, type EditionContent, type EditionStat, type LayoutBlock, type LayoutDraft, type ReportLayout } from '../shared/report.ts'

/** An edition's name: the period it covers, with its revision past the first, or its number where it covers none. */
export function editionName(e: { number: number; period?: string; revision?: number }): string {
  if (!e.period) return `Edition ${e.number}`
  return `${periodWords(e.period)}${(e.revision ?? 1) > 1 ? `, revision ${e.revision}` : ''}`
}

/** The edition a period stands for: the newest revision of it; null where no edition covers it. */
export function editionOfPeriod(editions: readonly ReportEditionLine[], period: string | null): number | null {
  if (!period) return null
  return standingOfPeriods(editions).get(period)?.number ?? null
}

/**
 * The edition before one, that its numbers' changes are against (ORY-5012):
 * the one it names it was compared with as it was published; for one kept
 * before editions said so, the edition that stands for the period before
 * where it covers a period, else the next older in order. Null where there
 * is none.
 */
export function editionBefore(editions: readonly ReportEditionLine[], e: Pick<EditionContent, 'number' | 'period' | 'before'>): ReportEditionLine | null {
  if (e.before) return editions.find((x) => x.number === e.before!.number) ?? null
  if (e.period) {
    const p = parsePeriod(e.period, 'UTC')
    return p ? (standingOfPeriods(editions).get(previousPeriod(p, 'UTC').key) ?? null) : null
  }
  const line = inOrder(editions.filter((x) => !x.replaced || x.number === e.number))
  const at = line.findIndex((x) => x.number === e.number)
  return at >= 0 ? (line[at + 1] ?? null) : null
}

/**
 * The stats blocks that are an edition's headline numbers, by index: those
 * before its first heading, past the headings that open it (its title). A
 * stats block under a later heading stays in its section. A block that drew
 * nothing (a gap, or no items) is no headline.
 */
export function headlineBlocks(blocks: readonly EditionContent['blocks'][number][]): Set<number> {
  const out = new Set<number>()
  let begun = false
  for (const [i, b] of blocks.entries()) {
    if (b.kind === 'heading') {
      if (begun) break
      continue
    }
    begun = true
    if (b.kind === 'stats' && !b.gap && b.items.length > 0) out.add(i)
  }
  return out
}


/**
 * Each headline number across the editions, oldest first: one point an
 * edition that holds it, a period's at its start and by its newest revision
 * alone, so a period published again late lands in its place. A number no
 * edition holds has no trend.
 */
export function trendsOf(stats: readonly ReportStat[], editions: readonly ReportEditionLine[]): { stat: ReportStat; trend: TrendValue }[] {
  const oldest = editions.filter((e) => !e.replaced).map((e) => ({ ...e, at: placeOf(e) })).sort((a, b) => a.at.localeCompare(b.at) || a.number - b.number)
  return stats.flatMap((stat) => {
    const points = oldest.flatMap((e) => (typeof e.headline[stat.name] === 'number' ? [{ at: e.at, value: e.headline[stat.name] as number }] : []))
    // A number shown as money reads as money at each point.
    const labels = stat.format ? { labels: Object.fromEntries(points.map((p) => [String(p.value), amountOf(p.value, stat)])) } : {}
    return points.length ? [{ stat, trend: { points, ...(stat.unit ? { unit: stat.unit } : {}), ...labels } }] : []
  })
}

/** One headline number in two editions, with how it moved from the older to the newer. */
export interface ComparedStat {
  name: string
  title: string
  older: number | null
  newer: number | null
  change: ReturnType<typeof changeOf>
  stat: Pick<EditionStat, 'unit' | 'decimals' | 'format'>
}

/** One data set in two editions: the columns either holds, and each one's rows under them. */
export interface ComparedData {
  name: string
  columns: string[]
  older: { rows: string[][]; total: number; error?: string } | null
  newer: { rows: string[][]; total: number; error?: string } | null
}

/** The most rows of each data set a comparison shows. */
export const COMPARED_ROWS = 50

/** Two editions side by side, the earlier first whichever was named first: by the periods they cover where both cover one, else by number. */
export function compareEditions(a: ReportEditionRead, b: ReportEditionRead): { older: string; newer: string; stats: ComparedStat[]; data: ComparedData[] } {
  const earlier = a.content.period && b.content.period && a.content.period !== b.content.period ? placeOf({ publishedAt: '', period: a.content.period }) < placeOf({ publishedAt: '', period: b.content.period }) : a.content.number <= b.content.number
  const [older, newer] = earlier ? [a, b] : [b, a]
  const titled = new Map<string, EditionStat>()
  for (const e of [older, newer]) for (const block of e.content.blocks) if (block.kind === 'stats') for (const i of block.items) titled.set(i.name, i)
  const ho = headlineOf(older.content.blocks)
  const hn = headlineOf(newer.content.blocks)
  const stats = [...titled.values()].map((i): ComparedStat => {
    const o = ho[i.name] ?? null
    const n = hn[i.name] ?? null
    const stat = { ...(i.unit !== undefined ? { unit: i.unit } : {}), ...(i.decimals !== undefined ? { decimals: i.decimals } : {}), ...(i.format ? { format: i.format } : {}) }
    return { name: i.name, title: i.title, older: o, newer: n, change: changeOf({ value: n, was: o, ...(i.better ? { better: i.better } : {}), ...stat }), stat }
  })
  const names = [...new Set([...Object.keys(older.data), ...Object.keys(newer.data)])]
  const data = names.map((name): ComparedData => {
    const o = older.data[name]
    const n = newer.data[name]
    const columns = [...new Set([...(o?.columns ?? []), ...(n?.columns ?? [])].map((c) => c.title))]
    const side = (set: typeof o, zone: string | undefined) => {
      if (!set) return null
      const at = columns.map((title) => set.columns.findIndex((c) => c.title === title))
      return { rows: set.rows.slice(0, COMPARED_ROWS).map((r) => at.map((i) => (i < 0 ? '' : cellOf(r[i], set.columns[i], zone)))), total: set.total, ...(set.error ? { error: set.error } : {}) }
    }
    return { name, columns, older: side(o, older.content.zone), newer: side(n, newer.content.zone) }
  })
  return { older: editionName(older.content), newer: editionName(newer.content), stats, data }
}

/** A report's status as the lamp draws it: grey for anything the lamp has no level for. */
const LEVELS: readonly string[] = STATUS_LEVELS
export const levelOf = (status: string): StatusLevel => (LEVELS.includes(status) ? (status as StatusLevel) : 'grey')

/** When a report publishes next, in words: its first schedule that fires, or what it waits for. */
export function nextOf(report: Pick<ReportLine, 'schedules'>): string {
  const live = report.schedules.find((s) => s.state === 'active')
  if (live) return live.when
  const waiting = report.schedules.find((s) => s.state === 'awaiting')
  if (waiting) return `${waiting.when}, waiting for approval`
  return report.schedules.length ? `${report.schedules[0]!.when}, paused` : 'No schedule'
}

/** One block, said in a line. */
export function blockLine(b: LayoutBlock, /** How a data set is named to a person: its query's title, where it is known. */ named: (data: string) => string = (d) => d): { kind: string; says: string } {
  const titled = (rest: string) => ('title' in b && b.title ? `${b.title}: ${rest}` : rest)
  switch (b.kind) {
    case 'heading':
      return { kind: 'Heading', says: b.text }
    case 'text':
      return { kind: 'Text', says: b.text.replace(/\s+/g, ' ') }
    case 'stats':
      return { kind: 'Numbers', says: titled(b.items.length ? b.items.map((i) => i.title ?? i.name).join(', ') : `what ${b.data ? named(b.data) : "its data"} adds up`) }
    case 'chart':
      return { kind: 'Chart', says: titled(b.x || b.y.length ? `${b.y.join(', ') || 'first number'} by ${b.x ?? 'first column'}, from ${named(b.data)}` : `as ${named(b.data)} shows it`) }
    case 'flow':
      return { kind: 'Flow', says: titled(`${b.links.length === 1 ? 'one list of links' : `${b.links.length} lists of links`}, from ${[...new Set(b.links.map((l) => named(l.data)))].join(', ')}`) }
    case 'table':
      return { kind: 'Table', says: titled(`${named(b.data)}, ${b.limit} rows`) }
    case 'scorecard':
      return { kind: 'Scorecard', says: titled(`${named(b.data)}, by ${b.label ?? 'first column'}${b.health ? `, marking ${Object.keys(b.health).join(', ')}` : ''}${b.trend ? `, ${b.trend.columns.length} trend bars` : ''}`) }
    case 'narrative':
      return { kind: 'Written', says: titled(b.instruction.replace(/\s+/g, ' ')) }
    case 'rest':
      return { kind: 'Written', says: titled('the rest of the summary above') }
  }
}

/** A name for a new data set, from a query's title, that the draft does not hold yet. */
export function freeName(title: string, taken: readonly string[]): string {
  const base = nameOf(title).slice(0, 40) || 'data'
  if (!taken.includes(base)) return base
  for (let n = 2; ; n++) if (!taken.includes(`${base}_${n}`)) return `${base}_${n}`
}

/** A draft with one data set gone, and every block that read only it: a block that reads several keeps the rest. */
export function withoutData(draft: LayoutDraft, name: string): LayoutDraft {
  const { [name]: _gone, ...data } = draft.data
  const blocks = draft.blocks.flatMap((b): DraftBlock[] => {
    if (b.kind === 'flow') {
      const links = b.links.filter((l) => l.data !== name)
      return links.length === b.links.length ? [b] : links.length ? [{ ...b, links }] : []
    }
    if (b.kind === 'narrative') return b.data.includes(name) ? (b.data.length > 1 ? [{ ...b, data: b.data.filter((d) => d !== name) }] : []) : [b]
    if (b.kind === 'stats') {
      // An item goes with the data set it counts; the block stays while an item counts another.
      if (!b.items.length) return b.data === name ? [] : [b]
      const items = b.items.filter((i) => (i.data ?? b.data) !== name)
      if (!items.length) return []
      const { data: own, ...rest } = b
      return [own === name ? { ...rest, items } : { ...b, items }]
    }
    return 'data' in b && b.data === name ? [] : [b]
  })
  return { ...draft, data, blocks }
}

/** A period's key in a word or two, for a chip on a timeline: `W50`, `Dec`, `Dec 7`, `Q4`. */
export function periodShort(key: string | undefined): string {
  if (!key) return ''
  const p = parsePeriod(key, 'UTC')
  if (!p) return key
  if (p.kind === 'week') return `W${Number(key.slice(6))}`
  if (p.kind === 'quarter') return key.slice(5)
  const month = p.start.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })
  return p.kind === 'month' ? month : `${month} ${p.start.getUTCDate()}`
}

/** A period named in a word or two where a line has little room: `Week 50`, `December`, `Dec 17`, `Q4`. */
export function periodName(key: string | undefined): string {
  if (!key) return ''
  const p = parsePeriod(key, 'UTC')
  if (!p) return key
  if (p.kind === 'week') return `Week ${Number(key.slice(6))}`
  if (p.kind === 'month') return p.start.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })
  return periodShort(key)
}

/** Round marks for a value axis from `lo` to at least `hi`: a step of 1, 2, or 5 times a power of ten, so every mark says exactly where it stands. */
export function niceTicks(lo: number, hi: number, count = 3): number[] {
  const raw = (hi - lo) / count || 1
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((m) => m * power).find((x) => x >= raw)!
  const first = Math.floor(lo / step) * step
  const out: number[] = []
  for (let v = first; v < hi + step; v += step) out.push(Number((Math.round(v / power) * power).toPrecision(12)))
  return out.filter((v, i) => i === 0 || out[i - 1]! < hi)
}

/** The days a period covers, in words, where it is longer than a day: `Dec 7 to 13`, `Nov 30 to Dec 6`, `Oct 1 to Dec 31`. */
export function periodSpan(key: string | undefined): string {
  const p = key ? parsePeriod(key, 'UTC') : null
  if (!p || p.kind === 'day') return ''
  const last = new Date(p.end.getTime() - 86_400_000)
  const month = (d: Date) => d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })
  return `${month(p.start)} ${p.start.getUTCDate()} to ${month(last) === month(p.start) ? '' : `${month(last)} `}${last.getUTCDate()}`
}

/** The shelves a report sits on by how often it publishes: its live schedules' rhythms, or on demand with none. */
export const RHYTHMS = [
  { id: 'daily', name: 'Daily' },
  { id: 'weekly', name: 'Weekly' },
  { id: 'monthly', name: 'Monthly' },
  { id: 'demand', name: 'On demand' },
] as const
export type Rhythm = (typeof RHYTHMS)[number]['id']

/** How often a report publishes, as its shelf: the most often any schedule of it fires, else on demand. */
export function rhythmOf(r: Pick<ReportLine, 'schedules'>): Rhythm {
  const live = r.schedules.filter((s) => s.state !== 'paused' && s.rhythm !== 'once').map((s) => s.rhythm)
  return live.includes('daily') ? 'daily' : live.includes('weekly') ? 'weekly' : live.includes('monthly') ? 'monthly' : 'demand'
}

/** One headline number of a report's newest edition that moved since the edition before, with how far it moved. */
export interface Moved {
  report: ReportLine
  stat: EditionStat
  change: NonNullable<ReturnType<typeof changeOf>>
  /** How far it moved, as a share of where it was. */
  size: number
}

/**
 * Every headline number that moved since its report's edition before, and
 * says which way is better: the wrong way first, each side from editions
 * published `since` first, then by how far it moved as a share of where it
 * was, the furthest first.
 */
export function movedMost(reports: readonly ReportLine[], since?: Date): Moved[] {
  const fresh = (m: Moved) => (since && m.report.latest && new Date(m.report.latest.publishedAt) >= since ? 1 : 0)
  return reports
    .flatMap((report) =>
      (report.latest?.stats ?? []).flatMap((stat): Moved[] => {
        const change = changeOf(stat)
        if (!change || change.tone === 'flat' || stat.value === null || stat.was === null) return []
        return [{ report, stat, change, size: Math.abs((stat.value - stat.was) / (stat.was || 1)) }]
      }),
    )
    .sort((a, b) => (a.change.tone === b.change.tone ? fresh(b) - fresh(a) || b.size - a.size : a.change.tone === 'bad' ? -1 : 1))
}

/** The moved numbers under the report each came from, the reports in the order of their furthest number, each report's numbers in the order they came. */
export function movedByReport(moved: readonly Moved[]): { report: ReportLine; moved: Moved[] }[] {
  const out = new Map<string, { report: ReportLine; moved: Moved[] }>()
  for (const m of moved) {
    const group = out.get(m.report.key) ?? { report: m.report, moved: [] }
    group.moved.push(m)
    out.set(m.report.key, group)
  }
  return [...out.values()]
}

/** The headline numbers a report's row shows, at most `most`: those that moved the wrong way first, the furthest first, then the rest in the order the edition gives them. */
export function rowNumbers(stats: readonly EditionStat[], most: number): EditionStat[] {
  const far = (s: EditionStat) => (s.value === null || s.was === null ? 0 : Math.abs((s.value - s.was) / (s.was || 1)))
  const worse = stats.filter((s) => changeOf(s)?.tone === 'bad').sort((a, b) => far(b) - far(a))
  return [...worse, ...stats.filter((s) => !worse.includes(s))].slice(0, most)
}

/** The reports with an edition, newest first, under the day they were published on the reader's clock: today, this week from Monday, and earlier. */
export function byWhen(reports: readonly ReportLine[], now: Date): { name: string; reports: ReportLine[] }[] {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const monday = new Date(today)
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7))
  const published = reports.filter((r) => r.latest).sort((a, b) => b.latest!.publishedAt.localeCompare(a.latest!.publishedAt))
  const at = (r: ReportLine) => new Date(r.latest!.publishedAt).getTime()
  return [
    { name: 'Today', reports: published.filter((r) => at(r) >= today.getTime()) },
    { name: 'This week', reports: published.filter((r) => at(r) < today.getTime() && at(r) >= monday.getTime()) },
    { name: 'Earlier', reports: published.filter((r) => at(r) < Math.min(monday.getTime(), today.getTime())) },
  ].filter((g) => g.reports.length)
}

/** What a report's newest edition says at a glance beside its name: how many numbers moved the wrong way; null for prose or nothing judged. */
export function newsOf(latest: ReportLine['latest']): string | null {
  if (!latest || !latest.stats.length) return null
  const read = latest.stats.map((s) => changeOf(s)).filter((c) => !!c)
  if (!read.length) return 'its first numbers'
  const worse = read.filter((c) => c.tone === 'bad').length
  return worse ? `${worse === 1 ? 'one' : worse} moved the wrong way` : 'nothing moved the wrong way'
}

/** Whether an edition's one line is prose a writer wrote, not its headline numbers said again. */
export function isProse(latest: NonNullable<ReportLine['latest']>): boolean {
  const first = latest.stats[0]
  return !!latest.summary && !(first && latest.summary.startsWith(`${first.title} `))
}

/** What each block of an edition reads, by its index: the data set it shows and the saved query that holds the rows behind it (its `behind`, else its own query), where the layout it was drawn from still says so. */
export interface BlockSource {
  data: string
  query: string | null
}

/**
 * The data set each block of an edition shows, read from the layout as it
 * stands where it still lines up with the edition, block for block, and from
 * the edition's own table where it names one. A block whose kind moved since
 * the edition was drawn reads as nothing, never as another block's data.
 */
export function blockSources(content: EditionContent, layout: ReportLayout | null): Map<number, BlockSource> {
  const out = new Map<number, BlockSource>()
  content.blocks.forEach((b, i) => {
    const drawn = layout?.blocks[i]
    const lines = drawn && (drawn.kind === b.kind || (drawn.kind === 'rest' && b.kind === 'narrative'))
    const name = b.kind === 'table' && b.data ? b.data : lines ? readsOf(drawn)[0] : undefined
    if (!name) return
    const def = layout?.data[name]
    out.set(i, { data: name, query: def?.behind ?? (def && 'query' in def ? def.query : null) })
  })
  return out
}

/** The data sets a layout block reads, its own first. */
function readsOf(b: LayoutBlock): string[] {
  switch (b.kind) {
    case 'stats':
      return [...new Set([...(b.data ? [b.data] : []), ...b.items.flatMap((i) => (i.data ? [i.data] : []))])]
    case 'chart':
    case 'table':
    case 'scorecard':
      return [b.data]
    case 'flow':
      return [...new Set(b.links.map((l) => l.data))]
    case 'narrative':
      return b.data
    default:
      return []
  }
}

/** How long until a moment, in whole words: "in 3 days", "in 5 hours", "in 20 minutes", "now". */
export function untilWords(iso: string, now = Date.now()): string {
  const minutes = Math.round((new Date(iso).getTime() - now) / 60_000)
  if (minutes < 1) return 'now'
  // Days are counted on the reader's calendar, so two firings on the same day say the same.
  const day = (at: number) => new Date(at).setHours(0, 0, 0, 0)
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.round(minutes / 60), 'hour'] : [Math.round((day(new Date(iso).getTime()) - day(now)) / 86_400_000), 'day']
  return `in ${n} ${unit}${n === 1 ? '' : 's'}`
}

/** A piece of the sentence over a report's numbers: words, or a number's name that opens its trend. */
export type BriefPart = string | { name: string; title: string }

/** Names joined as a person says them: "A", "A and B", "A, B, and C". */
function joined(names: readonly BriefPart[][]): BriefPart[] {
  return names.flatMap((n, i) => [...(i === 0 ? [] : names.length === 2 ? [' and '] : i === names.length - 1 ? [', and '] : [', ']), ...n])
}

/**
 * The one sentence over an edition's numbers, written from them and never by a
 * model: since the edition before, what moved the wrong way, then the right
 * way, then what only moved. A number with no edition before, or none that
 * moved, is left out; null when no number has an edition before.
 */
export function briefOf(stats: readonly EditionStat[], since: string): BriefPart[] | null {
  const read = stats.flatMap((s) => {
    const change = changeOf(s)
    return change ? [{ s, change }] : []
  })
  if (!read.length) return null
  const name = (s: EditionStat): BriefPart[] => [{ name: s.name, title: s.title }]
  const by = (s: EditionStat) => {
    const moved = movedOf(s)!
    return `${moved.by > 0 ? 'rose' : 'fell'} ${moved.amount}`
  }
  // The furthest first, as a share of where it was: the order the library's band lists them in.
  const share = (x: EditionStat) => Math.abs((x.value! - x.was!) / (x.was || 1))
  const worse = read.filter((r) => r.change.tone === 'bad').map((r) => r.s).sort((a, b) => share(b) - share(a))
  const better = read.filter((r) => r.change.tone === 'good').map((r) => r.s)
  // A number whose move rounds to nothing at the places it is shown did not move, whatever words its change carries.
  const moved = read.filter((r) => r.change.tone === 'flat' && movedOf(r.s)!.by !== 0).map((r) => r.s)
  const parts: BriefPart[][] = []
  if (worse.length === 1) parts.push([...name(worse[0]!), ` ${by(worse[0]!)} to ${amountOf(worse[0]!.value, worse[0]!)}, the wrong way.`])
  else if (worse.length) {
    // The two that moved furthest say by how much; the rest are counted.
    const rest = worse.length - 2
    parts.push([...joined(worse.slice(0, 2).map((s) => [...name(s), ` ${by(s)}`])), `, the wrong way${rest ? `, and so did ${rest === 1 ? 'one more' : `${rest} more`}` : ''}.`])
  }
  if (better.length) parts.push([...joined(better.map(name)), ` moved the right way.`])
  if (moved.length) parts.push([...joined(moved.map((s) => [...name(s), ` ${by(s)}`])), '.'])
  if (!parts.length) return [`Since ${since}, no number moved.`]
  return [`Since ${since}, `, ...parts.flatMap((p, i) => (i ? [' ', ...p] : p))]
}

/** The ribbon's rows: one a stats block it lifts, in order. */
export function ribbonRows<T extends { block: number }>(headlines: readonly T[]): T[][] {
  const rows: T[][] = []
  for (const h of headlines) {
    const last = rows.at(-1)
    if (last && last[0]!.block === h.block) last.push(h)
    else rows.push([h])
  }
  return rows
}
