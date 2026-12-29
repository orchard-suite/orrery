// The one way an edition of a report is drawn, in the hub's one style. Two
// profiles share every decision: `web` is drawn into the hub's own page and
// takes its colours from the theme's tokens (the `rp-` classes in
// `styles.css`), so both themes and zen apply; `email` is a whole document
// whose every style is inline and whose charts are pictures it carries,
// the same pictures as the page's, so a mail client that strips styles and
// loads nothing from outside still shows it. Everything a data set or a
// model wrote is escaped: the only markup is the drawer's own. A section of an
// edition may also be drawn as Markdown (`drawMarkdown`), for another product's
// page, which draws and escapes Markdown itself.

import { bandBaseline, LABEL_ROW, labelBox, placeLabels, type Box, type LabelAsk, type Marks } from './chart-labels.ts'
import { formatCurrency } from './currency.ts'
import type { FieldFormat } from './model.ts'
import { dayOf } from './day.ts'
import { parsePeriod, periodWords } from './period.ts'
import { amountOf, changeOf, formatNumber, HUES, type ChartPoint, type PartColor, type CellLook, type CellShift, type EditionBlock, type EditionCell, type EditionLine, type EditionContent, type EditionIcon, type EditionLink, type EditionStat, type FlowEdge, type FlowNode, type RowSection, type ScoreRow, type Tone } from './report.ts'

export type DrawProfile = 'web' | 'email'

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c]!)
}

/** The marks inside a line of written prose: bold, italic, code, and a link to an http address. Everything else is escaped text. */
function inline(text: string, linkStyle: string): string {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=$|[\s).,;:!?])/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => `<a href="${url}"${linkStyle}>${label}</a>`)
}

/** The cells of one line of a Markdown table. */
function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
}

/** How written prose is styled in one profile: the attributes each element takes. */
interface ProseStyle { p: string; h: string; ul: string; li: string; table: string; th: string; td: string; a: string; button: string }
const WEB_PROSE: ProseStyle = { p: '', h: ' class="rp-h4"', ul: '', li: '', table: ' class="rp-table"', th: '', td: '', a: '', button: ' class="btn btn-solid"' }

/**
 * Written prose, drawn from the little Markdown a writer may use: paragraphs,
 * headings, lists, tables, bold, italic, code, and links. Every character it
 * holds is escaped first, so the only markup is the drawer's own. With
 * `buttons`, a paragraph that is one link alone is drawn as a button: a
 * layout's own words may ask for one, a writer's never.
 */
function prose(text: string, style: ProseStyle, buttons = false): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let para: string[] = []
  const flush = () => {
    const only = buttons && para.length === 1 ? /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(para[0]!) : null
    if (only) out.push(`<p${style.p}><a href="${escapeHtml(only[2]!)}"${style.button}>${escapeHtml(only[1]!)}</a></p>`)
    else if (para.length) out.push(`<p${style.p}>${para.map((l) => inline(l, style.a)).join('<br>')}</p>`)
    para = []
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)
    const item = /^\s*(?:[-*+]|(\d+)[.)])\s+(.+)$/.exec(line)
    if (!line.trim()) {
      flush()
      i++
    } else if (heading) {
      flush()
      out.push(`<h4${style.h}>${inline(heading[1]!, style.a)}</h4>`)
      i++
    } else if (item) {
      flush()
      const tag = item[1] ? 'ol' : 'ul'
      const items: string[] = []
      for (; i < lines.length; i++) {
        const next = /^\s*(?:[-*+]|(\d+)[.)])\s+(.+)$/.exec(lines[i]!)
        if (!next) break
        items.push(`<li${style.li}>${inline(next[2]!, style.a)}</li>`)
      }
      out.push(`<${tag}${style.ul}>${items.join('')}</${tag}>`)
    } else if (line.trim().startsWith('|') && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      flush()
      const head = cells(line)
      const rows: string[][] = []
      for (i += 2; i < lines.length && lines[i]!.trim().startsWith('|'); i++) rows.push(cells(lines[i]!))
      out.push(`<table${style.table}><thead><tr>${head.map((c) => `<th${style.th}>${inline(c, style.a)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_h, k) => `<td${style.td}>${inline(r[k] ?? '', style.a)}</td>`).join('')}</tr>`).join('')}</tbody></table>`)
    } else {
      para.push(line.trim())
      i++
    }
  }
  flush()
  return out.join('')
}

/** The email profile's colours: fixed, readable on white whatever the client does. `band` is the header's ground, and `onBand` what is written on it; `lead` is the ground a lead paragraph stands on. */
/** A mail's series colours, in the order a chart's parts take them; the first is the mail's accent. */
const MAIL_SERIES = ['#0969da', '#bc4c00', '#1a7f37', '#8250df', '#1b7c83', '#bf3989', '#9a6700', '#0550ae']

const MAIL = { plain: '#8c959f', ink: '#1f2328', soft: '#57606a', edge: '#d0d7de', panel: '#f6f8fa', accent: '#0969da', good: '#1a7f37', warn: '#9a6700', bad: '#cf222e', band: '#14213d', onBand: '#ffffff', onBandSoft: '#c5d0e0', lead: '#fff8e1', leadEdge: '#e6c66a' }

/** How a tone is marked: a shape of its own and a name, so it is never colour alone. */
const MARK: Record<Tone, { shape: string; name: string }> = { good: { shape: '●', name: 'On track' }, warn: { shape: '◆', name: 'Watch' }, bad: { shape: '■', name: 'Off track' } }

/** When an edition was published, said in its own time zone. */
export function whenOf(content: Pick<EditionContent, 'publishedAt' | 'zone'>): string {
  const say = (timeZone: string) => new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(content.publishedAt))
  try {
    return say(content.zone ?? 'UTC')
  } catch {
    return say('UTC')
  }
}

/** The zone a time is said in: the edition's own, else UTC where it names none or one this clock does not know. */
function zoneOf(zone: string | undefined): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone ?? 'UTC' })
    return zone ?? 'UTC'
  } catch {
    return 'UTC'
  }
}

/** A moment's parts in a zone, by part. */
function partsOf(at: Date, timeZone: string, options: Intl.DateTimeFormatOptions): Partial<Record<Intl.DateTimeFormatPartTypes, string>> {
  return Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, ...options }).formatToParts(at).map((p) => [p.type, p.value]))
}

