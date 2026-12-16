// The one way an edition of a report is drawn, in the hub's one style. Two
// profiles share every decision: `web` is drawn into the hub's own page and
// takes its colours from the theme's tokens (the `rp-` classes in
// `styles.css`), so both themes and zen apply; `email` is a whole document
// whose every style is inline and whose charts are tables, so a mail client
// that strips styles and pictures still shows it. Everything a data set or a
// model wrote is escaped: the only markup is the drawer's own.

import { formatCurrency } from './currency.ts'
import type { FieldFormat } from './model.ts'
import { dayOf } from './day.ts'
import { parsePeriod, periodWords } from './period.ts'
import { amountOf, changeOf, formatNumber, type ChartPoint, type EditionBlock, type EditionContent, type EditionIcon, type EditionLink, type EditionStat, type FlowEdge, type FlowNode, type ScoreRow, type Tone } from './report.ts'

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
const MAIL = { ink: '#1f2328', soft: '#57606a', edge: '#d0d7de', panel: '#f6f8fa', accent: '#0969da', good: '#1a7f37', warn: '#9a6700', bad: '#cf222e', band: '#14213d', onBand: '#ffffff', onBandSoft: '#c5d0e0', lead: '#fff8e1', leadEdge: '#e6c66a' }

/** How a tone is marked: a shape of its own and a name, so it is never colour alone. */
const MARK: Record<Tone, { shape: string; name: string }> = { good: { shape: '●', name: 'On track' }, warn: { shape: '▲', name: 'Watch' }, bad: { shape: '■', name: 'Off track' } }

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
  const colour = new Map(plan.nodes.map((n, i) => [n.at, FLOW_COLOURS[i % FLOW_COLOURS.length]!]))
  const name = (at: number) => b.nodes[at]!.name
  const bands = plan.links.map((l) => {
    const from = plan.nodes.find((n) => n.at === l.from)!
    const to = plan.nodes.find((n) => n.at === l.to)!
    const x0 = from.x + plan.nodeWidth
    const x1 = to.x
    const mid = (x0 + x1) / 2
    const d = `M${x0.toFixed(1)},${l.y0.toFixed(1)} C${mid.toFixed(1)},${l.y0.toFixed(1)} ${mid.toFixed(1)},${l.y1.toFixed(1)} ${x1.toFixed(1)},${l.y1.toFixed(1)} L${x1.toFixed(1)},${(l.y1 + l.width).toFixed(1)} C${mid.toFixed(1)},${(l.y1 + l.width).toFixed(1)} ${mid.toFixed(1)},${(l.y0 + l.width).toFixed(1)} ${x0.toFixed(1)},${(l.y0 + l.width).toFixed(1)} Z`
    return `<path d="${d}" fill="${colour.get(l.from)}" fill-opacity="0.38" class="rp-flow-band"><title>${escapeHtml(`${name(l.from)} → ${name(l.to)}: ${flowAmount(l.value, b.format)}`)}</title></path>`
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
function flowRows(b: Pick<Flow, 'nodes' | 'links'>): { from: string; to: string; value: number; share: number; fromAt: number }[] {
  const order = b.nodes.map((n, at) => ({ n, at })).sort((p, q) => p.n.depth - q.n.depth || q.n.value - p.n.value || p.at - q.at)
  return order.flatMap(({ at }) => {
    const out = b.links.filter((l) => l.from === at).sort((p, q) => q.value - p.value || p.to - q.to)
    const total = out.reduce((s, l) => s + l.value, 0) || 1
    return out.map((l) => ({ from: b.nodes[at]!.name, to: b.nodes[l.to]!.name, value: l.value, share: l.value / total, fromAt: at }))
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

export function drawEdition(content: EditionContent, profile: DrawProfile, link?: string, exportOf?: ExportOf, preview = false): string {
  const body = content.blocks.map((b, i) => { const shown = withMarks(b); const download = exportFor(b, i, exportOf); return profile === 'web' ? `${webBlock(shown, content.zone, content.icons ?? {}, download)}${webEstimate(b)}` : `${mailBlock(shown, content.zone, download)}${mailEstimate(b)}` }).join('\n')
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

function webEstimate(b: EditionBlock): string {
  const words = estimateWords(b)
  return words ? `<p class="rp-note rp-estimate">${escapeHtml(words)}</p>` : ''
}

function webGap(gap?: string): string {
  return gap ? `<p class="rp-gap">${escapeHtml(gap)}</p>` : ''
}

function webTitle(title?: string): string {
  return title ? `<h3 class="rp-h3">${escapeHtml(title)}</h3>` : ''
}

function webStat(s: EditionStat): string {
  const change = changeOf(s)
  return `<div class="rp-stat${s.tone ? ` rp-stat-${s.tone}` : ''}"><div class="rp-stat-name">${s.tone ? `${webMark(s.tone)} ` : ''}${escapeHtml(s.title)}</div><div class="rp-stat-value">${escapeHtml(amountOf(s.value, s))}</div>${change ? `<div class="rp-change rp-${change.tone}">${escapeHtml(change.text)}</div>` : ''}</div>`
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
export interface GridCell { html: string; text: string; tone?: Tone | null }

/** A plain value as a cell of a table on the page. */
export function textCell(text: string, tone?: Tone | null): GridCell {
  return { html: tone ? `${webMark(tone)} ${escapeHtml(text)}` : escapeHtml(text), text, ...(tone ? { tone } : {}) }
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
  const longest = Math.max(name.length + 2, ...texts.slice(0, 500).map((t) => t.length))
  return Math.min(GRID_OPEN_MAX, Math.max(GRID_OPEN_MIN, Math.round(longest * 7.2) + 24))
}

/**
 * The one table of rows on the page: every cell one line, cut with an
 * ellipsis and whole in its tooltip, inside a box that scrolls both ways
 * under a header that stays put. A column widens by its header's edge, and a
 * cell opens whole in place; `src/web/report-grid.ts` is what does both.
 * Every value is in the markup whole, so a printed page shows it whole.
 */
export function webGrid(columns: readonly string[], rows: readonly (readonly GridCell[])[], label: string): string {
  const widths = columns.map((c, k) => gridWidth(c, rows.map((r) => r[k]?.text ?? '')))
  const total = widths.reduce((a, b) => a + b, 0)
  const head = columns.map((c, k) => `<th scope="col" style="width:${widths[k]}px" data-width="${widths[k]}" title="${escapeHtml(c)}"><span class="rp-cut">${escapeHtml(c)}</span><span class="rp-resize" role="separator" aria-orientation="vertical" aria-label="${escapeHtml(`Width of ${c}`)}" aria-valuemin="${GRID_DRAG_MIN}" aria-valuemax="1600" aria-valuenow="${widths[k]}" tabindex="0"></span></th>`).join('')
  let first = true
  const body = rows.map((r) => `<tr>${columns.map((_c, k) => {
    const cell = r[k] ?? { html: '', text: '' }
    const focus = first ? '0' : '-1'
    first = false
    const tone = cell.tone ? ` class="rp-tone-${cell.tone}"` : ''
    const said = cell.text ? ` title="${escapeHtml(cell.text)}" aria-expanded="false"` : ''
    return `<td${tone}${said} tabindex="${focus}"><div class="rp-cut">${cell.html}</div></td>`
  }).join('')}</tr>`).join('')
  return `<div class="rp-grid-box"><table class="rp-table rp-grid" role="grid" aria-label="${escapeHtml(label)}" style="width:${total}px"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`
}

/** A cell, marked and coloured where it was judged. */
function webCell(text: string, tone?: Tone | null): string {
  return tone ? `<td class="rp-tone-${tone}">${webMark(tone)} ${escapeHtml(text)}</td>` : `<td>${escapeHtml(text)}</td>`
}

function webScorecard(b: Extract<EditionBlock, { kind: 'scorecard' }>): string {
  const bars = barShares(b.rows)
  const rows = b.rows.map((r) => {
    const trend = b.trend ? `<td><span class="rp-spark" role="img" aria-label="${escapeHtml(bars(r).map((t) => `${t.label}: ${formatNumber(t.value)}`).join(', '))}">${bars(r).map((t) => `<span class="rp-spark-bar${t.tone ? ` rp-fill-${t.tone}` : ''}" style="height:${Math.max(t.value === null ? 0 : 8, Math.round(t.share * 100))}%" title="${escapeHtml(`${t.label}: ${formatNumber(t.value)}`)}"></span>`).join('')}</span></td>` : ''
    return `<tr><th scope="row">${r.tone ? `${webMark(r.tone)} ` : ''}${escapeHtml(r.label)}</th>${r.cells.map((c) => webCell(c.text, c.tone)).join('')}${trend}</tr>`
  })
  return `<div class="rp-scroll"><table class="rp-table rp-score"><thead><tr><th>${escapeHtml(b.label)}</th>${b.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}${b.trend ? `<th>${escapeHtml(b.trend)}</th>` : ''}</tr></thead><tbody>${rows.join('')}</tbody></table></div>${b.total > b.rows.length ? `<p class="rp-note">${b.rows.length} of ${b.total.toLocaleString('en-US')} rows</p>` : ''}`
}

/** The small icon a download wears: an arrow into a tray, in the text's colour. */
const DOWNLOAD_ICON = '<svg class="rp-download-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 2v8m0 0L5 7m3 3 3-3M3 12.5h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'

/** A table's title with its download beside it, at the right. */
function webTableHead(title: string | undefined, download: string | null): string {
  if (!download) return webTitle(title)
  const what = title ? `every row of ${title}` : 'every row of this table'
  return `<div class="rp-table-head">${webTitle(title)}<a class="rp-download" href="${escapeHtml(download)}" download title="${escapeHtml(`Download ${what} this edition kept, as an Excel workbook`)}">${DOWNLOAD_ICON}Download as Excel</a></div>`
}

function webBlock(b: EditionBlock, zone: string | undefined, icons: Record<string, EditionIcon>, download: string | null = null): string {
  switch (b.kind) {
    case 'heading':
      return `<h${b.level + 1} class="rp-h${b.level + 1}">${escapeHtml(b.text)}</h${b.level + 1}>`
    case 'text':
      return `<div class="rp-text">${prose(b.text, WEB_PROSE, true)}</div>`
    case 'stats':
      return `<section class="rp-block">${webTitle(b.title)}<div class="rp-stats">${b.items.map(webStat).join('')}</div>${webGap(b.gap)}</section>`
    case 'narrative':
      return `<section class="rp-block">${webTitle(b.title)}${b.text ? `<div class="rp-prose${b.lead ? ' rp-lead' : ''}">${prose(b.text, WEB_PROSE)}</div>` : ''}${webGap(b.gap)}</section>`
    case 'table':
      return `<section class="rp-block">${webTableHead(b.title, download)}${b.columns.length ? `${webGrid(b.columns, b.rows.map((r, i) => r.map((c, k) => { const links = b.links?.[i]?.[k]; return links ? { html: links.map((l) => webLink(l, icons)).join(' '), text: links.map((l) => l.label).join(', ') } : textCell(c, b.tones?.[i]?.[k]) })), b.title ?? 'Table')}${b.total > b.rows.length ? `<p class="rp-note">${b.rows.length} of ${b.total.toLocaleString('en-US')} rows</p>` : ''}` : ''}${webGap(b.gap)}</section>`
    case 'scorecard':
      return `<section class="rp-block">${webTitle(b.title)}${b.rows.length ? webScorecard(b) : ''}${webGap(b.gap)}</section>`
    case 'chart':
      return `<section class="rp-block">${webTitle(b.title)}${b.series.length ? webChart({ ...b, series: seriesSaid(b.series, zone) }) : ''}${webGap(b.gap)}</section>`
    case 'flow':
      return `<section class="rp-block">${webTitle(b.title)}${b.links.length ? webFlow(b) : ''}${webGap(b.gap)}${b.below ? `<p class="rp-note">${b.below === 1 ? 'One row flows' : `${b.below.toLocaleString('en-US')} rows flow`} less than nothing and ${b.below === 1 ? 'is' : 'are'} not drawn.</p>` : ''}</section>`
  }
}

/** The series' colours, by token, in the order a chart's lines take them. */
const SERIES = ['var(--color-orbit)', 'var(--color-v-orange)', 'var(--color-v-green)', 'var(--color-v-purple)']

function webChart(b: Chart): string {
  if (b.type === 'trend') return webTrend(b)
  const points = b.series[0]!.points
  const max = Math.max(0, ...points.flatMap((p) => [p.value ?? 0, p.was ?? 0]).map(Math.abs)) || 1
  const rows = points.map((p) => {
    const w = (Math.abs(p.value ?? 0) / max) * 100
    const was = b.type === 'delta' && p.was !== undefined && p.was !== null ? (Math.abs(p.was) / max) * 100 : null
    const change = b.type === 'delta' ? changeOf({ value: p.value, was: p.was ?? null, ...(b.format ? { format: b.format } : {}) }) : null
    return `<div class="rp-bar-row"><div class="rp-bar-label">${escapeHtml(p.label)}</div><div class="rp-bar-track">${was !== null ? `<div class="rp-bar-was" style="width:${was.toFixed(1)}%"></div>` : ''}<div class="rp-bar" style="width:${w.toFixed(1)}%"></div></div><div class="rp-bar-value">${escapeHtml(amountOf(p.value, b))}${change ? ` <span class="rp-change rp-flat">${escapeHtml(change.text)}</span>` : ''}</div></div>`
  })
  const key = b.type === 'delta' ? `<p class="rp-note"><span class="rp-key rp-key-now"></span>${escapeHtml(b.series[0]!.name)} now <span class="rp-key rp-key-was"></span>in the edition before</p>` : ''
  return `<div class="rp-bars">${rows.join('')}</div>${key}`
}

function webTrend({ series, x, format }: Pick<Chart, 'series' | 'x' | 'format'>): string {
  const amount = (v: number | null) => amountOf(v, { format })
  const W = 640
  const H = 200
  const pad = { l: 48, r: 12, t: 12, b: 28 }
  const values = series.flatMap((s) => s.points.map((p) => p.value)).filter((v): v is number => v !== null)
  if (!values.length) return '<p class="rp-gap">nothing to draw</p>'
  const { lo, hi } = rangeOf(values)
  const n = Math.max(...series.map((s) => s.points.length))
  const px = (i: number) => pad.l + (n <= 1 ? (W - pad.l - pad.r) / 2 : (i / (n - 1)) * (W - pad.l - pad.r))
  const py = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b)
  const lines = series.map((s, si) => {
    const pts = s.points.map((p, i) => (p.value === null ? null : `${px(i).toFixed(1)},${py(p.value).toFixed(1)}`)).filter(Boolean)
    const dots = s.points.map((p, i) => (p.value === null ? '' : `<circle cx="${px(i).toFixed(1)}" cy="${py(p.value).toFixed(1)}" r="2.5" fill="${SERIES[si % SERIES.length]}"><title>${escapeHtml(`${p.label}: ${amount(p.value)}`)}</title></circle>`)).join('')
    return `<polyline fill="none" stroke="${SERIES[si % SERIES.length]}" stroke-width="2" points="${pts.join(' ')}"/>${dots}`
  })
  const first = series[0]!.points
  const labels = [0, n - 1].filter((i, k, all) => all.indexOf(i) === k && first[i]).map((i) => `<text x="${px(i).toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : 'end'}" class="rp-axis">${escapeHtml(first[i]!.label)}</text>`)
  const ticks = [lo, hi].map((v) => `<text x="${pad.l - 6}" y="${(py(v) + 4).toFixed(1)}" text-anchor="end" class="rp-axis">${escapeHtml(amount(v))}</text><line x1="${pad.l}" x2="${W - pad.r}" y1="${py(v).toFixed(1)}" y2="${py(v).toFixed(1)}" class="rp-grid"/>`)
  const legend = series.length > 1 ? `<p class="rp-note">${series.map((s, si) => `<span class="rp-key" style="background:${SERIES[si % SERIES.length]}"></span>${escapeHtml(s.name)}`).join(' ')}</p>` : ''
  const label = `${series.map((s) => s.name).join(', ')} by ${x}`
  return `<svg class="rp-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(label)}">${ticks.join('')}${lines.join('')}${labels.join('')}</svg>${legend}`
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

function mailCell(text: string, tone?: Tone | null): string {
  return tone ? `<td style="${MAIL_TD};color:${MAIL[tone]};font-weight:600">${mailMark(tone)} ${escapeHtml(text)}</td>` : `<td style="${MAIL_TD}">${escapeHtml(text)}</td>`
}

/** The most points of a trend a mail writes a number over and a label under. */
const MAIL_TREND_LABELLED = 12
/** How tall a mail's trend stands, in pixels. */
const MAIL_TREND_HEIGHT = 72

/** A trend in a mail: columns of table cells, one a point, over the range `rangeOf` gives, which it says when that is not from zero. */
function mailTrend(points: readonly ChartPoint[], format?: FieldFormat): string {
  const amount = (v: number | null) => amountOf(v, { format })
  const values = points.map((p) => p.value).filter((v): v is number => v !== null)
  if (!values.length) return mailGap('nothing to draw')
  const { lo, hi } = rangeOf(values)
  const labelled = points.length <= MAIL_TREND_LABELLED
  const pad = points.length <= 24 ? 2 : points.length <= 60 ? 1 : 0
  const columns = points.map((p) => {
    const h = p.value === null ? 0 : Math.max(2, Math.round(((p.value - lo) / (hi - lo || 1)) * MAIL_TREND_HEIGHT))
    return `<td valign="bottom" align="center" title="${escapeHtml(`${p.label}: ${amount(p.value)}`)}" style="padding:0 ${pad}px;font-size:11px;color:${MAIL.soft}">${labelled ? escapeHtml(amount(p.value)) : ''}${h ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse"><tr><td height="${h}" bgcolor="${MAIL.accent}" style="height:${h}px;background:${MAIL.accent};font-size:0;line-height:0">&nbsp;</td></tr></table>` : ''}</td>`
  })
  const under = labelled
    ? `<tr>${points.map((p) => `<td align="center" style="padding:4px 2px 0;border-top:1px solid ${MAIL.edge};font-size:11px;color:${MAIL.soft}">${escapeHtml(p.label)}</td>`).join('')}</tr>`
    : `<tr><td colspan="${points.length}" style="padding:4px 0 0;border-top:1px solid ${MAIL.edge};font-size:11px;color:${MAIL.soft}"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td style="font-size:11px;color:${MAIL.soft}">${escapeHtml(points[0]!.label)}</td><td align="right" style="font-size:11px;color:${MAIL.soft}">${escapeHtml(points[points.length - 1]!.label)}</td></tr></table></td></tr>`
  const said = [...(labelled ? [] : [`From ${amount(Math.min(...values))} to ${amount(Math.max(...values))}.`]), ...(lo !== 0 ? [`Columns start at ${amount(lo)}.`] : [])]
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;table-layout:fixed"><tr>${columns.join('')}</tr>${under}</table>${said.length ? `<p style="margin:4px 0 0;font-size:11px;color:${MAIL.soft}">${escapeHtml(said.join(' '))}</p>` : ''}`
}

function mailScorecard(b: Extract<EditionBlock, { kind: 'scorecard' }>): string {
  const bars = barShares(b.rows)
  const th = [b.label, ...b.columns, ...(b.trend ? [b.trend] : [])].map((c) => `<th align="left" style="${MAIL_TH}">${escapeHtml(c)}</th>`).join('')
  const trs = b.rows.map((r) => {
    const trend = b.trend ? `<td style="${MAIL_TD}"><table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse" title="${escapeHtml(bars(r).map((t) => `${t.label}: ${formatNumber(t.value)}`).join(', '))}"><tr>${bars(r).map((t) => {
      // A zero is a value: it stands as a line on the floor, so a week at nothing is told from a week not read.
      const h = t.value === null ? 0 : Math.max(2, Math.round(t.share * 18))
      const colour = t.tone ? MAIL[t.tone] : MAIL.accent
      return `<td valign="bottom" style="padding:0 1px;height:18px">${h ? `<table role="presentation" cellpadding="0" cellspacing="0" width="7" style="border-collapse:collapse"><tr><td height="${h}" bgcolor="${colour}" style="height:${h}px;width:7px;background:${colour};font-size:0;line-height:0">&nbsp;</td></tr></table>` : `<table role="presentation" cellpadding="0" cellspacing="0" width="7"><tr><td style="width:7px;font-size:0;line-height:0">&nbsp;</td></tr></table>`}</td>`
    }).join('')}</tr></table></td>` : ''
    return `<tr><td style="${MAIL_TD};font-weight:600">${r.tone ? `${mailMark(r.tone)} ` : ''}${escapeHtml(r.label)}</td>${r.cells.map((c) => mailCell(c.text, c.tone)).join('')}${trend}</tr>`
  }).join('')
  const more = b.total > b.rows.length ? `<p style="margin:4px 0;font-size:12px;color:${MAIL.soft}">${b.rows.length} of ${b.total.toLocaleString('en-US')} rows</p>` : ''
  return `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${th}</tr>${trs}</table>${more}`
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
      out.push(`<tr><td colspan="4" style="padding:10px 0 2px;font-size:13px;font-weight:600;border-bottom:1px solid ${MAIL.edge}">${escapeHtml(r.from)} <span style="font-weight:400;color:${MAIL.soft}">${escapeHtml(flowAmount(b.nodes[r.fromAt]!.value, b.format))}</span></td></tr>`)
    }
    const w = Math.max(1, Math.round(r.share * 100))
    out.push(`<tr><td style="padding:2px 8px 2px 12px;font-size:12px;white-space:nowrap">→ ${escapeHtml(r.to)}</td><td width="100%" style="padding:2px 0"><table role="presentation" cellpadding="0" cellspacing="0" width="${w}%"><tr><td bgcolor="${MAIL.accent}" style="background:${MAIL.accent};height:10px;font-size:0;line-height:0">&nbsp;</td></tr></table></td><td align="right" style="padding:2px 0 2px 8px;font-size:12px;white-space:nowrap">${escapeHtml(flowAmount(r.value, b.format))}</td><td align="right" style="padding:2px 0 2px 8px;font-size:12px;white-space:nowrap;color:${MAIL.soft}">${Math.round(r.share * 100)}%</td></tr>`)
  }
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${out.join('')}</table>`
}

function mailEstimate(b: EditionBlock): string {
  const words = estimateWords(b)
  return words ? `<p style="margin:4px 0 12px;font-size:12px;color:${MAIL.soft}">${escapeHtml(words)}</p>` : ''
}

function mailBlock(b: EditionBlock, zone?: string, download: string | null = null): string {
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
        return `<td valign="top" style="padding:12px;border:1px solid ${MAIL.edge};border-top:3px solid ${s.tone ? MAIL[s.tone] : MAIL.edge};background:${MAIL.panel}"><div style="font-size:12px;color:${MAIL.soft}">${s.tone ? `${mailMark(s.tone)} ` : ''}${escapeHtml(s.title)}</div><div style="font-size:22px;font-weight:600">${escapeHtml(amountOf(s.value, s))}</div>${change ? `<div style="font-size:12px;color:${colour}">${escapeHtml(change.text)}</div>` : ''}</td>`
      })
      if (!cells.length) return `${mailTitle(b.title)}${mailGap(b.gap)}`
      // Every row as wide as the mail, its tiles equal; a last row that is short is filled out with nothing.
      const across = tilesAcross(cells.length)
      const rows: string[] = []
      for (let i = 0; i < cells.length; i += across) rows.push(`<tr>${[...cells.slice(i, i + across), ...Array.from({ length: Math.max(0, i + across - cells.length) }, () => '<td></td>')].join('')}</tr>`)
      return `${mailTitle(b.title)}<table role="presentation" cellpadding="0" cellspacing="6" width="100%" style="border-collapse:separate;table-layout:fixed;width:100%">${rows.join('')}</table>${mailGap(b.gap)}`
    }
    case 'table': {
      if (!b.columns.length) return `${mailTitle(b.title)}${mailGap(b.gap)}`
      const th = b.columns.map((c) => `<th align="left" style="${MAIL_TH}">${escapeHtml(c)}</th>`).join('')
      const trs = b.rows.map((r, i) => `<tr>${r.map((c, k) => { const links = b.links?.[i]?.[k]; return links ? `<td style="${MAIL_TD}">${links.map(mailLink).join(' ')}</td>` : mailCell(c, b.tones?.[i]?.[k]) }).join('')}</tr>`).join('')
      const more = b.total > b.rows.length ? `${b.rows.length} of ${b.total.toLocaleString('en-US')} rows` : ''
      // A mail can offer the download only as a link: it opens in the hub, signed in, for whoever may read the edition.
      const get = download ? `<a href="${escapeHtml(download)}" style="color:${MAIL.accent}">Download as Excel</a>` : ''
      const note = more || get ? `<p style="margin:4px 0;font-size:12px;color:${MAIL.soft}">${[more, get].filter(Boolean).join(' · ')}</p>` : ''
      return `${mailTitle(b.title)}<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${th}</tr>${trs}</table>${note}${mailGap(b.gap)}`
    }
    case 'scorecard':
      return `${mailTitle(b.title)}${b.rows.length ? mailScorecard(b) : ''}${mailGap(b.gap)}`
    case 'chart': {
      if (!b.series.length) return `${mailTitle(b.title)}${mailGap(b.gap)}`
      const named = (s: { name: string }) => (b.series.length > 1 ? `<p style="margin:8px 0 2px;font-size:12px;color:${MAIL.soft}">${escapeHtml(s.name)}</p>` : '')
      // A mail client draws no picture it was not sent, so every chart is table cells: a trend as columns, one a point, and the rest as bars, one row a point.
      const series = seriesSaid(b.series, zone)
      if (b.type === 'trend') return `${mailTitle(b.title)}${series.map((s) => `${named(s)}${mailTrend(s.points, b.format)}`).join('')}${mailGap(b.gap)}`
      const blocks = series.map((s) => {
        const max = Math.max(0, ...s.points.flatMap((p) => [p.value ?? 0, p.was ?? 0]).map(Math.abs)) || 1
        const rows = s.points.map((p) => {
          const w = p.value ? Math.max(1, Math.round((Math.abs(p.value) / max) * 100)) : 0
          const change = b.type === 'delta' ? changeOf({ value: p.value, was: p.was ?? null, ...(b.format ? { format: b.format } : {}) }) : null
          return `<tr><td style="padding:2px 8px 2px 0;font-size:12px;white-space:nowrap">${escapeHtml(p.label)}</td><td width="100%" style="padding:2px 0">${w ? `<table role="presentation" cellpadding="0" cellspacing="0" width="${w}%"><tr><td bgcolor="${MAIL.accent}" style="background:${MAIL.accent};height:10px;font-size:0;line-height:0">&nbsp;</td></tr></table>` : ''}</td><td style="padding:2px 0 2px 8px;font-size:12px;white-space:nowrap">${escapeHtml(amountOf(p.value, b))}${change ? ` <span style="color:${MAIL.soft}">${escapeHtml(change.text)}</span>` : ''}</td></tr>`
        })
        return `${named(s)}<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${rows.join('')}</table>`
      })
      return `${mailTitle(b.title)}${blocks.join('')}${mailGap(b.gap)}`
    }
    case 'flow':
      return `${mailTitle(b.title)}${b.links.length ? mailFlow(b) : ''}${mailGap(b.gap)}${b.below ? `<p style="margin:4px 0;font-size:12px;color:${MAIL.soft}">${b.below === 1 ? 'One row flows' : `${b.below.toLocaleString('en-US')} rows flow`} less than nothing and ${b.below === 1 ? 'is' : 'are'} not shown.</p>` : ''}`
  }
}