/** A moment's clock time and its zone's short name, as of that moment: "3:32 PM", "CST". */
function clockOf(at: Date, timeZone: string): { time: string; zone: string; weekday: string; month: string; day: string } {
  const p = partsOf(at, timeZone, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' })
  return { time: `${p.hour}:${p.minute} ${p.dayPeriod}`, zone: p.timeZoneName ?? timeZone, weekday: p.weekday!, month: p.month!, day: p.day! }
}

/** "Tuesday, December 15, 3:32 PM CST": a moment as a reader of a period's header reads it. */
function momentWords(at: Date, timeZone: string): string {
  const c = clockOf(at, timeZone)
  return `${c.weekday}, ${c.month} ${c.day}, ${c.time} ${c.zone}`
}

/** The days from one moment's date to another's, in a zone: "December 7 to 13, 2026", "December 28, 2026 to January 3, 2027". */
function daysWords(first: Date, last: Date, timeZone: string): string {
  const [a, b] = [first, last].map((d) => partsOf(d, timeZone, { month: 'long', day: 'numeric', year: 'numeric' })) as [Record<string, string>, Record<string, string>]
  if (a.year !== b.year) return `${a.month} ${a.day}, ${a.year} to ${b.month} ${b.day}, ${b.year}`
  if (a.month !== b.month) return `${a.month} ${a.day} to ${b.month} ${b.day}, ${b.year}`
  return a.day === b.day ? `${b.month} ${b.day}, ${b.year}` : `${a.month} ${a.day} to ${b.day}, ${b.year}`
}

/** The whole days between two moments' dates in a zone. */
function daysBetween(from: Date, to: Date, timeZone: string): number {
  const date = (d: Date) => Date.parse(`${dayOf(d, timeZone).date}T00:00:00Z`)
  return Math.round((date(to) - date(from)) / 86_400_000)
}

/**
 * The head of an edition that covers a period, in its own time zone: the days
 * it covers (`covers`); whether it was read before the period ended (`mark`:
 * "so far", or "not begun" where it was read before the period began); how far
 * its data reaches (`reach`); and when it was read and which revision it is, or
 * that it is a preview (`read`). Null where it covers no period.
 */
export interface PeriodHead {
  covers: string
  mark: 'so far' | 'not begun' | null
  reach: string
  read: string
}

/** The head of a period edition, or null where it covers no period. */
export function periodHead(content: Pick<EditionContent, 'publishedAt' | 'zone' | 'period' | 'revision'>, preview = false): PeriodHead | null {
  if (!content.period) return null
  const zone = zoneOf(content.zone)
  const p = parsePeriod(content.period, zone)
  if (!p) return null
  const at = new Date(content.publishedAt)
  const last = new Date(p.end.getTime() - 60_000)
  const name = p.kind === 'week' ? `Week ${Number(p.key.slice(6))} · ` : p.kind === 'quarter' ? `${p.key.slice(5)} · ` : ''
  const covers = `${name}${daysWords(p.start, last, zone)}`
  const read = `Read ${momentWords(at, zone)} · ${preview ? 'preview' : `revision ${content.revision ?? 1}`}`
  if (at.getTime() < p.start.getTime()) return { covers, mark: 'not begun', reach: `Read before it began · the whole ${p.kind} still to come`, read }
  if (at.getTime() < p.end.getTime()) {
    const left = daysBetween(at, last, zone)
    return { covers, mark: 'so far', reach: `Data through ${momentWords(at, zone)} · ${left === 0 ? 'its last day' : `${left} ${left === 1 ? 'day' : 'days'} still to come`}`, read }
  }
  const [a, b] = [clockOf(p.start, zone), clockOf(last, zone)]
  // Each end says its own zone's name where the clocks moved inside the period.
  const from = a.zone === b.zone ? a.time : `${a.time} ${a.zone}`
  const reach = p.kind === 'day' ? `${from} to ${b.time} ${b.zone}` : p.kind === 'week' ? `${a.weekday} ${from} to ${b.weekday} ${b.time} ${b.zone}` : `${a.month} ${a.day}, ${from} to ${b.month} ${b.day}, ${b.time} ${b.zone}`
  return { covers, mark: null, reach: `${reach} · the whole ${p.kind}`, read }
}

/**
 * What an edition covers, in words: the days of the period it was published
 * for, by its real bounds; else the days it covers as a range in its own time
 * zone, its publish day the last; nothing where it names none.
 */
export function coversOf(content: Pick<EditionContent, 'publishedAt' | 'zone' | 'covers' | 'period' | 'revision'>): string {
  if (content.period) return periodHead(content)?.covers ?? periodWords(content.period)
  if (typeof content.covers !== 'number') return ''
  const end = new Date(content.publishedAt)
  return daysWords(new Date(end.getTime() - (content.covers - 1) * 86_400_000), end, zoneOf(content.zone))
}

/** When an edition was read, in words in its own zone: "Read Tuesday, December 15, 3:32 PM CST", with the revision of a period's edition. */
export function readOf(content: Pick<EditionContent, 'publishedAt' | 'zone' | 'period' | 'revision'>, preview = false): string {
  return periodHead(content, preview)?.read ?? `Read ${momentWords(new Date(content.publishedAt), zoneOf(content.zone))}${preview ? ' · preview' : ''}`
}

/**
 * The range a trend is drawn over. From zero where its numbers reach near
 * it; else from a little under the least of them, so a move among large
 * numbers shows. Whoever draws it says where it starts.
 */
function rangeOf(values: readonly number[]): { lo: number; hi: number } {
  const min = Math.min(...values)
  const max = Math.max(...values)
  if (min === max) return { lo: Math.min(0, min), hi: max > 0 ? max : min === 0 ? 1 : 0 }
  if (min < 0 || min <= max / 2) return { lo: Math.min(0, min), hi: max }
  return { lo: Math.max(0, min - (max - min) / 3), hi: max }
}

/** A time as a query answers it: an ISO stamp with its zone. */
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/

/**
 * A chart's labels along its x as a person reads them. Where every label is a
 * time, each is said as a date: as a month (Jan 2026) where every one is the
 * first of a month at midnight UTC, as that day where every one is a midnight
 * UTC, and otherwise as its day in the edition's time zone. Any other labels
 * are drawn as they are.
 */
export function axisLabels(labels: readonly string[], zone?: string): string[] {
  const said = labels.filter((l) => l !== '')
  if (!said.length || !said.every((l) => STAMP.test(l) && Number.isFinite(Date.parse(l)))) return [...labels]
  const at = said.map((l) => new Date(l))
  const midnight = at.every((d) => d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0)
  const months = midnight && at.every((d) => d.getUTCDate() === 1)
  const say = new Intl.DateTimeFormat('en-US', months ? { month: 'short', year: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', year: 'numeric', timeZone: midnight ? 'UTC' : zone ?? 'UTC' })
  return labels.map((l) => (l === '' ? l : say.format(new Date(l))))
}

/** A chart's points with their labels as `axisLabels` says them. */
function pointsSaid(points: readonly ChartPoint[], zone?: string): ChartPoint[] {
  const labels = axisLabels(points.map((p) => p.label), zone)
  return points.map((p, i) => ({ ...p, label: labels[i]! }))
}

/** A chart's series with every label said as `axisLabels` says it. */
function seriesSaid(series: readonly ChartSeries[], zone?: string): ChartSeries[] {
  return series.map((s) => ({ ...s, points: pointsSaid(s.points, zone) }))
}

type ChartSeries = Extract<EditionBlock, { kind: 'chart' }>['series'][number]
type Chart = Extract<EditionBlock, { kind: 'chart' }>

/** How many number tiles stand in a row, so every row but the last is full and no row holds more than four. */
function tilesAcross(count: number): number {
  return Math.ceil(count / Math.ceil(count / 4))
}

/** The heights of a scorecard's trend bars, each as a share of the tallest among all its rows. */
function barShares(rows: readonly ScoreRow[]): (row: ScoreRow) => { label: string; share: number; value: number | null; tone?: Tone }[] {
  const top = Math.max(0, ...rows.flatMap((r) => (r.trend ?? []).map((t) => Math.abs(t.value ?? 0)))) || 1
  return (row) => (row.trend ?? []).map((t) => ({ ...t, share: Math.abs(t.value ?? 0) / top }))
}

type Flow = Extract<EditionBlock, { kind: 'flow' }>

/** An amount of a flow, as its format says, such as money. */
function flowAmount(value: number, format: FieldFormat | undefined): string {
  return format?.kind === 'currency' ? formatCurrency(value, format, 'en-US') : formatNumber(value)
}

/** A flow's nodes in the order they are drawn: column by column, each column ordered as `flowLayout` orders it. */
export interface PlacedNode extends FlowNode {
  /** Its place in the flow's list of nodes, which its links name. */
  at: number
  x: number
  y: number
  height: number
}

/** A link as drawn: where its band leaves its source and reaches its target, and how thick it is. */
export interface PlacedLink extends FlowEdge {
  y0: number
  y1: number
  width: number
}

/** How a flow is laid out: its size, and where each node and band lies. */
export interface FlowPlan {
  width: number
  height: number
  nodeWidth: number
  nodes: PlacedNode[]
  links: PlacedLink[]
}

/** The room a node keeps above and below it, so its label never meets the next. */
const FLOW_GAP = 22

/**
 * Where each node and band of a flow lies: one column a depth, left to right;
 * every column scaled alike, so a band is as thick wherever it is drawn; the
 * first column ordered largest first and each after it by where what flows
 * into its nodes comes from, so bands cross as little as one pass can make
 * them. Each node's bands leave and arrive in the order of the nodes at their
 * other end. The same flow lays out the same each time.
 */
export function flowLayout(b: Pick<Flow, 'nodes' | 'links'>, width = 640, room = 0): FlowPlan {
  const nodeWidth = 10
  const columns = Math.max(0, ...b.nodes.map((n) => n.depth)) + 1
  const byColumn = Array.from({ length: columns }, (_c, d) => b.nodes.map((n, at) => ({ n, at })).filter(({ n }) => n.depth === d))
  const busiest = Math.max(...byColumn.map((c) => c.length))
  const height = Math.max(200, busiest * (FLOW_GAP + 14))
  const scale = Math.min(...byColumn.map((c) => (height - FLOW_GAP * (c.length - 1)) / (c.reduce((s, { n }) => s + n.value, 0) || 1)))
  // The last column stands `room` in from the right edge, so its labels are written beside it.
  const x = (d: number) => (columns <= 1 ? 0 : (d / (columns - 1)) * (width - nodeWidth - room))
  const placed = new Map<number, PlacedNode>()
  for (const [d, column] of byColumn.entries()) {
    // Where a node's inflow comes from, weighted by how much: the first column has none and goes largest first.
    const pull = (at: number) => {
      const into = b.links.filter((l) => l.to === at && placed.has(l.from))
      const total = into.reduce((s, l) => s + l.value, 0)
      return total ? into.reduce((s, l) => s + (placed.get(l.from)!.y + placed.get(l.from)!.height / 2) * l.value, 0) / total : 0
    }
    const ordered = d === 0 ? [...column].sort((p, q) => q.n.value - p.n.value || p.at - q.at) : column.map((c) => ({ ...c, pull: pull(c.at) })).sort((p, q) => p.pull - q.pull || q.n.value - p.n.value || p.at - q.at)
    const used = ordered.reduce((s, { n }) => s + n.value * scale, 0) + FLOW_GAP * (ordered.length - 1)
    let y = (height - used) / 2
    for (const { n, at } of ordered) {
      const h = Math.max(1, n.value * scale)
      placed.set(at, { ...n, at, x: x(d), y, height: h })
      y += h + FLOW_GAP
    }
  }
  const nodes = [...placed.values()]
  const centre = (at: number) => placed.get(at)!.y + placed.get(at)!.height / 2
  const out = new Map<number, number>()
  const into = new Map<number, number>()
  const leaving = [...b.links].sort((p, q) => p.from - q.from || centre(p.to) - centre(q.to))
  const y0 = new Map<FlowEdge, number>()
  for (const l of leaving) {
    const off = out.get(l.from) ?? 0
    y0.set(l, placed.get(l.from)!.y + off)
    out.set(l.from, off + l.value * scale)
  }
  const arriving = [...b.links].sort((p, q) => p.to - q.to || centre(p.from) - centre(q.from))
  const y1 = new Map<FlowEdge, number>()
  for (const l of arriving) {
    const off = into.get(l.to) ?? 0
    y1.set(l, placed.get(l.to)!.y + off)
    into.set(l.to, off + l.value * scale)
  }
  return { width, height, nodeWidth, nodes, links: b.links.map((l) => ({ ...l, y0: y0.get(l)!, y1: y1.get(l)!, width: Math.max(0.5, l.value * scale) })) }
}

/** The colours a flow's bands take, by token, one a node of the column it leaves, in turn. */
const FLOW_COLOURS = ['var(--color-orbit)', 'var(--color-v-orange)', 'var(--color-v-green)', 'var(--color-v-purple)', 'var(--color-v-turquoise)', 'var(--color-v-pink)', 'var(--color-v-yellow)', 'var(--color-v-blue)']

/** The longest name a flow writes beside its node; a longer one is cut, and whole in its title. */
const FLOW_NAME = 28
/** About how wide one character of a flow's label stands, in the picture's units. */
const FLOW_CHAR = 6.2

/** A node's label as a flow writes it: its name, cut where it is long. */
const flowName = (name: string) => (name.length > FLOW_NAME ? `${name.slice(0, FLOW_NAME - 1)}…` : name)

function webFlow(b: Flow): string {
  const last = Math.max(...b.nodes.map((n) => n.depth))
  // Every label is written to the right of its node: the last column keeps room for the longest of its own.
  const room = last > 0 ? Math.max(...b.nodes.filter((n) => n.depth === last).map((n) => (flowName(n.name).length + 1 + flowAmount(n.value, b.format).length) * FLOW_CHAR + 6)) : 0
  const plan = flowLayout(b, 640 + room, room)
  // A node the layout gave a colour wears it; every other takes the palette in turn, past the colours the layout named, so no plain node reads as a named kind.
  const own = (at: number) => { const c = b.nodes[at]!.color; return c ? svgPartFill(c, 0) : null }
  const named = new Set(b.nodes.flatMap((n) => (n.color ? [svgPartFill(n.color, 0)] : [])))
  const free = FLOW_COLOURS.filter((c) => !named.has(c))
  const palette = free.length ? free : FLOW_COLOURS
  let next = 0
  const colour = new Map(plan.nodes.map((n) => [n.at, own(n.at) ?? palette[next++ % palette.length]!]))
  // A band takes the colour of the end the layout named, the one it enters where it named both, else the palette's of the node it leaves.
  const bandColour = (l: FlowEdge) => own(l.to) ?? own(l.from) ?? colour.get(l.from)!
  const name = (at: number) => b.nodes[at]!.name
  const bands = plan.links.map((l) => {
    const from = plan.nodes.find((n) => n.at === l.from)!
    const to = plan.nodes.find((n) => n.at === l.to)!
    const x0 = from.x + plan.nodeWidth
    const x1 = to.x
    const mid = (x0 + x1) / 2
    const d = `M${x0.toFixed(1)},${l.y0.toFixed(1)} C${mid.toFixed(1)},${l.y0.toFixed(1)} ${mid.toFixed(1)},${l.y1.toFixed(1)} ${x1.toFixed(1)},${l.y1.toFixed(1)} L${x1.toFixed(1)},${(l.y1 + l.width).toFixed(1)} C${mid.toFixed(1)},${(l.y1 + l.width).toFixed(1)} ${mid.toFixed(1)},${(l.y0 + l.width).toFixed(1)} ${x0.toFixed(1)},${(l.y0 + l.width).toFixed(1)} Z`
    return `<path d="${d}" fill="${bandColour(l)}" fill-opacity="0.38" class="rp-flow-band"><title>${escapeHtml(`${name(l.from)} → ${name(l.to)}: ${flowAmount(l.value, b.format)}`)}</title></path>`
  })
  const nodes = plan.nodes.map((n) => {
    const tx = n.x + plan.nodeWidth + 6
    return `<rect x="${n.x.toFixed(1)}" y="${n.y.toFixed(1)}" width="${plan.nodeWidth}" height="${n.height.toFixed(1)}" fill="${colour.get(n.at)}"><title>${escapeHtml(`${n.name}: ${flowAmount(n.value, b.format)}`)}</title></rect><text x="${tx.toFixed(1)}" y="${(n.y + n.height / 2 + 4).toFixed(1)}" class="rp-flow-label">${escapeHtml(flowName(n.name))} <tspan class="rp-flow-value">${escapeHtml(flowAmount(n.value, b.format))}</tspan><title>${escapeHtml(n.name)}</title></text>`
  })
  const label = `A flow of ${b.nodes.length} nodes, from ${plan.nodes.filter((n) => n.depth === 0).map((n) => n.name).join(', ')}`
  const rows = flowRows(b).map((r) => `<tr><td>${escapeHtml(r.from)}</td><td>${escapeHtml(r.to)}</td><td class="rp-num">${escapeHtml(flowAmount(r.value, b.format))}</td></tr>`).join('')
  const pad = 8
  return `<div class="rp-scroll"><svg class="rp-flow" viewBox="${-pad} ${-pad} ${plan.width + pad * 2} ${plan.height + pad * 2}" style="aspect-ratio:${plan.width + pad * 2} / ${plan.height + pad * 2}" role="img" aria-label="${escapeHtml(label)}">${bands.join('')}${nodes.join('')}</svg></div><details class="rp-note"><summary>Every link as a table</summary><div class="rp-scroll"><table class="rp-table"><thead><tr><th>From</th><th>To</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table></div></details>`
}

/** A flow's links as rows, column by column, the largest node first and its largest link first: the order a mail and a table read it in. */
function flowRows(b: Pick<Flow, 'nodes' | 'links'>): { from: string; to: string; value: number; share: number; fromAt: number; toAt: number }[] {
  const order = b.nodes.map((n, at) => ({ n, at })).sort((p, q) => p.n.depth - q.n.depth || q.n.value - p.n.value || p.at - q.at)
  return order.flatMap(({ at }) => {
    const out = b.links.filter((l) => l.from === at).sort((p, q) => q.value - p.value || p.to - q.to)
    const total = out.reduce((s, l) => s + l.value, 0) || 1
    return out.map((l) => ({ from: b.nodes[at]!.name, to: b.nodes[l.to]!.name, value: l.value, share: l.value / total, fromAt: at, toAt: l.to }))
  })
}

/**
 * An edition drawn as HTML. `web` is a fragment for the hub's page; `email`
 * is a whole document. `link` is the edition's page, which the email ends
 * with.
 */
/**
 * The address a table's rows download from as a workbook, given the block's
 * index and the data set it shows: a table is offered as a download only where
 * the drawer is given one, and only when it says what it shows.
 */
export type ExportOf = (block: number, data: string) => string

/** A table's download, where it is offered: its address, or null. */
function exportFor(b: EditionBlock, index: number, exportOf: ExportOf | undefined): string | null {
  return exportOf && b.kind === 'table' && b.data && b.columns.length ? exportOf(index, b.data) : null
}

/**
 * Where a mail's pictures go: one drawn as SVG, `w` by `h` pixels as the mail
 * shows it, becomes the address its image reads, or null where the mail can
 * carry no more, and the mail draws that one as table cells instead.
 */
export type MailPictures = (svg: string, w: number, h: number) => string | null

/** A mail's pictures where nothing makes them into images it carries: each its own SVG, written into its address. */
export const SVG_PICTURES: MailPictures = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

/**
 * An edition drawn for the page or for mail. `width` is how wide the page's
 * reading column stands, in pixels, where the page knows it: its charts are
 * drawn that wide, their words at their own size. Without it a chart is drawn
 * `CHART_W` wide and scales to its box. A mail's pictures go to `pictures`.
 */
export function drawEdition(content: EditionContent, profile: DrawProfile, link?: string, exportOf?: ExportOf, preview = false, width?: number, pictures: MailPictures = SVG_PICTURES): string {
  const drawn = content.blocks.map((b, i) => { const shown = withMarks(b); const download = exportFor(b, i, exportOf); return profile === 'web' ? `${webBlock(shown, i, content.zone, content.icons ?? {}, download, width)}${webEstimate(b)}` : `${mailBlock(shown, content.zone, download, pictures)}${mailEstimate(b)}` })
  const body = profile === 'web' ? webParts(content.blocks, drawn) : drawn.join('\n')
  const head = periodHead(content, preview)
  const covers = coversOf(content)
  if (profile === 'web') return `<article class="rp">${head ? webHead(head) : covers ? `<p class="rp-note">${escapeHtml(covers)}</p>` : ''}${body}</article>`
  const foot = link ? `<p style="margin:24px 0 0;font-size:13px;color:${MAIL.soft}"><a href="${escapeHtml(link)}" style="color:${MAIL.accent}">Open this edition</a> to read it whole and compare it with others.</p>` : ''
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(content.title)}</title></head><body style="margin:0;padding:0;background:#ffffff"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr><td align="center" style="padding:24px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;border-collapse:collapse;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:${MAIL.ink};font-size:15px;line-height:1.5"><tr><td bgcolor="${MAIL.band}" style="background:${MAIL.band};padding:20px 24px">${content.home ? `<p style="margin:0 0 4px;font-size:12px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:${MAIL.onBandSoft}">${escapeHtml(content.home)}</p>` : ''}<h1 style="margin:0;font-size:24px;line-height:1.25;color:${MAIL.onBand}">${escapeHtml(content.title)}</h1>${head ? mailHead(head) : `${covers ? `<p style="margin:6px 0 0;font-size:14px;color:${MAIL.onBand}">${escapeHtml(covers)}</p>` : ''}<p style="margin:6px 0 0;font-size:13px;color:${MAIL.onBandSoft}">Edition ${content.number} · ${escapeHtml(whenOf(content))}</p>`}</td></tr><tr><td style="padding:20px 0 0">${body}${foot}</td></tr></table></td></tr></table></body></html>`
}

/** A period edition's head in a mail's band, every style inline. */
function mailHead(h: PeriodHead): string {
  const mark = h.mark ? ` <span style="display:inline-block;padding:0 6px;border-radius:4px;background:${MAIL.lead};color:${MAIL.band};font-size:12px;font-weight:600">${escapeHtml(h.mark)}</span>` : ''
  return `<p style="margin:6px 0 0;font-size:14px;color:${MAIL.onBand}">${escapeHtml(h.covers)}${mark}</p><p style="margin:4px 0 0;font-size:13px;color:${MAIL.onBand}">${escapeHtml(h.reach)}</p><p style="margin:4px 0 0;font-size:13px;color:${MAIL.onBandSoft}">${escapeHtml(h.read)}</p>`
}

/** Written prose in a mail: every style inline. */
const MAIL_PROSE: ProseStyle = { p: ' style="margin:0 0 12px"', h: ' style="margin:16px 0 6px;font-size:15px"', ul: ' style="margin:0 0 12px;padding-left:22px"', li: ' style="margin:0 0 4px"', table: ` cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin:0 0 12px"`, th: ` align="left" style="padding:6px 8px;border-bottom:2px solid ${MAIL.edge};font-size:12px;color:${MAIL.soft}"`, td: ` style="padding:6px 8px;border-bottom:1px solid ${MAIL.edge};font-size:13px"`, a: ` style="color:${MAIL.accent}"`, button: ` style="display:inline-block;padding:10px 18px;background:${MAIL.accent};color:#ffffff;font-weight:600;text-decoration:none;border-radius:6px"` }

/** The sign a row that holds an estimate wears in its first cell, said in words beside the table. */
const ESTIMATE_MARK = '≈'

/** A table with each row that holds an estimate marked in its first cell; any other block as it is. */
function withMarks(b: EditionBlock): EditionBlock {
  if (b.kind !== 'table' || !b.marked?.length) return b
  const marked = new Set(b.marked)
  return { ...b, rows: b.rows.map((r, i) => (marked.has(i) && r.length ? [`${ESTIMATE_MARK} ${r[0]}`, ...r.slice(1)] : r)) }
}

/** What a block says of its estimate, in words, with the mark its rows wear where it marks rows. */
function estimateWords(b: EditionBlock): string | null {
  if (!('estimated' in b) || !b.estimated) return null
  return b.kind === 'table' && b.marked?.length ? `${b.estimated} Rows marked ${ESTIMATE_MARK} hold an estimate.` : b.estimated
}

// Web -----------------------------------------------------------------------

/** A period edition's head on the page: the days it covers with its mark, how far its data reaches, and when it was read. */
function webHead(h: PeriodHead): string {
  return `<header class="rp-head"><p class="rp-head-covers">${escapeHtml(h.covers)}${h.mark ? ` <span class="rp-sofar">${escapeHtml(h.mark)}</span>` : ''}</p><p class="rp-note">${escapeHtml(h.reach)}</p><p class="rp-note">${escapeHtml(h.read)}</p></header>`
}

/**
 * The page's blocks, each heading with everything under it up to the next
 * heading as one part (`rp-part`), so a printed page keeps a part whole where
 * it fits and never leaves a heading behind what it heads. The words between
 * a heading and the first thing that is not words (its note) are its lead-in
 * (`rp-lead-in`), which a page never breaks after. What stands before the
 * first heading is no part.
 */
function webParts(blocks: readonly EditionBlock[], drawn: readonly string[]): string {
  const out: string[] = []
  let part: string[] | null = null
  let leading = false
  const close = () => { if (part) out.push(`<div class="rp-part">${part.join('\n')}</div>`) }
  blocks.forEach((b, i) => {
    if (b.kind === 'heading') { close(); part = [drawn[i]!]; leading = true; return }
    if (!part) { out.push(drawn[i]!); return }
    leading = leading && b.kind === 'text'
    part.push(leading ? `<div class="rp-lead-in">${drawn[i]}</div>` : drawn[i]!)
  })
  close()
  return out.join('\n')
}

function webEstimate(b: EditionBlock): string {
  const words = estimateWords(b)
  return words ? `<p class="rp-note rp-estimate">${escapeHtml(words)}</p>` : ''
}

function webGap(gap?: string): string {
  return gap ? `<p class="rp-gap">${escapeHtml(gap)}</p>` : ''
}

/** A block's own title: a caption under the report's headings, one level below the deepest a layout writes. */
function webTitle(title?: string): string {
  return title ? `<h4 class="rp-cap">${escapeHtml(title)}</h4>` : ''
}

function webStat(s: EditionStat): string {
  const change = changeOf(s)
  // A tile with a note wears its tone along its left edge, beside the number and the note under it, as the ribbon draws them.
  const edge = s.tone ? (s.note ? ` rp-stat-edge rp-stat-edge-${s.tone}` : ` rp-stat-${s.tone}`) : ''
  const also = s.also ? `<span class="rp-stat-also">/ ${escapeHtml(amountOf(s.also.value, s.also))}</span>` : ''
  return `<div class="rp-stat${edge}${s.lead ? ' rp-stat-lead' : ''}"><div class="rp-stat-name">${s.tone ? `${webMark(s.tone)} ` : ''}${escapeHtml(s.title)}</div><div class="rp-stat-value">${escapeHtml(amountOf(s.value, s))}${also}</div>${s.note ? `<div class="rp-stat-note">${escapeHtml(s.note)}</div>` : ''}${s.spark ? webSpark(s.spark, STAT_SPARK_W, STAT_SPARK_H, `${s.title}, row by row: ${s.spark.map((v) => amountOf(v, s)).join(', ')}`, s.tone, 'rp-stat-spark') : ''}${change ? `<div class="rp-change rp-${change.tone}">${escapeHtml(change.text)}</div>` : ''}</div>`
}

/** A tone's mark on the page: its shape in its colour, named for a reader who hears it. */
function webMark(tone: Tone): string {
  return `<span class="rp-mark rp-tone-${tone}" role="img" aria-label="${MARK[tone].name}" title="${MARK[tone].name}">${MARK[tone].shape}</span>`
}

/** Whether an address may be followed from a page: a web address, never a script or a file. */
function followable(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/**
 * A link on the page, said by the place it points into and wearing that
 * place's picture: the light theme's own where it has one.
 */
function webLink(l: EditionLink, icons: Record<string, EditionIcon>): string {
  const icon = l.icon ? icons[l.icon] : undefined
  const picture = icon ? (icon.light ? `<img class="rp-link-icon rp-on-dark" src="${escapeHtml(icon.dark)}" alt=""><img class="rp-link-icon rp-on-light" src="${escapeHtml(icon.light)}" alt="">` : `<img class="rp-link-icon" src="${escapeHtml(icon.dark)}" alt="">`) : ''
  if (!followable(l.url)) return `<span class="rp-link">${picture}${escapeHtml(l.label)}</span>`
  return `<a class="rp-link" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(l.url)}">${picture}${escapeHtml(l.label)}</a>`
}

/**
 * A cell of a table on the page: its markup, already escaped, and the whole of
 * what it says as plain text, which its tooltip carries when the cell is cut.
 */
export interface GridCell {
  html: string
  text: string
  tone?: Tone | null
  blank?: boolean
  /** A drawn cell's width as it opens, and the least it gives back to where the table must fit a narrower box. */
  min?: number
  floor?: number
  drawn?: true
}

/** What a table on the page draws beside its rows: headers over groups of columns, and a last row of totals. */
export interface GridExtras {
  groups?: readonly { title: string | null; span: number }[]
  totals?: readonly string[]
  /** The columns a layout asks to wrap, which open wider for it: every text column wraps its whole text, never cut. */
  wraps?: readonly boolean[]
  /** The first column names each row, as a scorecard's label does. */
  rowHead?: boolean
  /** A class the table wears beside its own, such as a scorecard's. */
  kind?: string
  /** Heading rows across the table, each before its row `at`. */
  sections?: readonly { at: number; html: string }[]
}

/** The narrowest and the widest a column that wraps opens at: wider than a number, never the whole table. */
export const GRID_WRAP_MIN = 200
export const GRID_WRAP_MAX = 360

/** A plain value as a cell of a table on the page. */
export function textCell(text: string, tone?: Tone | null, look?: CellLook | null): GridCell {
  return { html: tone ? `${webMark(tone)} ${webLooked(escapeHtml(text), look, tone)}` : webLooked(escapeHtml(text), look), text, ...(tone ? { tone } : {}) }
}

/**
 * A plain cell's words as its row says to write them: in a tone, with no mark,
 * and bold. A cell its own column judged keeps that tone, which says more.
 */
function webLooked(html: string, look: CellLook | null | undefined, judged?: Tone | null): string {
  const names = [look?.ink && !judged ? `rp-ink-${look.ink}` : '', look?.strong ? 'rp-strong' : ''].filter(Boolean)
  return names.length && html ? `<span class="${names.join(' ')}">${html}</span>` : html
}

/** A number as a table shows it: a sign, a currency mark, digits with commas, a point, a unit after. */
const NUMBER_TEXT = /^[-+−]?[$€£¥]?\s?\d[\d,]*(\.\d+)?\s?(%|[kKMB])?$/

/** Whether every value a column holds reads as a number, so it lines up on the right in even figures. */
export function numericColumn(texts: readonly string[]): boolean {
  const said = texts.map((t) => t.trim()).filter((t) => t && t !== '–' && t !== '-')
  return said.length > 0 && said.every((t) => NUMBER_TEXT.test(t))
}

/** The narrowest and the widest a column of a table on the page opens at, and the least it is dragged to. */
export const GRID_OPEN_MIN = 72
export const GRID_OPEN_MAX = 320
export const GRID_DRAG_MIN = 48

/**
 * The width, in pixels, a column opens at: wide enough for its longest value
 * and its name, up to `GRID_OPEN_MAX`, so a short column fits what it holds
 * and a long one is cut where a reader may widen it.
 */
export function gridWidth(name: string, texts: readonly string[]): number {
  const longest = Math.max(headChars(name), ...texts.slice(0, 500).map((t) => t.length))
  return Math.min(GRID_OPEN_MAX, Math.max(GRID_OPEN_MIN, Math.round(longest * 7.2) + 24))
}

/** The most lines a column's header wraps to before its column widens for it. */
export const GRID_HEAD_LINES = 3

/** The characters a header needs side by side: its longest word, or a third of it where its words are many and short. */
export function headChars(name: string): number {
  return Math.max(...name.split(/\s+/).map((w) => w.length), Math.ceil(name.length / GRID_HEAD_LINES))
}

/** The width a header takes wrapped at its spaces, in the header's face and padding. */
export function headWidth(name: string): number {
  return Math.round(headChars(name) * 7.4) + 20
}

/** The width a column of numbers stands at: its widest value in even figures, or its header's widest word, whichever is wider, with nothing cut. */
export function numberWidth(name: string, texts: readonly string[]): number {
  return Math.max(headWidth(name), Math.round(Math.max(0, ...texts.map((t) => t.length)) * 7.2) + 20)
}

/** The width a text column would take to show its longest value whole, which it grows to where the table has room to spare. */
export const GRID_WANT_MAX = 640
function wantWidth(texts: readonly string[]): number {
  return Math.min(GRID_WANT_MAX, Math.round(Math.max(0, ...texts.slice(0, 500).map((t) => t.length)) * 7.2) + 24)
}

/** The width a drawn cell's own words take beside its picture. */
const wordsWidth = (words: string) => Math.round(words.length * 7.2)

/** The width a cell's longest word takes, with the cell's padding: the least a column that wraps gives back to, so no word breaks. */
function wordWidth(texts: readonly string[]): number {
  let longest = 0
  for (const t of texts.slice(0, 500)) for (const w of t.split(/\s+/)) longest = Math.max(longest, w.length)
  return Math.round(longest * 7.2) + 18
}

/** The width a code chip takes in its own face, with its padding and the cell's: a chip never breaks, so its column never stands narrower. */
const chipWidth = (code: string) => Math.round(code.length * 7) + 8 + 18

/** How many rows a table shows whole before its box holds them under a header that stays put and scrolls. */
export const GRID_ROWS_WHOLE = 40

/**
 * The one table of rows on the page, inside a box that scrolls both ways
 * under a header that stays put. A reader never loses a word: a number stands
 * as wide as its widest value, a drawn cell gives back no further than its
 * picture and its words, and a text column wraps its whole text, giving back
 * no further than its longest word. A column widens by its header's edge;
 * `src/web/report-grid.ts` fits the table to its box.
 */
export function webGrid(columns: readonly string[], rows: readonly (readonly GridCell[])[], label: string, extras: GridExtras = {}): string {
  const wraps = extras.wraps ?? []
  // A column drawn as a bar, a split, a line, or a chip reads as a picture, never lined up as numbers.
  const numeric = new Set(columns.flatMap((_c, k) => !rows.some((r) => r[k]?.drawn) && numericColumn(rows.map((r) => r[k]?.text ?? '')) ? [k] : []))
  const widths = columns.map((c, k) => {
    const texts = [...rows.map((r) => r[k]?.text ?? ''), extras.totals?.[k] ?? '']
    // A number is never cut: its column stands as wide as its widest value and its name, past the most a text column opens at.
    const drawn = rows.some((r) => r[k]?.drawn)
    // A drawn column opens at what its cells ask, its header beside it; its tooltip's words are not what it shows.
    const fit = numeric.has(k) ? numberWidth(c, texts) : drawn ? headWidth(c) : gridWidth(c, texts)
    // A column a layout asks to wrap opens as wide as its longest value up to its most, and its text goes on to further lines.
    const wide = wraps[k] ? Math.min(GRID_WRAP_MAX, Math.max(GRID_WRAP_MIN, Math.round(Math.max(...rows.map((r) => (r[k]?.text ?? '').length), 0) * 7.2) + 24)) : fit
    return Math.max(wide, ...rows.map((r) => r[k]?.min ?? 0))
  })
  const total = widths.reduce((a, b) => a + b, 0)
  // Each group with a title starts at a column that wears a line along its left edge, from its header down.
  const edges = groupEdges(extras.groups, columns.length)
  // A group's header spans several columns, so it never lines up as one column's numbers do.
  const classed = (k: number, more = '', number = true) => {
    // A tone's class leads: the page bolds a cell whose class starts with one.
    const names = [...(more ? [more] : []), ...(number && numeric.has(k) ? ['rp-num'] : []), ...(edges.has(k) ? ['rp-edge'] : [])]
    return names.length ? ` class="${names.join(' ')}"` : ''
  }
  const groupRow = extras.groups?.length ? `<tr class="rp-groups">${(() => {
    let at = 0
    return extras.groups.map((g) => {
      const cell = `<th scope="colgroup" colspan="${g.span}"${classed(at, g.title === null ? '' : 'rp-group', false)}>${g.title === null ? '' : `<span class="rp-cut">${escapeHtml(g.title)}</span>`}</th>`
      at += g.span
      return cell
    }).join('')
  })()}</tr>` : ''
  // How a column meets a box too narrow for the table: a number keeps its width, a drawn cell gives some back first, then text, which wraps.
  const gives = columns.map((_c, k) => (numeric.has(k) ? 'keep' : rows.some((r) => r[k]?.drawn || r[k]?.min) ? 'draw' : 'wrap'))
  const wrapping = (k: number) => gives[k] === 'wrap'
  // The least a drawn column gives back to, and the most a text column grows to where there is room to spare.
  // A wrapped text column gives back to its longest word, never breaking one; a cell may ask more, as a code chip does.
  const floors = columns.map((c, k) => {
    const cells = Math.max(0, ...rows.map((r) => r[k]?.floor ?? 0))
    if (gives[k] === 'draw') return Math.min(widths[k]!, Math.max(headWidth(c), cells))
    if (gives[k] === 'wrap') return Math.min(widths[k]!, Math.max(headWidth(c), wordWidth(rows.map((r) => r[k]?.text ?? '')), cells))
    return 0
  })
  const wants = columns.map((_c, k) => (gives[k] === 'wrap' ? Math.max(widths[k]!, wantWidth(rows.map((r) => r[k]?.text ?? ''))) : widths[k]!))
  const head = columns.map((c, k) => `<th scope="col"${classed(k)} style="width:${widths[k]}px" data-width="${widths[k]}" data-give="${gives[k]}"${floors[k] ? ` data-floor="${floors[k]}"` : ''}${wants[k]! > widths[k]! ? ` data-want="${wants[k]}"` : ''} title="${escapeHtml(c)}"><span class="rp-cut">${escapeHtml(c)}</span><span class="rp-resize" role="separator" aria-orientation="vertical" aria-label="${escapeHtml(`Width of ${c}`)}" aria-valuemin="${GRID_DRAG_MIN}" aria-valuemax="1600" aria-valuenow="${widths[k]}" tabindex="0"></span></th>`).join('')
  let first = true
  const heads = new Map((extras.sections ?? []).map((h) => [h.at, h.html]))
  const body = rows.map((r, i) => `${heads.has(i) ? `<tr class="rp-section"><th scope="rowgroup" colspan="${columns.length}" tabindex="-1"><div class="rp-section-head">${heads.get(i)}</div></th></tr>` : ''}<tr>${columns.map((_c, k) => {
    const cell = r[k] ?? { html: '', text: '' }
    const focus = first ? '0' : '-1'
    first = false
    // A cell that draws reads from its left as a picture does, whatever its value says.
    const tone = [cell.tone ? `rp-tone-${cell.tone}` : cell.blank && !cell.text ? 'rp-blank' : '', cell.drawn ? 'rp-drawn' : '', wrapping(k) || (k === 0 && extras.rowHead) ? 'rp-wrap' : ''].filter(Boolean).join(' ')
    // A cell that wraps is whole already: there is nothing for it to open.
    const said = cell.text && !wrapping(k) ? ` title="${escapeHtml(cell.text)}" aria-expanded="false"` : ''
    const tag = k === 0 && extras.rowHead ? 'th scope="row"' : 'td'
    return `<${tag}${classed(k, tone)}${said} tabindex="${focus}"><div class="rp-cut">${cell.html}</div></${tag.slice(0, 2)}>`
  }).join('')}</tr>`).join('')
  const foot = extras.totals ? `<tfoot><tr class="rp-totals">${columns.map((_c, k) => {
    const text = extras.totals![k] ?? ''
    return `<td${classed(k, wrapping(k) ? 'rp-wrap' : '')}${text ? ` title="${escapeHtml(text)}"` : ''}><div class="rp-cut">${escapeHtml(text)}</div></td>`
  }).join('')}</tr></tfoot>` : ''
  return `<div class="rp-grid-box${rows.length > GRID_ROWS_WHOLE ? ' rp-grid-long' : ''}"><table class="rp-table rp-grid${extras.kind ? ` ${extras.kind}` : ''}${groupRow ? ' rp-grid-grouped' : ''}" role="grid" aria-label="${escapeHtml(label)}" style="width:${total}px"><thead>${groupRow}<tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table></div>`
}

/** A group's heading row on the page: its words, and its bar with its number where it has one. */
function webSection(s: RowSection): { at: number; html: string } {
  const bar = s.bar ? `<span class="rp-meter rp-section-bar" aria-hidden="true"><span class="rp-meter-fill" style="width:${(s.bar.value === null ? 0 : Math.min(1, Math.max(0, s.bar.value / s.bar.max)) * 100).toFixed(1)}%"></span></span><span class="rp-section-value">${escapeHtml(s.bar.text)}</span>` : ''
  return { at: s.at, html: `<span class="rp-section-title">${escapeHtml(s.title)}</span>${bar}` }
}

/** A cell's second line under its words on the page, small and muted. */
function webNoted(cell: GridCell, note: string | null | undefined): GridCell {
  return note ? { ...cell, html: `${cell.html}<span class="rp-cell-note">${escapeHtml(note)}</span>`, text: `${cell.text} · ${note}` } : cell
}

/** A cell, marked and coloured where it was judged. */
function webCell(text: string, tone?: Tone | null, more = '', look?: CellLook | null): string {
  const names = [tone ? `rp-tone-${tone}` : '', more].filter(Boolean).join(' ')
  return `<td${names ? ` class="${names}"` : ''}>${tone ? `${webMark(tone)} ` : ''}${webLooked(escapeHtml(text), look, tone)}</td>`
}

/**
 * How a picture is painted: on the page by the theme's classes, so both
 * themes apply; in a mail by fixed colours on a white ground, in the hub's
 * face, since the picture goes as an image and no style reaches it. One
 * drawing, two paints: a mail's chart is the page's chart.
 */
interface Paint {
  axis: string
  grid: string
  ref: string
  refLabel: string
  refGround: string
  end: string
  hollow: string
  series: readonly string[]
  /** How thick a trend's lines are drawn, and how wide its dots. */
  stroke: number
  dot: number
  spark: string
  sparkEnd: (tone?: Tone | null) => string
}

const WEB_PAINT: Paint = {
  axis: 'class="rp-axis"',
  grid: 'class="rp-grid"',
  ref: 'class="rp-ref"',
  refLabel: 'class="rp-ref-label"',
  refGround: 'class="rp-ref-ground"',
  end: 'class="rp-end"',
  hollow: 'class="rp-dot-hollow"',
  series: ['var(--color-orbit)', 'var(--color-v-orange)', 'var(--color-v-green)', 'var(--color-v-purple)'],
  stroke: 2,
  dot: 2.5,
  spark: 'class="rp-spark-ink"',
  sparkEnd: (tone) => `class="rp-spark-end${tone ? ` rp-dot-${tone}` : ''}"`,
}

const MAIL_PAINT: Paint = {
  axis: `fill="${'#57606a'}" font-size="11"`,
  grid: `stroke="${'#eaeef2'}" stroke-width="1"`,
  ref: `stroke="${'#8c959f'}" stroke-width="1" stroke-dasharray="4 3"`,
  refLabel: `fill="${'#424a53'}" font-size="11"`,
  refGround: 'fill="#ffffff"',
  end: 'font-size="11" font-weight="600"',
  hollow: 'fill="#ffffff" stroke-width="1.5"',
  series: ['#0969da', '#bc4c00', '#1a7f37', '#8250df', '#1b7c83', '#bf3989', '#9a6700', '#0550ae'],
  stroke: 1.75,
  dot: 2.5,
  spark: `stroke="${'#57606a'}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"`,
  sparkEnd: (tone) => `fill="${tone === 'good' ? '#1a7f37' : tone === 'warn' ? '#9a6700' : tone === 'bad' ? '#cf222e' : '#1f2328'}"`,
}

/** A picture a mail carries: on a white ground, in the hub's face, whatever theme the reader's client wears. */
function mailSvg(w: number, h: number, body: string, ground = '#ffffff'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Geist, Helvetica, Arial, sans-serif"><rect width="${w}" height="${h}" fill="${ground}"/>${body}</svg>`
}

/** A picture in a mail as its image: `w` wide where the mail is as wide, narrower on a phone, said in words to a reader who sees no picture. */
function mailImage(src: string, w: number, h: number, alt: string, fluid = false): string {
  return `<img src="${escapeHtml(src)}" width="${w}" height="${h}" alt="${escapeHtml(alt)}" style="display:block;border:0;outline:none;${fluid ? `width:100%;max-width:${w}px;height:auto` : `width:${w}px;height:${h}px`}">`
}

/** How wide and tall a scorecard's small line stands, in pixels. */
const SPARK_W = 90
const SPARK_H = 22

/**
 * A row's trend as a small line, every row on one scale from zero or the
 * least of them: broken where a point is missing, its last point a dot in
 * that point's tone.
 */
function webSparkLine(row: ScoreRow, lo: number, hi: number): string {
  const t = row.trend ?? []
  const said = t.map((p) => `${p.label}: ${formatNumber(p.value)}`).join(', ')
  return `<svg class="rp-spark-line" width="${SPARK_W}" height="${SPARK_H}" viewBox="0 0 ${SPARK_W} ${SPARK_H}" role="img" aria-label="${escapeHtml(said)}"><title>${escapeHtml(said)}</title>${sparkLineBody(row, lo, hi, WEB_PAINT)}</svg>`
}

/** A row's trend as a small line, painted. */
function sparkLineBody(row: ScoreRow, lo: number, hi: number, paint: Paint): string {
  const t = row.trend ?? []
  const pad = 3
  const x = (i: number) => pad + (t.length <= 1 ? (SPARK_W - pad * 2) / 2 : (i / (t.length - 1)) * (SPARK_W - pad * 2))
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo || 1)) * (SPARK_H - pad * 2)
  const path = runsOf(t.map((p) => p.value)).map((run) => run.map((i, k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(t[i]!.value!).toFixed(1)}`).join('')).join('')
  const last = t.findLastIndex((p) => p.value !== null)
  const web = paint === WEB_PAINT
  const dot = last < 0 ? '' : `<circle cx="${x(last).toFixed(1)}" cy="${y(t[last]!.value!).toFixed(1)}" r="2.5" ${web ? `class="rp-spark-dot${t[last]!.tone ? ` rp-dot-${t[last]!.tone}` : ''}"` : paint.sparkEnd(t[last]!.tone)}/>`
  return `${path ? `<path d="${path}" fill="none" ${web ? 'class="rp-spark-stroke"' : paint.spark}/>` : ''}${dot}`
}

/** The indices of each run of points that hold a value, in order: a line is drawn along each and broken between them. */
function runsOf(values: readonly (number | null)[]): number[][] {
  const runs: number[][] = []
  let run: number[] = []
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length) runs.push(run)
      run = []
    } else run.push(i)
  })
  if (run.length) runs.push(run)
  return runs
}

/** How wide and tall a stat tile's small line stands, and a table cell's, in pixels. */
const STAT_SPARK_W = 120
const STAT_SPARK_H = 26
const CELL_SPARK_W = 64
const CELL_SPARK_H = 22
/** How wide a table cell's bar and split bar stand as a column opens, and the least each gives back to where the table must fit. */
const CELL_BAR_W = 120
const CELL_BAR_MIN = 80
const CELL_SPLIT_W = 140
const CELL_SPLIT_MIN = 100

/**
 * Where a small line of numbers runs inside `w` by `h`: on their own scale,
 * from the least to the most, broken where one is missing, and where its
 * last point stands. Every small line the hub draws is placed by it.
 */
export function sparkGeometry(values: readonly (number | null)[], w: number, h: number, pad = 3): { path: string; end: { x: number; y: number } } | null {
  const got = values.filter((v): v is number => v !== null)
  if (!got.length) return null
  const lo = Math.min(...got)
  const hi = Math.max(...got)
  const x = (i: number) => pad + (values.length <= 1 ? (w - pad * 2) / 2 : (i / (values.length - 1)) * (w - pad * 2))
  const y = (v: number) => pad + (hi === lo ? 0.5 : 1 - (v - lo) / (hi - lo)) * (h - pad * 2)
  const last = values.findLastIndex((v) => v !== null)
  return { path: runsOf(values).map((run) => run.map((i, k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(values[i]!).toFixed(1)}`).join('')).join(''), end: { x: x(last), y: y(values[last]!) } }
}

/** A small line on the page: its last point a dot in `tone`, said in full to a reader who hears it. */
function webSpark(values: readonly (number | null)[], w: number, h: number, said: string, tone?: Tone | null, cls = 'rp-spark-line'): string {
  const body = sparkBody(values, w, h, WEB_PAINT, tone)
  return body ? `<svg class="${cls}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(said)}"><title>${escapeHtml(said)}</title>${body}</svg>` : ''
}

/** A small line, painted: its last point a dot in `tone`. */
function sparkBody(values: readonly (number | null)[], w: number, h: number, paint: Paint, tone?: Tone | null): string {
  const drawn = sparkGeometry(values, w, h)
  if (!drawn) return ''
  return `<path d="${drawn.path}" fill="none" ${paint.spark}/><circle cx="${drawn.end.x.toFixed(1)}" cy="${drawn.end.y.toFixed(1)}" r="2.5" ${paint.sparkEnd(tone)}/>`
}

/** A small line in words: its first and last values, for a reader who sees no picture. */
function sparkSaid(name: string, values: readonly (number | null)[], say: (v: number | null) => string): string {
  const got = values.flatMap((v, i) => (v === null ? [] : [i]))
  if (!got.length) return `${name}: nothing to draw`
  const [a, z] = [values[got[0]!]!, values[got.at(-1)!]!]
  return got.length === 1 ? `${name}: ${say(a)}` : `${name}: ${say(a)} to ${say(z)} over ${values.length} points`
}

/**
 * A cell that draws, as its column says: a bar with a tick at its target, a
 * split bar of its parts, a small line, or a code chip. Its text stays its
 * plain value, which its tooltip carries and the bar is said by.
 */
function webDrawn(plan: EditionCell, values: readonly (number | null)[] | null | undefined, text: string, tone?: Tone | null, tint?: PartColor | null, tag?: string | null, look?: CellLook | null, shift?: CellShift | null): GridCell {
  const toned = { drawn: true as const, ...(tone ? { tone } : {}) }
  const words = `${tone ? `${webMark(tone)} ` : ''}${webLooked(escapeHtml(text), look, tone)}`
  switch (plan.as) {
    case 'dot':
      // A dot is a mark before words: the cell still reads, and lines up, as what it says.
      return { html: `${tint ? webDot(tint) : ''}${words}`, text, ...(tone ? { tone } : {}) }
    case 'tag':
      // A chip after the words says one more thing of the row; the cell still reads as its words, and its tooltip says both.
      // A cell too narrow cuts its words and never its chip.
      return { html: tag ? `<span class="rp-tagged">${plan.dot && tint ? webDot(tint) : ''}<span class="rp-tag-words">${words}</span>${webTag(tag)}</span>` : `${plan.dot && tint ? webDot(tint) : ''}${words}`, text: tag ? `${text} (${tag})` : text, ...(tone ? { tone } : {}) }
    case 'code': {
      // Each chip stays whole; where the column is narrow they stack, one a line, so the column never stands narrower than its widest.
      const codes = codesOf(text, plan.split)
      const widest = Math.max(0, ...codes.map(chipWidth))
      return { html: codes.map((c) => `<code class="rp-code">${escapeHtml(c)}</code>`).join(' '), text, ...(widest ? { min: widest, floor: widest } : {}), ...toned }
    }
    case 'bar': {
      const v = values?.[0] ?? null
      const share = v === null ? 0 : Math.min(1, Math.max(0, v / plan.max))
      const tick = plan.target === undefined ? '' : `<span class="rp-meter-tick" style="left:${(Math.min(1, Math.max(0, plan.target / plan.max)) * 100).toFixed(1)}%"></span>`
      return { html: `<span class="rp-meter" aria-hidden="true"><span class="rp-meter-fill${tone ? ` rp-fill-${tone}` : ''}" style="width:${(share * 100).toFixed(1)}%"></span>${tick}</span><span class="rp-meter-text">${words}</span>`, text: plan.target === undefined ? text : `${text} (target ${formatNumber(plan.target)})`, min: CELL_BAR_W + 8 + wordsWidth(text) + 18, floor: CELL_BAR_MIN + 8 + wordsWidth(text) + 18, ...toned }
    }
    case 'split': {
      const parts = (values ?? []).map((v) => Math.max(0, v ?? 0))
      const sum = parts.reduce((a, b) => a + b, 0)
      const said = plan.parts.map((name, j) => `${name}: ${formatNumber(values?.[j] ?? null)}`).join(', ')
      const segs = sum ? parts.map((v, j) => {
        if (!v) return ''
        const fill = webPartFill(plan.colors?.[j], j)
        return `<span class="rp-split-seg${fill.cls}" style="flex-grow:${v}${fill.bg}" title="${escapeHtml(`${plan.parts[j]}: ${formatNumber(v)}`)}"></span>`
      }).join('') : ''
      return { html: `<span class="rp-split" role="img" aria-label="${escapeHtml(said)}">${segs}</span>${text ? `<span class="rp-meter-text">${words}</span>` : ''}`, text: text ? `${text} (${said})` : said, min: CELL_SPLIT_W + 18 + (text ? 8 + wordsWidth(text) : 0), floor: CELL_SPLIT_MIN + 18 + (text ? 8 + wordsWidth(text) : 0), ...toned }
    }
    case 'spark':
      return { html: webSpark(values ?? [], CELL_SPARK_W, CELL_SPARK_H, text, tone), text, min: CELL_SPARK_W + 20, floor: CELL_SPARK_W + 18, ...toned }
    case 'change':
      // What it was is muted; what it is stands bold, marked in its tone where it moved the way that is better or worse.
      return shift ? { html: `<span class="rp-was">${escapeHtml(shift.was)}</span> <span class="rp-arrow" aria-hidden="true">→</span><span class="sr-only"> to </span> <span class="rp-now${shift.tone ? ` rp-ink-${shift.tone}` : ''}">${shift.tone ? `${webMark(shift.tone)} ` : ''}${escapeHtml(shift.now)}</span>`, text, min: wordsWidth(text) + 40, floor: wordsWidth(text) + 30, drawn: true } : textCell(text)
  }
}

/** A table's or a scorecard's cell: drawn where its column draws, else its plain value; its note under it. */
export function tableCell(text: string, tone: Tone | null | undefined, plan: EditionCell | null | undefined, values: readonly (number | null)[] | null | undefined, tint?: PartColor | null, tag?: string | null, look?: CellLook | null, note?: string | null, shift?: CellShift | null): GridCell {
  return webNoted(plan ? webDrawn(plan, values, text, tone, tint, tag, look, shift) : textCell(text, tone, look), note)
}

/** A small chip of a row's words beside a cell's own. */
function webTag(tag: string): string {
  return `<span class="rp-tag">${escapeHtml(tag)}</span>`
}

/** The codes a cell's value holds: each piece between its `split`, trimmed, or the whole value as one. */
export function codesOf(text: string, split: string | undefined): string[] {
  return (split ? text.split(split) : [text]).map((c) => c.trim()).filter(Boolean)
}

/** A small square before a cell's words in a colour its row named: a tone's own mark, so a tone is never colour alone, else a square of the palette. */
function webDot(tint: PartColor): string {
  const part = partOf(tint, 0)
  if (part.tone) return `${webMark(part.tone)} `
  const fill = webPartFill(tint, 0)
  return `<span class="rp-dot${fill.cls}"${fill.bg ? ` style="${fill.bg.slice(1)}"` : ''} aria-hidden="true"></span>`
}

/** The key under a table or a scorecard whose cells split, naming each part, once a split column; the column's name leads where several split. */
function webCellKeys(plans: readonly (EditionCell | null)[] | undefined, columns: readonly string[]): string {
  const splits = (plans ?? []).flatMap((p, k) => (p?.as === 'split' ? [{ p, k }] : []))
  return splits.map(({ p, k }) => {
    if (p.as !== 'split') return ''
    const key = p.parts.map((name, j) => {
      const part = partOf(p.colors?.[j], j)
      const fill = webPartFill(p.colors?.[j], j)
      return `<span class="rp-legend-item">${part.tone ? webMark(part.tone) : `<span class="rp-key${fill.cls}"${fill.bg ? ` style="${fill.bg.slice(1)}"` : ''}></span>`}${escapeHtml(name)}</span>`
    }).join(' ')
    return `<p class="rp-note rp-legend">${splits.length > 1 ? `${escapeHtml(columns[k] ?? '')}: ` : ''}${key}</p>`
  }).join('')
}

/** A row's mark as a word in a pill: the mark's shape and the word its layout gave the tone, else the mark's own name. */
function webPill(tone: Tone | null, names: Partial<Record<Tone, string>>): string {
  return tone ? `<span class="rp-pill rp-tone-${tone}"><span aria-hidden="true">${MARK[tone].shape}</span> ${escapeHtml(names[tone] ?? MARK[tone].name)}</span>` : ''
}

function webScorecard(b: Extract<EditionBlock, { kind: 'scorecard' }>): string {
  const bars = barShares(b.rows)
  const values = b.rows.flatMap((r) => (r.trend ?? []).map((t) => t.value)).filter((v): v is number => v !== null)
  const lo = Math.min(0, ...values)
  const hi = Math.max(0, ...values) || 1
  const width = b.trend ? (b.line ? SPARK_W : Math.max(0, ...b.rows.map((r) => (r.trend ?? []).length)) * 9) + 18 : 0
  // A scorecard is a table whose first column names each row: it fits its box the same way, and its trend and mark are drawn cells that keep their width.
  const rows = b.rows.map((r): GridCell[] => {
    const label: GridCell = webNoted({ html: `${r.tone && !b.mark ? `${webMark(r.tone)} ` : ''}${escapeHtml(r.label)}${r.tag ? ` ${webTag(r.tag)}` : ''}`, text: r.tag ? `${r.label} (${r.tag})` : r.label }, r.note)
    const cells = r.cells.map((c, k) => tableCell(c.text, c.tone, b.cells?.[k], c.values, c.tint, c.tag, c.look, c.note, c.shift))
    const said = bars(r).map((t) => `${t.label}: ${formatNumber(t.value)}`).join(', ')
    const trend: GridCell[] = !b.trend ? [] : [{ html: b.line ? webSparkLine(r, lo, hi) : `<span class="rp-spark" role="img" aria-label="${escapeHtml(said)}">${bars(r).map((t) => `<span class="rp-spark-bar${t.tone ? ` rp-fill-${t.tone}` : ''}" style="height:${Math.max(t.value === null ? 0 : 8, Math.round(t.share * 100))}%" title="${escapeHtml(`${t.label}: ${formatNumber(t.value)}`)}"></span>`).join('')}</span>`, text: said, drawn: true, min: width, floor: width }]
    const name = r.tone && b.mark ? (b.mark.names[r.tone] ?? MARK[r.tone].name) : ''
    const mark: GridCell[] = !b.mark ? [] : [{ html: b.mark ? webPill(r.tone, b.mark.names) : '', text: name, drawn: true, min: wordsWidth(name) + 44, floor: wordsWidth(name) + 44 }]
    return [label, ...cells, ...trend, ...mark]
  })
  const columns = [b.label, ...b.columns, ...(b.trend ? [b.trend] : []), ...(b.mark ? [b.mark.title] : [])]
  // A row's name wraps rather than cut: it is what the row is.
  const wraps = [true, ...b.columns.map((_c, k) => b.wraps?.[k] ?? false), ...(b.trend ? [false] : []), ...(b.mark ? [false] : [])]
  return `${webGrid(columns, rows, b.title ?? b.label, { wraps, rowHead: true, kind: 'rp-score', ...(b.sections ? { sections: b.sections.map(webSection) } : {}) })}${webCellKeys(b.cells, b.columns)}${b.total > b.rows.length ? `<p class="rp-note">${b.rows.length} of ${b.total.toLocaleString('en-US')} rows</p>` : ''}`
}

/** The small icon a download wears: an arrow into a tray, in the text's colour. */
const DOWNLOAD_ICON = '<svg class="rp-download-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 2v8m0 0L5 7m3 3 3-3M3 12.5h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'

/** A table's title with its download beside it, at the right. */
function webTableHead(title: string | undefined, download: string | null): string {
  if (!download) return webTitle(title)
  const what = title ? `every row of ${title}` : 'every row of this table'
  return `<div class="rp-table-head">${webTitle(title)}<a class="rp-download" href="${escapeHtml(download)}" download title="${escapeHtml(`Download ${what} this edition kept, as an Excel workbook`)}">${DOWNLOAD_ICON}Download as Excel</a></div>`
}

function webBlock(b: EditionBlock, at: number, zone: string | undefined, icons: Record<string, EditionIcon>, download: string | null = null, width?: number): string {
  // Each block names its place and its kind, so a page can anchor to a heading, act on a block, and keep a picture whole on a printed page.
  const section = `<section class="rp-block" data-block="${at}" data-kind="${b.kind}">`
  switch (b.kind) {
    case 'heading':
      return `<h${b.level + 1} class="rp-h${b.level + 1}" id="rp-b${at}" data-block="${at}">${escapeHtml(b.text)}</h${b.level + 1}>`
    case 'text':
      return `<div class="rp-text" data-block="${at}">${prose(b.text, WEB_PROSE, true)}</div>`
    case 'stats':
      return `${section}${webTitle(b.title)}<div class="rp-stats" data-n="${b.items.length}">${b.items.map(webStat).join('')}</div>${webGap(b.gap)}</section>`
    case 'narrative':
      return `${section}${webTitle(b.title)}${b.text ? `<div class="rp-prose${b.lead ? ' rp-lead' : ''}">${prose(b.text, WEB_PROSE)}</div>` : ''}${webGap(b.gap)}</section>`
    case 'table':
      return `${section}${webTableHead(b.title, download)}${b.columns.length ? `${webGrid(b.columns, b.rows.map((r, i) => r.map((c, k) => { const links = b.links?.[i]?.[k]; return links ? { html: links.map((l) => webLink(l, icons)).join(' '), text: links.map((l) => l.label).join(', ') } : { ...tableCell(c, b.tones?.[i]?.[k], b.cells?.[k], b.drawn?.[i]?.[k], b.tints?.[i]?.[k], b.tags?.[i]?.[k], b.looks?.[i]?.[k], b.notes?.[i]?.[k], b.shifts?.[i]?.[k]), ...(b.dashes?.[k] && !c ? { blank: true } : {}) } })), b.title ?? 'Table', { ...(b.groups ? { groups: b.groups } : {}), ...(b.totals ? { totals: b.totals.cells } : {}), ...(b.wraps ? { wraps: b.wraps } : {}), ...(b.sections ? { sections: b.sections.map(webSection) } : {}) })}${webCellKeys(b.cells, b.columns)}${emptyOf(b) ? `<p class="rp-note">${emptyOf(b)}</p>` : ''}${b.total > b.rows.length ? `<p class="rp-note">${b.rows.length} of ${b.total.toLocaleString('en-US')} rows</p>` : ''}` : ''}${webGap(b.gap)}</section>`
    case 'scorecard':
      return `${section}${webTitle(b.title)}${b.rows.length ? webScorecard(b) : ''}${webGap(b.gap)}</section>`
    case 'chart':
      return `${section}${webTitle(b.title)}${b.series.length ? webChart({ ...b, series: seriesSaid(b.series, zone) }, width) : ''}${webGap(b.gap)}</section>`
    case 'flow':
      return `${section}${webTitle(b.title)}${b.links.length ? webFlow(b) : ''}${webGap(b.gap)}${b.below ? `<p class="rp-note">${b.below === 1 ? 'One row flows' : `${b.below.toLocaleString('en-US')} rows flow`} less than nothing and ${b.below === 1 ? 'is' : 'are'} not drawn.</p>` : ''}</section>`
  }
}

/** What a table with no rows says under its headers; nothing where it has rows, or a gap says why it has none. */
function emptyOf(b: { rows: readonly unknown[]; gap?: string }): string {
  return !b.rows.length && !b.gap ? 'No rows this edition.' : ''
}

/** The series' colours, by token, in the order a chart's lines take them. */
const SERIES = ['var(--color-orbit)', 'var(--color-v-orange)', 'var(--color-v-green)', 'var(--color-v-purple)']

/** The colours of a stacked chart's parts, by token, in order: the series colours a flow's bands take too. */
const STACK = FLOW_COLOURS

/** How a series of bars of several columns is coloured: a tone, plain, or the palette's colour at its place, which a hue names and is else the series' own. */
function partOf(color: PartColor | undefined, at: number): { tone: Tone | null; plain: boolean; series: number } {
  const tone = color === 'good' ? 'good' : color === 'watch' ? 'warn' : color === 'bad' ? 'bad' : null
  const hue = (HUES as readonly string[]).indexOf(color ?? '')
  return { tone, plain: color === 'plain', series: hue >= 0 ? hue : at }
}

/** A part's fill on the page: a tone's or plain's class, else its place in the palette. */
function webPartFill(color: PartColor | undefined, at: number): { cls: string; bg: string } {
  const p = partOf(color, at)
  return p.tone ? { cls: ` rp-fill-${p.tone}`, bg: '' } : p.plain ? { cls: ' rp-fill-plain', bg: '' } : { cls: '', bg: `;background:${STACK[p.series % STACK.length]}` }
}

/** Each row of bars of several columns, its values by series, none below zero. */
function barRows(b: Chart): { label: string; values: number[] }[] {
  return b.series[0]!.points.map((p, i) => ({ label: p.label, values: b.series.map((s) => Math.max(0, s.points[i]?.value ?? 0)) }))
}

/** The series a key names: those with a value above zero in some row the chart draws. */
function keyed(rows: readonly { values: number[] }[], count: number): number[] {
  return Array.from({ length: count }, (_v, k) => k).filter((k) => rows.some((r) => r.values[k]! > 0))
}

/** The key under bars of several columns on the page, naming each series drawn. */
function webKey(b: Chart, shown: readonly number[]): string {
  const key = shown.map((k) => {
    const p = partOf(b.colors?.[k], k)
    const fill = webPartFill(b.colors?.[k], k)
    return `<span class="rp-legend-item">${p.tone ? webMark(p.tone) : `<span class="rp-key${fill.cls}"${fill.bg ? ` style="${fill.bg.slice(1)}"` : ''}></span>`}${escapeHtml(b.series[k]!.name)}${b.amounts ? ` <b class="rp-key-amount">${escapeHtml(amountOf(b.amounts[k] ?? null, b))}</b>` : ''}</span>`
  }).join(b.amounts ? '<span class="rp-key-sep" aria-hidden="true">·</span>' : ' ')
  return `<p class="rp-note rp-legend">${key}</p>`
}

/**
 * A bar row's label on the page. Where the chart's rows carry chips, each
 * stands before its row's words and never cuts; the words cut with an
 * ellipsis when the row is narrow, and are whole in the label's title.
 */
function webBarLabel(b: Chart, i: number, label: string, mark = ''): string {
  if (!b.tags) return `<div class="rp-bar-label">${mark}${escapeHtml(label)}</div>`
  const tag = b.tags[i]
  return `<div class="rp-bar-label rp-bar-tagged"${label ? ` title="${escapeHtml(tag ? `${tag}: ${label}` : label)}"` : ''}>${tag && label ? `<span class="rp-tag">${escapeHtml(tag)}</span>` : ''}<span class="rp-bar-words">${mark}${escapeHtml(label)}</span></div>`
}

/** Bars a series each, side by side under each row's label written once, every bar on the scale of the largest, each with its own amount. */
function webGrouped(b: Chart): string {
  const rows = barRows(b)
  const shown = keyed(rows, b.series.length)
  const top = Math.max(0, ...rows.flatMap((r) => r.values)) || 1
  const drawn = rows.map((r, i) => {
    const bars = shown.map((k, n) => {
      const fill = webPartFill(b.colors?.[k], k)
      const value = b.series[k]!.points[i]?.value ?? null
      return `<div class="rp-bar-row">${webBarLabel(b, i, n ? '' : r.label)}<div class="rp-bar-track"><div class="rp-bar${fill.cls}" style="width:${((r.values[k]! / top) * 100).toFixed(1)}%${fill.bg}" role="img" aria-label="${escapeHtml(`${r.label}, ${b.series[k]!.name}: ${amountOf(value, b)}`)}"></div></div><div class="rp-bar-value">${escapeHtml(amountOf(value, b))}</div></div>`
    })
    return `<div class="rp-bar-group">${bars.join('')}</div>`
  })
  return `<div class="rp-bars">${drawn.join('')}</div>${shown.length ? webKey(b, shown) : ''}`
}

/** Bars whose parts lie end to end, every row on the scale of the largest row's whole, with a key naming each part. */
function webStacked(b: Chart): string {
  const parts = b.series
  const rows = barRows(b)
  const top = Math.max(0, ...rows.map((r) => r.values.reduce((a, v) => a + v, 0))) || 1
  const drawn = rows.map((r, i) => {
    const sum = r.values.reduce((a, v) => a + v, 0)
    const segs = r.values.map((v, k) => {
      if (!v) return ''
      const fill = webPartFill(b.colors?.[k], k)
      return `<span class="rp-seg${fill.cls}" style="width:${((v / (sum || 1)) * 100).toFixed(2)}%${fill.bg}" title="${escapeHtml(`${parts[k]!.name}: ${amountOf(v, b)}`)}"></span>`
    }).join('')
    const said = b.notes?.[i] ?? amountOf(sum, b)
    return `<div class="rp-bar-row">${webBarLabel(b, i, r.label)}<div class="rp-bar-track"><div class="rp-stack" style="width:${((sum / top) * 100).toFixed(1)}%" role="img" aria-label="${escapeHtml(`${r.label}: ${parts.map((s, k) => `${s.name} ${amountOf(r.values[k]!, b)}`).join(', ')}`)}">${segs}</div></div><div class="rp-bar-value">${escapeHtml(said)}</div></div>`
  })
  const shown = keyed(rows, parts.length)
  return `<div class="rp-bars">${drawn.join('')}</div>${shown.length ? webKey(b, shown) : ''}`
}

/** How wide a chart is drawn where the page does not say, in the picture's units. */
const CHART_W = 640
/** The narrowest a chart is drawn, and the width under which a trend names its lines in a key under it rather than at their ends. */
const CHART_LEAST = 280
const TREND_NARROW = 480

/** The width a chart is drawn at: the page's, where it says, never under the least. */
const chartWidth = (width: number | undefined) => (width ? Math.max(CHART_LEAST, Math.round(width)) : CHART_W)

function webChart(b: Chart, width?: number): string {
  if (b.type === 'trend') return webTrend(b, chartWidth(width))
  if (b.columns) return webColumns(b, chartWidth(width))
  if (b.stacked) return webStacked(b)
  if (b.grouped) return webGrouped(b)
  const points = b.series[0]!.points
  const max = Math.max(0, ...points.flatMap((p) => [p.value ?? 0, p.was ?? 0]).map(Math.abs)) || 1
  const rows = points.map((p) => {
    const w = (Math.abs(p.value ?? 0) / max) * 100
    const was = b.type === 'delta' && p.was !== undefined && p.was !== null ? (Math.abs(p.was) / max) * 100 : null
    const change = b.type === 'delta' ? changeOf({ value: p.value, was: p.was ?? null, ...(b.format ? { format: b.format } : {}) }) : null
    const said = b.notes?.[points.indexOf(p)] ?? amountOf(p.value, b)
    const tint = b.tints?.[points.indexOf(p)]
    const fill = tint ? webPartFill(tint, 0) : { cls: '', bg: '' }
    const toneMark = tint ? partOf(tint, 0).tone : null
    return `<div class="rp-bar-row">${webBarLabel(b, points.indexOf(p), p.label, toneMark ? `${webMark(toneMark)} ` : '')}<div class="rp-bar-track">${was !== null ? `<div class="rp-bar-was" style="width:${was.toFixed(1)}%"></div>` : ''}<div class="rp-bar${fill.cls}" style="width:${w.toFixed(1)}%${fill.bg}"></div></div><div class="rp-bar-value">${escapeHtml(said)}${change ? ` <span class="rp-change rp-flat">${escapeHtml(change.text)}</span>` : ''}</div></div>`
  })
  const key = b.type === 'delta' ? `<p class="rp-note rp-legend"><span class="rp-key rp-key-now"></span>${escapeHtml(b.series[0]!.name)} now <span class="rp-key rp-key-was"></span>in the edition before</p>` : ''
  return `<div class="rp-bars">${rows.join('')}</div>${key}`
}

/** A step between gridlines that reads as a round number: 1, 2, 2.5, or 5 of a power of ten, at least `raw`. */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1
  const power = 10 ** Math.floor(Math.log10(raw))
  return [1, 2, 2.5, 5, 10].map((m) => m * power).find((v) => v >= raw - 1e-9)!
}

/**
 * The axis a trend is drawn on. With none of `max`, `min`, or full axes asked,
 * as `rangeOf` gives it. Else from `min`, or zero where no value is below it,
 * to `max`, or a round number over the largest, in four even steps.
 */
function trendAxis(values: readonly number[], b: Pick<Chart, 'max' | 'min' | 'axes'>): { lo: number; hi: number; ticks: number[] } {
  if (b.max === undefined && b.min === undefined && !b.axes) {
    const { lo, hi } = rangeOf(values)
    return { lo, hi, ticks: [lo, hi] }
  }
  const least = Math.min(...values)
  let lo = b.min ?? (least >= 0 ? 0 : rangeOf(values).lo)
  let hi = b.max ?? Math.max(...values)
  if (b.max === undefined) {
    const step = niceStep((hi - lo) / 4)
    if (b.min === undefined) lo = Math.floor(lo / step) * step
    hi = lo + step * Math.max(1, Math.ceil((hi - lo) / step - 1e-9))
  }
  if (hi <= lo) hi = lo + 1
  return { lo, hi, ticks: [0, 1, 2, 3, 4].map((i) => lo + ((hi - lo) * i) / 4) }
}

/** The points of a trend labelled along the bottom: all of up to seven, else seven spread evenly, the first and the last among them. */
export function labelledPoints(n: number, most = 7): number[] {
  if (n <= most) return Array.from({ length: n }, (_v, i) => i)
  // An even step, so no two labels stand closer than it: the last point takes the place of the one before it where they would meet.
  const step = Math.ceil((n - 1) / (most - 1))
  const at = Array.from({ length: Math.floor((n - 1) / step) + 1 }, (_v, i) => i * step)
  if (at.at(-1) !== n - 1) at.splice(n - 1 - at.at(-1)! < step ? -1 : at.length, 1, n - 1)
  return at
}

/** About how wide one character of a trend's end label stands, in the picture's units. */
const END_CHAR = 6.4
/** The least room between two end labels, so none lies over another. */
const END_GAP = 13

/** Where each line's end label stands: by its last point, moved apart where two would meet, and kept inside the picture. */
export function endLabelsAt(wanted: readonly number[], top: number, bottom: number): number[] {
  const order = wanted.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y || a.i - b.i)
  for (let k = 0; k < order.length; k++) order[k]!.y = Math.max(order[k]!.y, k ? order[k - 1]!.y + END_GAP : top)
  // A stack pushed past the bottom moves back up as one.
  const over = order.length ? order[order.length - 1]!.y - bottom : 0
  if (over > 0) for (let k = order.length - 1; k >= 0; k--) order[k]!.y = Math.max(top, k === order.length - 1 ? order[k]!.y - over : Math.min(order[k]!.y, order[k + 1]!.y - END_GAP))
  const out = wanted.map(() => 0)
  for (const o of order) out[o.i] = o.y
  return out
}

/** The least room left of a chart's plot for the values along its axis. */
const AXIS_LEAST = 48
/** About how wide a character of an axis label stands, in the picture's units, a little over the face's own: a narrow mark, a digit, and anything else. */
const AXIS_NARROW = 3.4
const AXIS_DIGIT = 7
const AXIS_WIDE = 7.6

/** The room left of a chart's plot: its widest value along the axis, set right of its gridline's start, never under the least. */
export function axisGutter(labels: readonly string[]): number {
  const width = (words: string) => [...words].reduce((w, c) => w + (/[.,:;'\s]/.test(c) ? AXIS_NARROW : /\d/.test(c) ? AXIS_DIGIT : AXIS_WIDE), 0)
  return Math.max(AXIS_LEAST, Math.ceil(Math.max(0, ...labels.map(width)) + 12))
}

type TrendOf = Pick<Chart, 'series' | 'x' | 'format' | 'max' | 'min' | 'axes' | 'ends' | 'lines' | 'dashed'>

function webTrend(b: TrendOf, W = CHART_W): string {
  const drawn = trendPicture(b, W, 200, WEB_PAINT)
  if (!drawn) return '<p class="rp-gap">nothing to draw</p>'
  const { dashed } = b
  // A key of lines where one is dashed, so each key draws as its line does; else the squares every chart's key wears.
  const keyOf = (si: number) => (dashed?.length ? `<svg class="rp-key-line" width="18" height="10" viewBox="0 0 18 10" aria-hidden="true"><line x1="1" x2="17" y1="5" y2="5" stroke="${SERIES[si % SERIES.length]}" stroke-width="2"${dashed.includes(si) ? ' stroke-dasharray="4 3"' : ''}/></svg>` : `<span class="rp-key" style="background:${SERIES[si % SERIES.length]}"></span>`)
  const legend = drawn.key ? `<p class="rp-note rp-legend">${drawn.key.map((words, si) => `<span class="rp-legend-item">${keyOf(si)}${escapeHtml(words)}${dashed?.includes(si) ? '<span class="sr-only"> (dashed)</span>' : ''}</span>`).join(' ')}</p>` : ''
  return `<svg class="rp-chart" viewBox="0 0 ${W} 200"${W === CHART_W ? '' : ` width="${W}" height="200"`} role="img" aria-label="${escapeHtml(drawn.label)}">${drawn.body}</svg>${legend}`
}

/**
 * A trend's picture, `W` by `H`, painted: its axis, each series' line and
 * dots, its dashed lines, and its lines' names at their ends where asked.
 * `key` is the words of the key under it, a series each, where it names them
 * there; `label` says it all to a reader who hears it. Null where it holds
 * nothing to draw.
 */
function trendPicture({ series, x, format, max, min, axes, ends: asked, lines: marked, dashed }: TrendOf, W: number, H: number, paint: Paint): { body: string; key: string[] | null; label: string } | null {
  const amount = (v: number | null) => amountOf(v, { format })
  const SERIES = paint.series
  // Where end labels would eat a narrow plot, the lines are named, with their last values, in the key under it.
  const keyed = !!asked && W < TREND_NARROW
  const ends = asked && !keyed
  const values = series.flatMap((s) => s.points.map((p) => p.value)).filter((v): v is number => v !== null)
  if (!values.length) return null
  const lastOf = (s: ChartSeries) => s.points.findLastIndex((p) => p.value !== null)
  const endWords = asked ? series.map((s) => { const at = lastOf(s); return at < 0 ? s.name : `${s.name} ${amount(s.points[at]!.value)}` }) : []
  const { lo, hi, ticks } = trendAxis([...values, ...acrossAt(marked)], { max, min, axes })
  // Drawn again with a band of rows above the plot while a dashed line's words find no free place in it.
  let rows = 0
  for (;;) {
    const drawn = trendAt(rows)
    if (drawn.rows <= rows) return drawn
    rows = drawn.rows
  }
  function trendAt(band: number): { body: string; key: string[] | null; label: string; rows: number } {
  const pad = { l: axisGutter(ticks.map(amount)), r: ends ? Math.max(12, Math.ceil(Math.max(...endWords.map((w) => w.length)) * END_CHAR) + 14) : 12, t: 12 + band * LABEL_ROW, b: 28 }
  const n = Math.max(...series.map((s) => s.points.length))
  const px = (i: number) => pad.l + (n <= 1 ? (W - pad.l - pad.r) / 2 : (i / (n - 1)) * (W - pad.l - pad.r))
  // A value past a fixed end of the axis stands at that end.
  const py = (v: number) => pad.t + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (H - pad.t - pad.b)
  const lines = series.map((s, si) => {
    // A missing point breaks the line: nothing is drawn across what was not read.
    const d = runsOf(s.points.map((p) => p.value)).map((run) => run.map((i, k) => `${k ? 'L' : 'M'}${px(i).toFixed(1)},${py(s.points[i]!.value!).toFixed(1)}`).join('')).join('')
    const dash = dashed?.includes(si)
    // A dashed series is a reference to read against, such as a year before: its points are hollow, so the solid line leads.
    const dots = s.points.map((p, i) => (p.value === null ? '' : `<circle cx="${px(i).toFixed(1)}" cy="${py(p.value).toFixed(1)}" r="${paint.dot}" ${dash ? `${paint.hollow} stroke="${SERIES[si % SERIES.length]}"` : `fill="${SERIES[si % SERIES.length]}"`}><title>${escapeHtml(`${p.label}: ${amount(p.value)}`)}</title></circle>`)).join('')
    return `${d ? `<path d="${d}" fill="none" stroke="${SERIES[si % SERIES.length]}" stroke-width="${paint.stroke}" stroke-linejoin="round"${dash ? ' stroke-dasharray="6 4"' : ''}/>` : ''}${dots}`
  })
  const first = series[0]!.points
  // As many labels along the bottom as stand side by side at the longest one's width, seven at most.
  const fits = Math.max(2, Math.floor((W - pad.l - pad.r) / (Math.max(...first.map((p) => p.label.length)) * END_CHAR + 12)))
  const along = axes ? labelledPoints(n, Math.min(7, fits)).filter((i) => first[i]) : [0, n - 1].filter((i, k, all) => all.indexOf(i) === k && first[i])
  const labels = along.map((i) => `<text x="${px(i).toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}" ${paint.axis}>${escapeHtml(first[i]!.label)}</text>`)
  const grid = ticks.map((v) => `<text x="${pad.l - 6}" y="${(py(v) + 4).toFixed(1)}" text-anchor="end" ${paint.axis}>${escapeHtml(amount(v))}</text><line x1="${pad.l}" x2="${W - pad.r}" y1="${py(v).toFixed(1)}" y2="${py(v).toFixed(1)}" ${paint.grid}/>`)
  // What a dashed line's words may not cover: every series' line, its points, and the names at its end.
  const marks: { segments: [number, number, number, number][]; boxes: Box[] } = { segments: [], boxes: [] }
  series.forEach((s) => {
    for (const run of runsOf(s.points.map((p) => p.value))) {
      run.forEach((i, k) => {
        const [x, y] = [px(i), py(s.points[i]!.value!)]
        marks.boxes.push({ x0: x - paint.dot - 1, y0: y - paint.dot - 1, x1: x + paint.dot + 1, y1: y + paint.dot + 1 })
        if (k) marks.segments.push([px(run[k - 1]!), py(s.points[run[k - 1]!]!.value!), x, y])
      })
    }
  })
  const named = ends ? (() => {
    const at = series.map(lastOf)
    const ys = endLabelsAt(series.map((s, si) => (at[si]! < 0 ? pad.t : py(s.points[at[si]!]!.value!) + 4)), pad.t + 8, H - pad.b)
    series.forEach((_s, si) => { if (at[si]! >= 0) marks.boxes.push({ x0: px(at[si]!) + 6, y0: ys[si]! - 10, x1: px(at[si]!) + 6 + endWords[si]!.length * END_CHAR, y1: ys[si]! + 3 }) })
    return series.map((s, si) => (at[si]! < 0 ? '' : `<text x="${(px(at[si]!) + 6).toFixed(1)}" y="${ys[si]!.toFixed(1)}" ${paint.end} fill="${SERIES[si % SERIES.length]}">${escapeHtml(endWords[si]!)}</text>`)).join('')
  })() : ''
  const key = ((series.length > 1 || dashed?.length) && !ends) || keyed ? series.map((s, si) => (keyed ? endWords[si]! : s.name)) : null
  // Each series by its first and last values, so a reader who sees no picture still reads where it went.
  const runs = series.map((s, si) => {
    const got = s.points.flatMap((p, i) => (p.value === null ? [] : [i]))
    const name = `${s.name}${dashed?.includes(si) ? ' (dashed)' : ''}`
    if (!got.length) return `${name}: not read`
    const [a, z] = [s.points[got[0]!]!, s.points[got.at(-1)!]!]
    return got.length === 1 ? `${name}: ${amount(a.value)} on ${a.label}` : `${name}: ${amount(a.value)} on ${a.label} to ${amount(z.value)} on ${z.label}`
  })
  const label = `${runs.join('; ')}, by ${x}${linesSaid(marked, series[0]!.points, amount)}`
  const across = webLines(marked, { px, py, left: pad.l, right: W - pad.r, top: pad.t, bottom: H - pad.b, width: W }, amount, marks, paint)
  return { body: `${grid.join('')}${lines.join('')}${across.svg}${labels.join('')}${named}`, key, label, rows: across.rows }
  }
}

/** The values a chart's lines across stand at, which its axis reaches to. */
function acrossAt(lines: readonly EditionLine[] | undefined): number[] {
  return (lines ?? []).flatMap((l) => ('y' in l ? [l.y] : []))
}

/** A chart's dashed lines in words, after what it draws: each line across by its label and value, and each line at a point by the point and its label. */
function linesSaid(lines: readonly EditionLine[] | undefined, points: readonly ChartPoint[], amount: (v: number | null) => string): string {
  if (!lines?.length) return ''
  return `. ${lines.map((l) => ('y' in l ? `${l.label ? `${l.label} ` : 'A line '}at ${amount(l.y)}` : `${points[l.at]?.label ?? ''}: ${l.label}`)).join('. ')}`
}

/**
 * A chart's dashed lines on its picture, across at a value or upright at a
 * point, each with its words where they cover no series, no point, and no
 * other words (`placeLabels`): along the line on either side, else in the
 * band of `rows` above the plot, where a line across says its value first.
 * Every word stands on a ground of the page (`refLabel`), so the dashed
 * lines under it never hide it.
 */
function webLines(lines: readonly EditionLine[] | undefined, at: { px: (i: number) => number; py: (v: number) => number; left: number; right: number; top: number; bottom: number; width: number }, amount: (v: number | null) => string, marks: Marks, paint: Paint = WEB_PAINT): { svg: string; rows: number } {
  const all = lines ?? []
  const wordsOf = (l: EditionLine) => ('y' in l ? l.label ?? amount(l.y) : l.label)
  const outsideOf = (l: EditionLine) => ('y' in l && l.label ? `${amount(l.y)} ${l.label}` : wordsOf(l))
  const asks = all.map((l): LabelAsk => {
    if ('y' in l) return { across: at.py(l.y), width: refWidth(wordsOf(l)), outside: refWidth(outsideOf(l)) }
    const x = at.px(l.at)
    return { upright: x, width: refWidth(l.label), late: x > at.right - (at.right - at.left) * 0.3 }
  })
  const { places, rows } = placeLabels(asks, at, marks)
  const svg = all.map((l, i) => {
    const p = places[i]!
    const words = p.inside ? wordsOf(l) : outsideOf(l)
    const label = refLabel(words, p.x, p.inside ? p.y : bandBaseline(p.row), p.anchor, paint)
    if ('y' in l) {
      const y = at.py(l.y).toFixed(1)
      return `<line x1="${at.left}" x2="${at.right}" y1="${y}" y2="${y}" ${paint.ref}/>${label}`
    }
    const x = at.px(l.at).toFixed(1)
    return `<line x1="${x}" x2="${x}" y1="${at.top}" y2="${at.bottom}" ${paint.ref}/>${label}`
  }).join('')
  return { svg, rows }
}

/** About how wide a dashed line's words stand, per letter, in their 11px face: a little over, so the ground under them covers them whole. */
const REF_LETTER = 6.4

/** How wide a dashed line's words stand on their ground. */
function refWidth(words: string): number {
  return Math.round(words.length * REF_LETTER) + 4
}

/**
 * A dashed line's words on a ground of the page, so a line or a mark under
 * them never hides them. The ground is a shape of its own, never a stroke on
 * the words: a printed page keeps a stroke on words as a second copy of them
 * in its text, so a reader who copied or searched the label would find it
 * twice.
 */
function refLabel(words: string, x: number, y: number, anchor: 'start' | 'end', paint: Paint = WEB_PAINT): string {
  const b = labelBox(x, y, refWidth(words), anchor)
  return `<rect x="${b.x0.toFixed(1)}" y="${b.y0.toFixed(1)}" width="${b.x1 - b.x0}" height="${b.y1 - b.y0}" rx="2" ${paint.refGround}/><text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" ${paint.refLabel}>${escapeHtml(words)}</text>`
}

/** A part's fill in a picture: a tone's or plain's colour, else its place in the palette. */
function svgPartFill(color: PartColor | undefined, at: number): string {
  const p = partOf(color, at)
  return p.tone ? `var(--color-${p.tone === 'good' ? 'green' : p.tone === 'warn' ? 'amber' : 'red'})` : p.plain ? 'var(--color-ink-500)' : STACK[p.series % STACK.length]!
}

/** A column's outline, its top corners rounded and its foot square on the axis. */
function columnPath(x: number, top: number, w: number, foot: number, round: boolean): string {
  const r = round ? Math.min(2, w / 2, foot - top) : 0
  return `M${x.toFixed(1)},${foot.toFixed(1)}L${x.toFixed(1)},${(top + r).toFixed(1)}${r ? `Q${x.toFixed(1)},${top.toFixed(1)} ${(x + r).toFixed(1)},${top.toFixed(1)}` : ''}L${(x + w - r).toFixed(1)},${top.toFixed(1)}${r ? `Q${(x + w).toFixed(1)},${top.toFixed(1)} ${(x + w).toFixed(1)},${(top + r).toFixed(1)}` : ''}L${(x + w).toFixed(1)},${foot.toFixed(1)}Z`
}

/** The widest a column stands, in the picture's units, however few there are. */
const COLUMN_MOST = 24

/**
 * Bars stood upright over a bottom axis, one a row: one column a row, its
 * parts stacked, or a series each side by side, on an axis from zero with
 * its values along the left, the dashed lines across it, and a key under
 * columns of several parts.
 */
function webColumns(b: Chart, W = CHART_W): string {
  const amount = (v: number | null) => amountOf(v, b)
  const H = 220
  const rows = barRows(b)
  const n = rows.length
  if (!n) return '<p class="rp-gap">nothing to draw</p>'
  const several = b.series.length > 1
  const tallest = rows.map((r) => (b.grouped ? Math.max(0, ...r.values) : r.values.reduce((a, v) => a + v, 0)))
  const { lo, hi, ticks } = trendAxis([0, ...tallest, ...acrossAt(b.lines)], { ...(b.max !== undefined ? { max: b.max } : {}), min: 0, axes: 'full' })
  // Drawn again with a band of rows above the plot while a dashed line's words find no free place in it.
  let above = 0
  for (;;) {
    const drawn = columnsAt(above)
    if (drawn.rows <= above) return drawn.svg
    above = drawn.rows
  }
  function columnsAt(over: number): { svg: string; rows: number } {
  const pad = { l: axisGutter(ticks.map(amount)), r: 12, t: 12 + over * LABEL_ROW, b: 28 }
  const band = (W - pad.l - pad.r) / n
  const cx = (i: number) => pad.l + band * (i + 0.5)
  const py = (v: number) => pad.t + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (H - pad.t - pad.b)
  const foot = py(0)
  const shown = several ? keyed(rows, b.series.length) : [0]
  const fill = (k: number) => (several ? svgPartFill(b.colors?.[k], k) : SERIES[0]!)
  // What a dashed line's words may not cover: every column's part.
  const boxes: Box[] = []
  const part = (x: number, top: number, w: number, bottom: number) => boxes.push({ x0: x, y0: top, x1: x + w, y1: bottom })
  const columns = rows.map((r, i) => {
    const said = several ? `${r.label}: ${shown.map((k) => `${b.series[k]!.name} ${amount(b.series[k]!.points[i]?.value ?? null)}`).join(', ')}` : `${r.label}: ${amount(b.series[0]!.points[i]?.value ?? null)}`
    let drawn = ''
    if (b.grouped) {
      const group = Math.min(band * 0.8, shown.length * 16)
      const w = group / shown.length
      drawn = shown.map((k, m) => {
        if (!r.values[k]) return ''
        part(cx(i) - group / 2 + m * w, py(r.values[k]!), Math.max(1, w - 1), foot)
        return `<path d="${columnPath(cx(i) - group / 2 + m * w, py(r.values[k]!), Math.max(1, w - 1), foot, true)}" fill="${fill(k)}"/>`
      }).join('')
    } else {
      const w = Math.min(COLUMN_MOST, band * 0.7)
      const top = r.values.findLastIndex((v) => v > 0)
      let base = 0
      drawn = r.values.map((v, k) => {
        if (!v) return ''
        const path = columnPath(cx(i) - w / 2, py(base + v), w, py(base), k === top)
        part(cx(i) - w / 2, py(base + v), w, py(base))
        base += v
        return `<path d="${path}" fill="${fill(k)}"/>`
      }).join('')
    }
    return `<g><title>${escapeHtml(said)}</title>${drawn}</g>`
  })
  // Every nth column is labelled, the first among them, as many as fit side by side at the longest label's width.
  const room = Math.max(...rows.map((r) => r.label.length)) * END_CHAR + 10
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor((W - pad.l - pad.r) / room))))
  const along = rows.map((_r, i) => i).filter((i) => i % every === 0)
  const labels = along.map((i) => `<text x="${cx(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="rp-axis">${escapeHtml(rows[i]!.label)}</text>`)
  const grid = ticks.map((v) => `<text x="${pad.l - 6}" y="${(py(v) + 4).toFixed(1)}" text-anchor="end" class="rp-axis">${escapeHtml(amount(v))}</text><line x1="${pad.l}" x2="${W - pad.r}" y1="${py(v).toFixed(1)}" y2="${py(v).toFixed(1)}" class="rp-grid"/>`)
  const dashed = webLines(b.lines, { px: cx, py, left: pad.l, right: W - pad.r, top: pad.t, bottom: foot, width: W }, amount, { segments: [], boxes })
  const label = `${b.series.map((s) => s.name).join(', ')} by ${b.x}${linesSaid(b.lines, b.series[0]!.points, amount)}`
  return { svg: `<svg class="rp-chart" viewBox="0 0 ${W} ${H}"${W === CHART_W ? '' : ` width="${W}" height="${H}"`} role="img" aria-label="${escapeHtml(label)}">${grid.join('')}${columns.join('')}${dashed.svg}${labels.join('')}</svg>${several && shown.length ? webKey(b, shown) : ''}`, rows: dashed.rows }
  }
}

// Email -----------------------------------------------------------------------

function mailTitle(title?: string): string {
  return title ? `<h3 style="margin:20px 0 8px;font-size:16px">${escapeHtml(title)}</h3>` : ''
}

function mailGap(gap?: string): string {
  return gap ? `<p style="margin:4px 0;font-size:13px;color:${MAIL.soft};font-style:italic">${escapeHtml(gap)}</p>` : ''
}

/** A tone's mark in a mail: its shape in its colour, named in its title. */
function mailMark(tone: Tone): string {
  return `<span title="${MARK[tone].name}" style="color:${MAIL[tone]}">${MARK[tone].shape}</span>`
}

const MAIL_TD = `padding:6px 8px;border-bottom:1px solid ${MAIL.edge};font-size:13px`
const MAIL_TH = `padding:6px 8px;border-bottom:2px solid ${MAIL.edge};font-size:12px;color:${MAIL.soft}`

/** A cell of a mail's table, marked and coloured where it was judged. */
/** A link in a mail, said by the place it points into. A mail client draws no picture it was not sent, so it wears none. */
function mailLink(l: EditionLink): string {
  return followable(l.url) ? `<a href="${escapeHtml(l.url)}" style="color:${MAIL.accent}">${escapeHtml(l.label)}</a>` : escapeHtml(l.label)
}

function mailCell(text: string, tone?: Tone | null, look?: CellLook | null): string {
  return tone ? `<td style="${MAIL_TD};color:${MAIL[tone]};font-weight:600">${mailMark(tone)}&nbsp;${escapeHtml(text)}</td>` : `<td style="${MAIL_TD}${mailLook(look)}">${escapeHtml(text)}</td>`
}

/** A plain cell's look in a mail, as the cell's own style: its tone's colour and its weight. */
function mailLook(look: CellLook | null | undefined): string {
  return `${look?.ink ? `;color:${MAIL[look.ink]}` : ''}${look?.strong ? ';font-weight:700' : ''}`
}

/** The most points of a trend a mail writes a number over and a label under. */
const MAIL_TREND_LABELLED = 12
/** How tall a mail's trend stands, in pixels, where it is drawn as table cells. */
const MAIL_TREND_HEIGHT = 72
/**
 * How wide and tall a mail's trend picture is drawn, and the widest a mail
 * shows it: drawn a little narrower than it is shown, so its words stay
 * readable where a phone shrinks it to its width.
 */
const MAIL_CHART_W = 480
const MAIL_CHART_H = 200
const MAIL_CHART_SHOWN = 600

/**
 * A trend in a mail: the page's picture, painted for mail and carried as an
 * image, with its key under it in words. Where the mail can carry no more
 * pictures, each series as columns of table cells.
 */
function mailTrendPicture(b: Chart, series: readonly ChartSeries[], pictures: MailPictures): string | null {
  const drawn = trendPicture({ ...b, series: [...series] }, MAIL_CHART_W, MAIL_CHART_H, MAIL_PAINT)
  if (!drawn) return mailGap('nothing to draw')
  const h = Math.round((MAIL_CHART_H * MAIL_CHART_SHOWN) / MAIL_CHART_W)
  const src = pictures(mailSvg(MAIL_CHART_W, MAIL_CHART_H, drawn.body), MAIL_CHART_SHOWN, h)
  if (!src) return null
  const key = drawn.key ? `<p style="margin:6px 0 0;font-size:12px;color:${MAIL.soft}">${drawn.key.map((words, si) => `<span style="white-space:nowrap"><span style="display:inline-block;width:14px;height:0;border-top:2px ${b.dashed?.includes(si) ? 'dashed' : 'solid'} ${MAIL_PAINT.series[si % MAIL_PAINT.series.length]};vertical-align:middle"></span>&nbsp;${escapeHtml(words)}${b.dashed?.includes(si) ? ' (dashed)' : ''}</span>`).join(' &nbsp; ')}</p>` : ''
  return `${mailImage(src, MAIL_CHART_SHOWN, h, drawn.label, true)}${key}`
}

/** A trend in a mail as table cells: columns, one a point, over the range `rangeOf` gives, which it says when that is not from zero. */
function mailTrend(points: readonly ChartPoint[], format?: FieldFormat, axis: Pick<Chart, 'max' | 'min' | 'axes'> = {}, colour: string = MAIL.accent): string {
  const amount = (v: number | null) => amountOf(v, { format })
  const values = points.map((p) => p.value).filter((v): v is number => v !== null)
  if (!values.length) return mailGap('nothing to draw')
  const { lo, hi } = trendAxis(values, axis)
  const labelled = points.length <= MAIL_TREND_LABELLED
  const pad = points.length <= 24 ? 2 : points.length <= 60 ? 1 : 0
  const columns = points.map((p) => {
    const h = p.value === null ? 0 : Math.max(2, Math.round(((Math.min(hi, Math.max(lo, p.value)) - lo) / (hi - lo || 1)) * MAIL_TREND_HEIGHT))
    return `<td valign="bottom" align="center" title="${escapeHtml(`${p.label}: ${amount(p.value)}`)}" style="padding:0 ${pad}px;font-size:11px;color:${MAIL.soft}">${labelled ? escapeHtml(amount(p.value)) : ''}${h ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse"><tr><td height="${h}" bgcolor="${colour}" style="height:${h}px;background:${colour};font-size:0;line-height:0">&nbsp;</td></tr></table>` : ''}</td>`
  })
  const under = labelled
    ? `<tr>${points.map((p) => `<td align="center" style="padding:4px 2px 0;border-top:1px solid ${MAIL.edge};font-size:11px;color:${MAIL.soft}">${escapeHtml(p.label)}</td>`).join('')}</tr>`
    : `<tr><td colspan="${points.length}" style="padding:4px 0 0;border-top:1px solid ${MAIL.edge};font-size:11px;color:${MAIL.soft}"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td style="font-size:11px;color:${MAIL.soft}">${escapeHtml(points[0]!.label)}</td><td align="right" style="font-size:11px;color:${MAIL.soft}">${escapeHtml(points[points.length - 1]!.label)}</td></tr></table></td></tr>`
  const said = [...(labelled ? [] : [`From ${amount(Math.min(...values))} to ${amount(Math.max(...values))}.`]), ...(lo !== 0 ? [`Columns start at ${amount(lo)}.`] : [])]
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;table-layout:fixed"><tr>${columns.join('')}</tr>${under}</table>${said.length ? `<p style="margin:4px 0 0;font-size:11px;color:${MAIL.soft}">${escapeHtml(said.join(' '))}</p>` : ''}`
}

/** A bar of table cells in a mail, `width` pixels long: each piece as wide as its share, in its colour, and the rest of the bar empty. */
function mailPieces(pieces: readonly { share: number; colour: string; title?: string }[], width: number, height: number): string {
  const tds = pieces.filter((p) => p.share > 0).map((p) => { const w = Math.max(1, Math.round(p.share * width)); return `<td width="${w}" bgcolor="${p.colour}"${p.title ? ` title="${escapeHtml(p.title)}"` : ''} style="width:${w}px;height:${height}px;background:${p.colour};font-size:0;line-height:0">&nbsp;</td>` })
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="${width}" style="border-collapse:collapse;display:inline-table;vertical-align:middle;background:${MAIL.edge}"><tr>${tds.join('')}<td style="font-size:0;line-height:0">&nbsp;</td></tr></table>`
}

/** A small line in a mail: the page's, carried as an image and said in words, else as table cells where the mail can carry no more. */
function mailSparkPicture(values: readonly (number | null)[], w: number, h: number, said: string, pictures: MailPictures, tone?: Tone | null, ground?: string): string {
  const body = sparkBody(values, w, h, MAIL_PAINT, tone)
  if (!body) return ''
  const src = pictures(mailSvg(w, h, body, ground), w, h)
  return src ? mailImage(src, w, h, said) : mailSpark(values, tone)
}

/** A small line in a mail as table cells: a column a value, on their own scale from the least, the last in `tone`. */
function mailSpark(values: readonly (number | null)[], tone?: Tone | null, height = 18): string {
  const got = values.filter((v): v is number => v !== null)
  if (!got.length) return ''
  const lo = Math.min(...got)
  const hi = Math.max(...got)
  const last = values.findLastIndex((v) => v !== null)
  const tds = values.map((v, i) => {
    // The least still stands a little, so a low week is told from one not read.
    const h = v === null ? 0 : Math.max(2, Math.round((hi === lo ? 0.5 : (v - lo) / (hi - lo)) * height))
    const colour = i === last && tone ? MAIL[tone] : MAIL.plain
    return `<td valign="bottom" style="padding:0 1px;height:${height}px">${h ? `<table role="presentation" cellpadding="0" cellspacing="0" width="4" style="border-collapse:collapse"><tr><td height="${h}" bgcolor="${colour}" style="height:${h}px;width:4px;background:${colour};font-size:0;line-height:0">&nbsp;</td></tr></table>` : ''}</td>`
  })
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse" title="${escapeHtml(values.map((v) => formatNumber(v)).join(', '))}"><tr>${tds.join('')}</tr></table>`
}

/** A small square before a cell's words in a mail, in the colour its row named: a tone's own mark, else a square of the palette. */
function mailDot(tint: PartColor): string {
  const part = partOf(tint, 0)
  return part.tone ? `${mailMark(part.tone)}&nbsp;` : `<span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${mailPart(tint, 0)}"></span>&nbsp;`
}

/** A cell's words in a mail after its square and mark, the square and the first word never parted, as a mail client breaks after a block in a line where it likes. */
function mailWords(dot: string, tone: Tone | null | undefined, text: string): string {
  const [first = '', ...rest] = text.split(' ')
  return `<span style="white-space:nowrap">${dot}${tone ? `${mailMark(tone)}&nbsp;` : ''}${escapeHtml(first)}</span>${rest.length ? ` ${escapeHtml(rest.join(' '))}` : ''}`
}

/** A small chip of a row's words beside a cell's own, in a mail. */
function mailTag(tag: string): string {
  return `<span style="display:inline-block;padding:0 6px;border:1px solid ${MAIL.edge};border-radius:9px;background:${MAIL.panel};color:${MAIL.soft};font-size:11px;font-weight:400;white-space:nowrap">${escapeHtml(tag)}</span>`
}

/** A bar row's chip in a mail, before its label, where the row holds one. */
function mailLead(tag: string | null | undefined): string {
  return tag ? `${mailTag(tag)}&nbsp;` : ''
}

/** A cell that draws, in a mail: a bar with its target as a dark tick, a split bar, a small line of columns, or the code in a monospace chip; its plain value beside a bar. */
function mailDrawn(plan: EditionCell, values: readonly (number | null)[] | null | undefined, text: string, tone?: Tone | null, tint?: PartColor | null, tag?: string | null, look?: CellLook | null, pictures: MailPictures = SVG_PICTURES, shift?: CellShift | null): string {
  const words = `${tone ? `${mailMark(tone)}&nbsp;` : ''}${escapeHtml(text)}`
  switch (plan.as) {
    case 'dot':
      return `<td style="${MAIL_TD}${tone ? `;color:${MAIL[tone]};font-weight:600` : mailLook(look)}">${mailWords(tint ? mailDot(tint) : '', tone, text)}</td>`
    case 'tag':
      return `<td style="${MAIL_TD}${tone ? `;color:${MAIL[tone]};font-weight:600` : mailLook(look)}">${mailWords(plan.dot && tint ? mailDot(tint) : '', tone, text)}${tag ? ` ${mailTag(tag)}` : ''}</td>`
    case 'code':
      return `<td style="${MAIL_TD}">${codesOf(text, plan.split).map((c) => `<code style="font-family:Menlo,Consolas,monospace;font-size:12px;background:${MAIL.panel};border:1px solid ${MAIL.edge};padding:0 4px;border-radius:3px;white-space:nowrap">${escapeHtml(c)}</code>`).join(' ')}</td>`
    case 'bar': {
      const v = values?.[0] ?? null
      const share = v === null ? 0 : Math.min(1, Math.max(0, v / plan.max))
      const colour = tone ? MAIL[tone] : MAIL.accent
      const t = plan.target === undefined ? null : Math.min(1, Math.max(0, plan.target / plan.max))
      // The tick is a dark sliver where the target stands: the fill runs up to it or past it.
      const pieces = t === null ? [{ share, colour }] : share <= t ? [{ share, colour }, { share: t - share, colour: MAIL.edge }, { share: 0.02, colour: MAIL.ink }] : [{ share: t, colour }, { share: 0.02, colour: MAIL.ink }, { share: share - t, colour }]
      return `<td style="${MAIL_TD};white-space:nowrap">${mailPieces(pieces, 80, 6)} ${words}</td>`
    }
    case 'split': {
      const parts = (values ?? []).map((v) => Math.max(0, v ?? 0))
      const sum = parts.reduce((a, b) => a + b, 0) || 1
      return `<td style="${MAIL_TD};white-space:nowrap">${mailPieces(parts.map((v, j) => ({ share: v / sum, colour: mailPart(plan.colors?.[j], j), title: `${plan.parts[j]}: ${formatNumber(v)}` })), 100, 8)}${text ? ` ${words}` : ''}</td>`
    }
    case 'spark':
      return `<td style="${MAIL_TD}">${mailSparkPicture(values ?? [], CELL_SPARK_W, CELL_SPARK_H, text || sparkSaid('A small line', values ?? [], (v) => formatNumber(v)), pictures, tone)}</td>`
    case 'change':
      return shift ? `<td style="${MAIL_TD};white-space:nowrap"><span style="color:${MAIL.soft}">${escapeHtml(shift.was)}</span> → <span style="font-weight:700${shift.tone ? `;color:${MAIL[shift.tone]}` : ''}">${shift.tone ? `${mailMark(shift.tone)}&nbsp;` : ''}${escapeHtml(shift.now)}</span></td>` : mailCell(text)
  }
}

/** A mail's cell with its second line under its words, small and muted. */
function mailNoted(td: string, note: string | null | undefined): string {
  return note ? td.replace(/<\/td>$/, `<div style="font-size:12px;font-weight:400;color:${MAIL.soft};white-space:normal">${escapeHtml(note)}</div></td>`) : td
}

/** A group's heading row in a mail, across `span` columns: its words, and its bar with its number where it has one. */
function mailSection(s: RowSection, span: number): string {
  const bar = s.bar ? ` &nbsp;${mailPieces([{ share: s.bar.value === null ? 0 : Math.min(1, Math.max(0, s.bar.value / s.bar.max)), colour: MAIL.accent }], 80, 6)} <span style="font-weight:400;color:${MAIL.soft};font-size:13px">${escapeHtml(s.bar.text)}</span>` : ''
  return `<tr><td colspan="${span}" style="padding:16px 8px 6px;border-bottom:2px solid ${MAIL.edge};font-size:14px;font-weight:600;color:${MAIL.ink}">${escapeHtml(s.title)}${bar}</td></tr>`
}

/** The key under a mail's table or scorecard whose cells split, as on the page. */
function mailCellKeys(plans: readonly (EditionCell | null)[] | undefined, columns: readonly string[]): string {
  const splits = (plans ?? []).flatMap((p, k) => (p?.as === 'split' ? [{ p, k }] : []))
  return splits.map(({ p, k }) => {
    if (p.as !== 'split') return ''
    const key = p.parts.map((name, j) => { const part = partOf(p.colors?.[j], j); return `${part.tone ? mailMark(part.tone) : `<span style="display:inline-block;width:10px;height:10px;background:${mailPart(p.colors?.[j], j)}"></span>`} ${escapeHtml(name)}` }).join(' &nbsp; ')
    return `<p style="margin:4px 0;font-size:12px;color:${MAIL.soft}">${splits.length > 1 ? `${escapeHtml(columns[k] ?? '')}: ` : ''}${key}</p>`
  }).join('')
}

/** A chart's dashed lines in a mail, which draws no line across its columns: said in words under it. */
function mailLines(b: Chart, points: readonly ChartPoint[]): string {
  if (!b.lines?.length) return ''
  const said = b.lines.map((l) => ('y' in l ? `${l.label ?? 'Line'}: ${amountOf(l.y, b)}` : `${points[l.at]?.label ?? ''}: ${l.label}`))
  return `<p style="margin:4px 0 12px;font-size:12px;color:${MAIL.soft}">${said.map((w) => `┄ ${escapeHtml(w)}`).join(' &nbsp; ')}</p>`
}

/**
 * Bars stood upright in a mail: a column of table cells a row, its parts
 * stacked top to bottom or a series each side by side, on a scale from zero,
 * with the labels under it as a trend's are.
 */
function mailColumns(b: Chart): string {
  const rows = barRows(b)
  const several = b.series.length > 1
  const shown = several ? keyed(rows, b.series.length) : [0]
  const tallest = rows.map((r) => (b.grouped ? Math.max(0, ...r.values) : r.values.reduce((a, v) => a + v, 0)))
  const { hi } = trendAxis([0, ...tallest, ...acrossAt(b.lines)], { ...(b.max !== undefined ? { max: b.max } : {}), min: 0, axes: 'full' })
  const px = (v: number) => Math.round((Math.min(hi, v) / (hi || 1)) * MAIL_TREND_HEIGHT)
  const colour = (k: number) => (several ? mailPart(b.colors?.[k], k) : MAIL.accent)
  const labelled = rows.length <= MAIL_TREND_LABELLED
  const pad = rows.length <= 24 ? 2 : rows.length <= 60 ? 1 : 0
  const cell = (h: number, c: string) => `<tr><td height="${h}" bgcolor="${c}" style="height:${h}px;background:${c};font-size:0;line-height:0">&nbsp;</td></tr>`
  const columns = rows.map((r, i) => {
    const title = several ? `${r.label}: ${shown.map((k) => `${b.series[k]!.name} ${amountOf(b.series[k]!.points[i]?.value ?? null, b)}`).join(', ')}` : `${r.label}: ${amountOf(b.series[0]!.points[i]?.value ?? null, b)}`
    const inner = b.grouped
      ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse"><tr>${shown.map((k) => { const h = px(r.values[k]!); return `<td valign="bottom" style="padding:0 1px">${h ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse">${cell(h, colour(k))}</table>` : ''}</td>` }).join('')}</tr></table>`
      : `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse">${r.values.map((v, k) => ({ v, k })).filter(({ v }) => v > 0).reverse().map(({ v, k }) => cell(Math.max(1, px(v)), colour(k))).join('')}</table>`
    return `<td valign="bottom" align="center" title="${escapeHtml(title)}" style="padding:0 ${pad}px;font-size:11px;color:${MAIL.soft}">${labelled ? escapeHtml(amountOf(tallest[i]!, b)) : ''}${inner}</td>`
  })
  const under = labelled
    ? `<tr>${rows.map((r) => `<td align="center" style="padding:4px 2px 0;border-top:1px solid ${MAIL.edge};font-size:11px;color:${MAIL.soft}">${escapeHtml(r.label)}</td>`).join('')}</tr>`
    : `<tr><td colspan="${rows.length}" style="padding:4px 0 0;border-top:1px solid ${MAIL.edge};font-size:11px;color:${MAIL.soft}"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td style="font-size:11px;color:${MAIL.soft}">${escapeHtml(rows[0]!.label)}</td><td align="right" style="font-size:11px;color:${MAIL.soft}">${escapeHtml(rows[rows.length - 1]!.label)}</td></tr></table></td></tr>`
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;table-layout:fixed"><tr>${columns.join('')}</tr>${under}</table>${several ? mailKey(b, shown) : ''}`
}

function mailScorecard(b: Extract<EditionBlock, { kind: 'scorecard' }>, pictures: MailPictures = SVG_PICTURES): string {
  const bars = barShares(b.rows)
  const heads = [b.label, ...b.columns, ...(b.trend ? [b.trend] : []), ...(b.mark ? [b.mark.title] : [])]
  const th = heads.map((c) => `<th align="left" style="${MAIL_TH}">${escapeHtml(c)}</th>`).join('')
  const values = b.rows.flatMap((r) => (r.trend ?? []).map((t) => t.value)).filter((v): v is number => v !== null)
  const [lo, hi] = [Math.min(0, ...values), Math.max(0, ...values) || 1]
  const sections = new Map((b.sections ?? []).map((s) => [s.at, s]))
  const trs = b.rows.map((r, n) => {
    const said = (r.trend ?? []).map((t) => `${t.label}: ${formatNumber(t.value)}`).join(', ')
    // A trend drawn as a line on the page is the same line in the mail, as a picture it carries.
    const line = b.trend && b.line ? pictures(mailSvg(SPARK_W, SPARK_H, sparkLineBody(r, lo, hi, MAIL_PAINT)), SPARK_W, SPARK_H) : null
    const trend = line ? `<td style="${MAIL_TD}">${mailImage(line, SPARK_W, SPARK_H, `${r.label}: ${said}`)}</td>` : b.trend ? `<td style="${MAIL_TD}"><table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse" title="${escapeHtml(bars(r).map((t) => `${t.label}: ${formatNumber(t.value)}`).join(', '))}"><tr>${bars(r).map((t) => {
      // A zero is a value: it stands as a line on the floor, so a week at nothing is told from a week not read.
      const h = t.value === null ? 0 : Math.max(2, Math.round(t.share * 18))
      const colour = t.tone ? MAIL[t.tone] : MAIL.accent
      return `<td valign="bottom" style="padding:0 1px;height:18px">${h ? `<table role="presentation" cellpadding="0" cellspacing="0" width="7" style="border-collapse:collapse"><tr><td height="${h}" bgcolor="${colour}" style="height:${h}px;width:7px;background:${colour};font-size:0;line-height:0">&nbsp;</td></tr></table>` : `<table role="presentation" cellpadding="0" cellspacing="0" width="7"><tr><td style="width:7px;font-size:0;line-height:0">&nbsp;</td></tr></table>`}</td>`
    }).join('')}</tr></table></td>` : ''
    const mark = b.mark ? `<td style="${MAIL_TD}">${r.tone ? `<span style="display:inline-block;padding:1px 8px;border:1px solid ${MAIL[r.tone]};border-radius:10px;color:${MAIL[r.tone]};font-size:12px;font-weight:600;white-space:nowrap">${MARK[r.tone].shape} ${escapeHtml(b.mark.names[r.tone] ?? MARK[r.tone].name)}</span>` : ''}</td>` : ''
    const head = sections.has(n) ? mailSection(sections.get(n)!, heads.length) : ''
    return `${head}<tr>${mailNoted(`<td style="${MAIL_TD};font-weight:600">${r.tone && !b.mark ? `${mailMark(r.tone)}&nbsp;` : ''}${escapeHtml(r.label)}${r.tag ? ` ${mailTag(r.tag)}` : ''}</td>`, r.note)}${r.cells.map((c, k) => mailNoted(b.cells?.[k] ? mailDrawn(b.cells[k]!, c.values, c.text, c.tone, c.tint, c.tag, c.look, pictures, c.shift) : mailCell(c.text, c.tone, c.look), c.note)).join('')}${trend}${mark}</tr>`
  }).join('')
  const more = b.total > b.rows.length ? `<p style="margin:4px 0;font-size:12px;color:${MAIL.soft}">${b.rows.length} of ${b.total.toLocaleString('en-US')} rows</p>` : ''
  return `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${th}</tr>${trs}</table>${mailCellKeys(b.cells, b.columns)}${more}`
}

/**
 * A flow in a mail: a mail client draws no picture it was not sent, so each
 * node that flows on is a heading row with its amount, and under it a row for
 * each link it sends on, with a bar as long as that link's share of it, the
 * amount, and the share. Column by column, so it reads left to right as the
 * page's bands do.
 */
function mailFlow(b: Flow): string {
  const rows = flowRows(b)
  const out: string[] = []
  let head = -1
  for (const r of rows) {
    if (r.fromAt !== head) {
      head = r.fromAt
      const own = b.nodes[r.fromAt]!.color
      out.push(`<tr><td colspan="4" style="padding:10px 0 2px;font-size:13px;font-weight:600;border-bottom:1px solid ${MAIL.edge}">${own ? mailDot(own) : ''}${escapeHtml(r.from)} <span style="font-weight:400;color:${MAIL.soft}">${escapeHtml(flowAmount(b.nodes[r.fromAt]!.value, b.format))}</span></td></tr>`)
    }
    const w = Math.max(1, Math.round(r.share * 100))
    // A link's bar takes the colour its band takes on the page: the node it enters where the layout named it, else the node it leaves.
    const tint = b.nodes[r.toAt]!.color ?? b.nodes[r.fromAt]!.color
    const bar = tint ? mailPart(tint, 0) : MAIL.accent
    out.push(`<tr><td style="padding:2px 8px 2px 12px;font-size:12px;white-space:nowrap">→ ${escapeHtml(r.to)}</td><td width="100%" style="padding:2px 0"><table role="presentation" cellpadding="0" cellspacing="0" width="${w}%"><tr><td bgcolor="${bar}" style="background:${bar};height:10px;font-size:0;line-height:0">&nbsp;</td></tr></table></td><td align="right" style="padding:2px 0 2px 8px;font-size:12px;white-space:nowrap">${escapeHtml(flowAmount(r.value, b.format))}</td><td align="right" style="padding:2px 0 2px 8px;font-size:12px;white-space:nowrap;color:${MAIL.soft}">${Math.round(r.share * 100)}%</td></tr>`)
  }
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${out.join('')}</table>`
}

/** The columns, by place, that wear a line along their left edge: where each group with a title starts, and where one ends. */
function groupEdges(groups: readonly { title: string | null; span: number }[] | undefined, count: number): Set<number> {
  const edges = new Set<number>()
  let from = 0
  for (const g of groups ?? []) {
    if (g.title !== null && from > 0) edges.add(from)
    if (g.title !== null && from + g.span < count) edges.add(from + g.span)
    from += g.span
  }
  return edges
}

/** A part's colour in a mail: its tone's, plain grey, or its place in the palette. */
function mailPart(color: PartColor | undefined, at: number): string {
  const p = partOf(color, at)
  return p.tone ? MAIL[p.tone] : p.plain ? MAIL.plain : MAIL_SERIES[p.series % MAIL_SERIES.length]!
}

/** The key under bars of several columns in a mail, naming each series drawn, with a paragraph's room under it. */
function mailKey(b: Chart, shown: readonly number[]): string {
  if (!shown.length) return ''
  const key = shown.map((k) => {
    const p = partOf(b.colors?.[k], k)
    return `${p.tone ? mailMark(p.tone) : `<span style="display:inline-block;width:10px;height:10px;background:${mailPart(b.colors?.[k], k)}"></span>`} ${escapeHtml(b.series[k]!.name)}${b.amounts ? ` <b style="color:${MAIL.ink}">${escapeHtml(amountOf(b.amounts[k] ?? null, b))}</b>` : ''}`
  }).join(b.amounts ? ' &nbsp;·&nbsp; ' : ' &nbsp; ')
  return `<p style="margin:4px 0 12px;font-size:12px;color:${MAIL.soft}">${key}</p>`
}

/** Grouped bars in a mail: a row of table cells a series, the label written on the first of each group, every bar on the scale of the largest, each with its own amount. */
function mailGrouped(b: Chart): string {
  const rows = barRows(b)
  const shown = keyed(rows, b.series.length)
  const top = Math.max(0, ...rows.flatMap((r) => r.values)) || 1
  const trs = rows.map((r, i) => shown.map((k, n) => {
    const w = r.values[k]! ? Math.max(1, Math.round((r.values[k]! / top) * 100)) : 0
    const colour = mailPart(b.colors?.[k], k)
    const gap = !n && i ? 'padding-top:8px;' : ''
    return `<tr><td style="${gap}padding-right:8px;font-size:12px;white-space:nowrap">${n ? '' : `${mailLead(b.tags?.[i])}${escapeHtml(r.label)}`}</td><td width="100%" style="${gap}padding-bottom:2px">${w ? `<table role="presentation" cellpadding="0" cellspacing="0" width="${w}%"><tr><td bgcolor="${colour}" title="${escapeHtml(b.series[k]!.name)}" style="background:${colour};height:10px;font-size:0;line-height:0">&nbsp;</td></tr></table>` : ''}</td><td style="${gap}padding-left:8px;font-size:12px;white-space:nowrap">${escapeHtml(amountOf(b.series[k]!.points[i]?.value ?? null, b))}</td></tr>`
  }).join('')).join('')
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${trs}</table>${mailKey(b, shown)}`
}

/** Stacked bars in a mail: one row a bar of table cells, each part as wide as its share, on the scale of the largest row, and a key under it. */
function mailStacked(b: Chart): string {
  const parts = b.series
  const rows = barRows(b)
  const top = Math.max(0, ...rows.map((r) => r.values.reduce((a, v) => a + v, 0))) || 1
  const trs = rows.map((r, i) => {
    const sum = r.values.reduce((a, v) => a + v, 0)
    const w = sum ? Math.max(1, Math.round((sum / top) * 100)) : 0
    const segs = r.values.map((v, k) => (v ? `<td width="${((v / sum) * 100).toFixed(1)}%" bgcolor="${mailPart(b.colors?.[k], k)}" title="${escapeHtml(`${parts[k]!.name}: ${amountOf(v, b)}`)}" style="background:${mailPart(b.colors?.[k], k)};height:10px;font-size:0;line-height:0">&nbsp;</td>` : '')).join('')
    return `<tr><td style="padding:2px 8px 2px 0;font-size:12px;white-space:nowrap">${mailLead(b.tags?.[i])}${escapeHtml(r.label)}</td><td width="100%" style="padding:2px 0">${w ? `<table role="presentation" cellpadding="0" cellspacing="0" width="${w}%" style="border-collapse:collapse"><tr>${segs}</tr></table>` : ''}</td><td style="padding:2px 0 2px 8px;font-size:12px;white-space:nowrap">${escapeHtml(b.notes?.[i] ?? amountOf(sum, b))}</td></tr>`
  }).join('')
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${trs}</table>${mailKey(b, keyed(rows, parts.length))}`
}

function mailEstimate(b: EditionBlock): string {
  const words = estimateWords(b)
  return words ? `<p style="margin:4px 0 12px;font-size:12px;color:${MAIL.soft}">${escapeHtml(words)}</p>` : ''
}

function mailBlock(b: EditionBlock, zone?: string, download: string | null = null, pictures: MailPictures = SVG_PICTURES): string {
  switch (b.kind) {
    case 'heading':
      return `<h${b.level + 1} style="margin:24px 0 8px;font-size:${b.level === 1 ? 20 : b.level === 2 ? 17 : 15}px">${escapeHtml(b.text)}</h${b.level + 1}>`
    case 'text':
      return prose(b.text, MAIL_PROSE, true)
    case 'narrative':
      if (b.lead && b.text) return `${mailTitle(b.title)}<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin:0 0 16px"><tr><td bgcolor="${MAIL.lead}" style="background:${MAIL.lead};border-left:4px solid ${MAIL.leadEdge};padding:14px 16px 2px">${prose(b.text, MAIL_PROSE)}</td></tr></table>${mailGap(b.gap)}`
      return `${mailTitle(b.title)}${b.text ? prose(b.text, MAIL_PROSE) : ''}${mailGap(b.gap)}`
    case 'stats': {
      const cells = b.items.map((s) => {
        const change = changeOf(s)
        const colour = change?.tone === 'good' ? MAIL.good : change?.tone === 'bad' ? MAIL.bad : MAIL.soft
        // A tile with a note wears its tone along its left edge, as on the page.
        const edge = s.note && s.tone ? `border-left:3px solid ${MAIL[s.tone]}` : `border-top:3px solid ${s.tone ? MAIL[s.tone] : MAIL.edge}`
        return `<td valign="top" style="padding:12px;border:1px solid ${MAIL.edge};${edge};background:${MAIL.panel}"><div style="font-size:12px;color:${MAIL.soft}">${s.tone ? `${mailMark(s.tone)}&nbsp;` : ''}${escapeHtml(s.title)}</div><div style="font-size:${s.lead ? 30 : 22}px;font-weight:600">${s.lead ? `<span style="white-space:nowrap">${escapeHtml(amountOf(s.value, s))}</span>` : escapeHtml(amountOf(s.value, s))}${s.also ? ` <span style="font-weight:400;color:${MAIL.soft};font-size:${s.lead ? 20 : 15}px;white-space:nowrap">/ ${escapeHtml(amountOf(s.also.value, s.also))}</span>` : ''}</div>${s.note ? `<div style="font-size:12px;color:${MAIL.soft}">${escapeHtml(s.note)}</div>` : ''}${s.spark ? `<div style="padding:4px 0 2px">${mailSparkPicture(s.spark, STAT_SPARK_W, STAT_SPARK_H, sparkSaid(s.title, s.spark, (v) => amountOf(v, s)), pictures, s.tone, MAIL.panel)}</div>` : ''}${change ? `<div style="font-size:12px;color:${colour}">${escapeHtml(change.text)}</div>` : ''}</td>`
      })
      if (!cells.length) return `${mailTitle(b.title)}${mailGap(b.gap)}`
      // Every row as wide as the mail, its tiles equal; a last row that is short is filled out with nothing.
      const across = tilesAcross(cells.length)
      const rows: string[] = []
      for (let i = 0; i < cells.length; i += across) rows.push(`<tr>${[...cells.slice(i, i + across), ...Array.from({ length: Math.max(0, i + across - cells.length) }, () => '<td></td>')].join('')}</tr>`)
      // The lead's column takes two shares of the width, so its larger number keeps to its own tile.
      const lead = b.items.findIndex((s) => s.lead)
      const cols = lead < 0 ? '' : `<colgroup>${Array.from({ length: across }, (_v, k) => `<col width="${Math.round((100 * (k === lead % across ? 2 : 1)) / (across + 1))}%">`).join('')}</colgroup>`
      return `${mailTitle(b.title)}<table role="presentation" cellpadding="0" cellspacing="6" width="100%" style="border-collapse:separate;table-layout:fixed;width:100%">${cols}${rows.join('')}</table>${mailGap(b.gap)}`
    }
    case 'table': {
      if (!b.columns.length) return `${mailTitle(b.title)}${mailGap(b.gap)}`
      const edges = groupEdges(b.groups, b.columns.length)
      const edge = (k: number) => (edges.has(k) ? `;border-left:1px solid ${MAIL.edge}` : '')
      let at = 0
      const groupRow = b.groups ? `<tr>${b.groups.map((g) => { const cell = `<th align="left" colspan="${g.span}" style="${MAIL_TH}${edge(at)}">${g.title === null ? '' : escapeHtml(g.title)}</th>`; at += g.span; return cell }).join('')}</tr>` : ''
      const th = b.columns.map((c, k) => `<th align="left" style="${MAIL_TH}${edge(k)}">${escapeHtml(c)}</th>`).join('')
      const sections = new Map((b.sections ?? []).map((s) => [s.at, s]))
      const trs = b.rows.map((r, i) => `${sections.has(i) ? mailSection(sections.get(i)!, b.columns.length) : ''}<tr>${r.map((c, k) => { const links = b.links?.[i]?.[k]; const cell = mailNoted(links ? `<td style="${MAIL_TD}">${links.map(mailLink).join(' ')}</td>` : !c && b.dashes?.[k] ? `<td style="${MAIL_TD};color:${MAIL.soft}">–</td>` : b.cells?.[k] ? mailDrawn(b.cells[k]!, b.drawn?.[i]?.[k], c, b.tones?.[i]?.[k], b.tints?.[i]?.[k], b.tags?.[i]?.[k], b.looks?.[i]?.[k], pictures, b.shifts?.[i]?.[k]) : mailCell(c, b.tones?.[i]?.[k], b.looks?.[i]?.[k]), b.notes?.[i]?.[k]); return edges.has(k) ? cell.replace(/^<td style="([^"]*)"/, `<td style="$1${edge(k)}"`) : cell }).join('')}</tr>`).join('')
      const foot = b.totals ? `<tr>${b.totals.cells.map((c, k) => `<td style="${MAIL_TD};border-top:2px solid ${MAIL.edge};font-weight:600${edge(k)}">${escapeHtml(c)}</td>`).join('')}</tr>` : ''
      const more = b.total > b.rows.length ? `${b.rows.length} of ${b.total.toLocaleString('en-US')} rows` : ''
      // A mail can offer the download only as a link: it opens in the hub, signed in, for whoever may read the edition.
      const get = download ? `<a href="${escapeHtml(download)}" style="color:${MAIL.accent}">Download as Excel</a>` : ''
      const note = emptyOf(b) || more || get ? `<p style="margin:4px 0;font-size:12px;color:${MAIL.soft}">${[emptyOf(b), more, get].filter(Boolean).join(' · ')}</p>` : ''
      return `${mailTitle(b.title)}<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${groupRow}<tr>${th}</tr>${trs}${foot}</table>${mailCellKeys(b.cells, b.columns)}${note}${mailGap(b.gap)}`
    }
    case 'scorecard':
      return `${mailTitle(b.title)}${b.rows.length ? mailScorecard(b, pictures) : ''}${mailGap(b.gap)}`
    case 'chart': {
      if (!b.series.length) return `${mailTitle(b.title)}${mailGap(b.gap)}`
      const named = (s: { name: string }) => (b.series.length > 1 ? `<p style="margin:8px 0 2px;font-size:12px;color:${MAIL.soft}">${escapeHtml(s.name)}</p>` : '')
      // A trend is the page's picture, carried with the mail; the rest are table cells, bars one row a point.
      const series = seriesSaid(b.series, zone)
      const pictured = b.type === 'trend' ? mailTrendPicture(b, series, pictures) : null
      if (pictured !== null) return `${mailTitle(b.title)}${pictured}${mailGap(b.gap)}`
      // A dashed series reads as the reference it is: its columns pale, and its name says it is the one dashed on the page.
      const trendNamed = (s: { name: string }, si: number) => (b.dashed?.includes(si) ? `<p style="margin:8px 0 2px;font-size:12px;color:${MAIL.soft}">${escapeHtml(s.name)} ┄</p>` : named(s))
      if (b.type === 'trend') return `${mailTitle(b.title)}${series.map((s, si) => `${trendNamed(s, si)}${mailTrend(s.points, b.format, b, b.dashed?.includes(si) ? MAIL.plain : MAIL.accent)}`).join('')}${mailLines(b, series[0]!.points)}${mailGap(b.gap)}`
      if (b.columns) return `${mailTitle(b.title)}${mailColumns({ ...b, series })}${mailLines(b, series[0]!.points)}${mailGap(b.gap)}`
      if (b.stacked) return `${mailTitle(b.title)}${mailStacked({ ...b, series })}${mailGap(b.gap)}`
      if (b.grouped) return `${mailTitle(b.title)}${mailGrouped({ ...b, series })}${mailGap(b.gap)}`
      const blocks = series.map((s) => {
        const max = Math.max(0, ...s.points.flatMap((p) => [p.value ?? 0, p.was ?? 0]).map(Math.abs)) || 1
        const rows = s.points.map((p) => {
          const w = p.value ? Math.max(1, Math.round((Math.abs(p.value) / max) * 100)) : 0
          const change = b.type === 'delta' ? changeOf({ value: p.value, was: p.was ?? null, ...(b.format ? { format: b.format } : {}) }) : null
          const said = b.notes?.[s.points.indexOf(p)] ?? amountOf(p.value, b)
          const tint = b.tints?.[s.points.indexOf(p)]
          const colour = tint ? mailPart(tint, 0) : MAIL.accent
          const toneMark = tint ? partOf(tint, 0).tone : null
          return `<tr><td style="padding:2px 8px 2px 0;font-size:12px;white-space:nowrap">${mailLead(b.tags?.[s.points.indexOf(p)])}${toneMark ? `${mailMark(toneMark)} ` : ''}${escapeHtml(p.label)}</td><td width="100%" style="padding:2px 0">${w ? `<table role="presentation" cellpadding="0" cellspacing="0" width="${w}%"><tr><td bgcolor="${colour}" style="background:${colour};height:10px;font-size:0;line-height:0">&nbsp;</td></tr></table>` : ''}</td><td style="padding:2px 0 2px 8px;font-size:12px;white-space:nowrap">${escapeHtml(said)}${change ? ` <span style="color:${MAIL.soft}">${escapeHtml(change.text)}</span>` : ''}</td></tr>`
        })
        return `${named(s)}<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${rows.join('')}</table>`
      })
      return `${mailTitle(b.title)}${blocks.join('')}${mailGap(b.gap)}`
    }
    case 'flow':
      return `${mailTitle(b.title)}${b.links.length ? mailFlow(b) : ''}${mailGap(b.gap)}${b.below ? `<p style="margin:4px 0;font-size:12px;color:${MAIL.soft}">${b.below === 1 ? 'One row flows' : `${b.below.toLocaleString('en-US')} rows flow`} less than nothing and ${b.below === 1 ? 'is' : 'are'} not shown.</p>` : ''}`
  }
}

// Markdown -------------------------------------------------------------------

/** A value inside a Markdown table's cell: one line, and no bar that would end the cell. */
function mdCell(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|')
}

/** A tone said in Markdown: its shape and its name, never colour alone. */
function mdMark(tone: Tone | null | undefined): string {
  return tone ? `${MARK[tone].shape} ${MARK[tone].name}` : ''
}

/** A link in Markdown, said by the place it points into; a link that may not be followed is its label alone. */
function mdLink(l: EditionLink): string {
  return followable(l.url) ? `[${l.label.replace(/[[\]]/g, '\\$&')}](${l.url.replace(/[()\s]/g, encodeURIComponent)})` : l.label
}

/** A drawn cell in Markdown: its plain value, and a code chip as code. */
function mdDrawn(text: string, plan: EditionCell | null | undefined): string {
  return plan?.as === 'code' && text ? codesOf(text, plan.split).map((c) => `\`${c.replace(/`/g, '')}\``).join(', ') : text
}

/** A cell's words in Markdown with its second line after them, on the one line a cell has. */
function mdNoted(text: string, note: string | null | undefined): string {
  return note ? `${text} · ${note}` : text
}

/** A grouped table's rows in Markdown: a table a group, under its heading in bold with its number. */
function mdSections<R>(sections: readonly RowSection[] | undefined, rows: readonly R[]): { head: string; rows: R[] }[] {
  if (!sections?.length) return [{ head: '', rows: [...rows] }]
  const before = sections[0]!.at > 0 ? [{ head: '', rows: rows.slice(0, sections[0]!.at) }] : []
  return [...before, ...sections.map((s, k) => ({ head: `**${s.title}**${s.bar ? ` ${s.bar.text}` : ''}\n\n`, rows: rows.slice(s.at, sections[k + 1]?.at ?? rows.length) }))]
}

function mdTable(columns: readonly string[], rows: readonly (readonly string[])[]): string {
  return [`| ${columns.map(mdCell).join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${columns.map((_, i) => mdCell(r[i] ?? '')).join(' | ')} |`)].join('\n')
}

function mdRows(shown: number, total: number): string {
  return total > shown ? `\n\n_${shown} of ${total.toLocaleString('en-US')} rows_` : ''
}

function mdBlock(b: EditionBlock, zone: string | undefined, top: number): string {
  const title = 'title' in b && b.title ? `**${b.title}**\n\n` : ''
  const gap = 'gap' in b && b.gap ? `\n\n_${b.gap}_` : ''
  switch (b.kind) {
    case 'heading':
      return `${'#'.repeat(Math.min(6, b.level - top + 3))} ${b.text}`
    case 'text':
      return b.text
    case 'narrative':
      return `${title}${b.text ?? ''}${gap}`.trim()
    case 'stats':
      return `${title}${b.items.map((s) => { const change = changeOf(s); return `- ${s.tone ? `${mdMark(s.tone)}: ` : ''}**${s.title}**: ${amountOf(s.value, s)}${s.also ? ` / ${amountOf(s.also.value, s.also)}` : ''}${change ? ` (${change.text})` : ''}${s.note ? `, ${s.note}` : ''}` }).join('\n')}${gap}`
    case 'table': {
      if (!b.columns.length) return `${title}${gap}`.trim()
      const rows = b.rows.map((r, i) => r.map((c, k) => { const links = b.links?.[i]?.[k]; const tone = b.tones?.[i]?.[k] ?? b.shifts?.[i]?.[k]?.tone; const said = mdNoted(mdDrawn(c, b.cells?.[k]), b.notes?.[i]?.[k]); return links ? links.map(mdLink).join(', ') : tone ? `${MARK[tone].shape} ${said}` : said }))
      const tables = mdSections(b.sections, rows).map(({ head, rows: part }, n, all) => `${head}${mdTable(b.columns, b.totals && n === all.length - 1 ? [...part, b.totals.cells] : part)}`).join('\n\n')
      return `${title}${tables}${emptyOf(b) ? `\n${emptyOf(b)}\n` : ''}${mdRows(b.rows.length, b.total)}${gap}`
    }
    case 'scorecard': {
      if (!b.rows.length) return `${title}${gap}`.trim()
      const rows = b.rows.map((r) => [mdNoted(r.label, r.note), ...r.cells.map((c, k) => { const tone = c.tone ?? c.shift?.tone; const said = mdNoted(mdDrawn(c.text, b.cells?.[k]), c.note); return tone ? `${MARK[tone].shape} ${said}` : said }), ...(b.trend ? [(r.trend ?? []).map((t) => `${t.label} ${formatNumber(t.value)}`).join(', ')] : []), r.tone ? (b.mark?.names[r.tone] ?? MARK[r.tone].name) : ''])
      const columns = [b.label, ...b.columns, ...(b.trend ? [b.trend] : []), b.mark?.title ?? 'Mark']
      return `${title}${mdSections(b.sections, rows).map(({ head, rows: part }) => `${head}${mdTable(columns, part)}`).join('\n\n')}${mdRows(b.rows.length, b.total)}${gap}`
    }
    case 'chart': {
      if (!b.series.length) return `${title}${gap}`.trim()
      const series = seriesSaid(b.series, zone)
      const labels = [...new Set(series.flatMap((s) => s.points.map((p) => p.label)))]
      const say = (v: number | null | undefined) => (v === undefined ? '' : b.format?.kind === 'currency' && v !== null ? formatCurrency(v, b.format, 'en-US') : formatNumber(v))
      const cols = b.type === 'delta' ? [b.x, ...series.flatMap((s) => [s.name, `${s.name} before`])] : [b.x, ...series.map((s) => s.name)]
      const lines = b.lines?.length ? `\n\n_${b.lines.map((l) => ('y' in l ? `${l.label ?? 'Line'}: ${say(l.y)}` : `${series[0]!.points[l.at]?.label ?? ''}: ${l.label}`)).join(' · ')}_` : ''
      return `${title}${mdTable(cols, labels.map((l) => [l, ...series.flatMap((s) => { const p = s.points.find((q) => q.label === l); return b.type === 'delta' ? [say(p?.value), say(p?.was)] : [say(p?.value)] })]))}${lines}${gap}`
    }
    case 'flow':
      if (!b.links.length) return `${title}${gap}`.trim()
      return `${title}${mdTable(['From', 'To', 'Amount'], flowRows(b).map((r) => [r.from, r.to, flowAmount(r.value, b.format)]))}${gap}`
  }
}

/**
 * Blocks of an edition as Markdown, for a page that draws Markdown itself:
 * a heading under the first one drawn steps down to `###`, a number says its
 * change and its mark in words, and a chart or a flow is the table of what
 * it draws. What a data set or a model wrote is carried as it was written:
 * the drawer that shows it escapes it.
 */
export function drawMarkdown(blocks: readonly EditionBlock[], zone?: string): string {
  const top = Math.min(3, ...blocks.flatMap((b) => (b.kind === 'heading' ? [b.level] : [])))
  return blocks.map((b) => { const words = estimateWords(b); return `${mdBlock(withMarks(b), zone, top)}${words ? `\n\n_${words}_` : ''}` }).filter((s) => s.trim()).join('\n\n')
}
