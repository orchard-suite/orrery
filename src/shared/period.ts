// A named calendar period a report edition covers (ORY-5012): a day
// (`2026-12-05`), a week (`2026-W10`, ISO weeks, Monday first), a month
// (`2026-03`), or a quarter (`2026-Q1`), on the clock of one time zone. This is the one reading of a
// period: its key, where it starts and ends, the one before it, the one that
// last closed, the one a report's run asks for (`asked`), and its words. Both
// sides use it.

import { dayOf } from './day.ts'

export const PERIOD_KINDS = ['day', 'week', 'month', 'quarter'] as const
export type PeriodKind = (typeof PERIOD_KINDS)[number]

export interface Period {
  kind: PeriodKind
  /** `2026-12-05`, `2026-W10`, `2026-03`, or `2026-Q1`. */
  key: string
  /** The moment it began, at midnight on its first day in its zone. */
  start: Date
  /** The moment the next began: a period holds every moment before it. */
  end: Date
}

/** What a period's key looks like: a day, a month, a quarter, or an ISO week. */
export const PERIOD_KEY = /^\d{4}-(\d{2}-\d{2}|\d{2}|Q[1-4]|W\d{2})$/

/** How a person writes each kind of period's key, for the words that ask for one. */
export const PERIOD_EXAMPLES = 'a day as 2026-03-05, a week as 2026-W10, a month as 2026-03, or a quarter as 2026-Q1'

/** The word a report's run names the period under way by: the one its clock falls in when it was asked, read so far. */
export const CURRENT_PERIOD = 'current'

/** What a report's publish or preview takes as its period: a key, or the word for the one under way. */
export const PERIOD_ASKED = new RegExp(`^(?:${CURRENT_PERIOD}|${PERIOD_KEY.source.slice(1, -1)})$`)

/** The names a query uses for the period a report is published for, in a condition's value. */
export const PERIOD_NAMES = ['@period', '@periodStart', '@periodEnd'] as const
/** The columns a query shows them in. */
export const PERIOD_COLUMNS = [
  { id: '$period', title: 'Period' },
  { id: '$period_start', title: 'Period start' },
  { id: '$period_end', title: 'Period end' },
] as const

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')

/** Midnight in `zone` at the start of a calendar date. */
function midnight(y: number, m: number, d: number, zone: string): Date {
  const date = `${y}-${pad(m)}-${pad(d)}`
  const noon = Date.UTC(y, m - 1, d, 12)
  for (const shift of [0, -1, 1]) {
    const day = dayOf(new Date(noon + shift * 12 * 3_600_000), zone)
    if (day.date === date) return day.startedAt
  }
  return dayOf(new Date(noon), zone).startedAt
}

/** The calendar date `at` falls on in `zone`. */
function dateIn(at: Date, zone: string): { y: number; m: number; d: number } {
  const [y, m, d] = dayOf(at, zone).date.split('-').map(Number)
  return { y: y!, m: m!, d: d! }
}

/** The ISO week a date falls in: its year (which may not be the date's), its number, and its Monday. */
function isoWeek(y: number, m: number, d: number): { year: number; week: number; monday: { y: number; m: number; d: number } } {
  const t = new Date(Date.UTC(y, m - 1, d))
  const weekday = (t.getUTCDay() + 6) % 7
  const monday = new Date(t.getTime() - weekday * 86_400_000)
  const thursday = new Date(monday.getTime() + 3 * 86_400_000)
  const year = thursday.getUTCFullYear()
  const first = new Date(Date.UTC(year, 0, 4))
  const firstMonday = new Date(first.getTime() - ((first.getUTCDay() + 6) % 7) * 86_400_000)
  const week = Math.round((monday.getTime() - firstMonday.getTime()) / (7 * 86_400_000)) + 1
  return { year, week, monday: { y: monday.getUTCFullYear(), m: monday.getUTCMonth() + 1, d: monday.getUTCDate() } }
}

/** The kind of period a key names, or null when it names none. */
export function periodKindOf(key: string): PeriodKind | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return 'day'
  if (/^\d{4}-W\d{2}$/.test(key)) return 'week'
  if (/^\d{4}-\d{2}$/.test(key)) return 'month'
  if (/^\d{4}-Q[1-4]$/.test(key)) return 'quarter'
  return null
}

/** The period a key names, in `zone`; null when it names none, such as `2026-13`, `2026-02-30`, or `2026-W54`. */
export function parsePeriod(key: string, zone: string): Period | null {
  const kind = periodKindOf(key)
  if (!kind) return null
  const y = Number(key.slice(0, 4))
  if (kind === 'day') {
    const m = Number(key.slice(5, 7))
    const d = Number(key.slice(8))
    const at = new Date(Date.UTC(y, m - 1, d))
    if (at.getUTCFullYear() !== y || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return null
    const next = new Date(at.getTime() + 86_400_000)
    return { kind, key, start: midnight(y, m, d, zone), end: midnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), zone) }
  }
  if (kind === 'month') {
    const m = Number(key.slice(5))
    if (m < 1 || m > 12) return null
    return { kind, key, start: midnight(y, m, 1, zone), end: m === 12 ? midnight(y + 1, 1, 1, zone) : midnight(y, m + 1, 1, zone) }
  }
  if (kind === 'quarter') {
    const q = Number(key.slice(6))
    const m = (q - 1) * 3 + 1
    return { kind, key, start: midnight(y, m, 1, zone), end: q === 4 ? midnight(y + 1, 1, 1, zone) : midnight(y, m + 3, 1, zone) }
  }
  const w = Number(key.slice(6))
  const jan4 = isoWeek(y, 1, 4)
  const monday = new Date(Date.UTC(jan4.monday.y, jan4.monday.m - 1, jan4.monday.d) + (w - 1) * 7 * 86_400_000)
  if (w < 1 || isoWeek(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate()).year !== y) return null
  const next = new Date(monday.getTime() + 7 * 86_400_000)
  return { kind, key, start: midnight(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate(), zone), end: midnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), zone) }
}

/** The period of a kind that `at` falls in, in `zone`. */
export function periodOf(kind: PeriodKind, at: Date, zone: string): Period {
  const { y, m, d } = dateIn(at, zone)
  if (kind === 'day') return parsePeriod(`${y}-${pad(m)}-${pad(d)}`, zone)!
  if (kind === 'month') return parsePeriod(`${y}-${pad(m)}`, zone)!
  if (kind === 'quarter') return parsePeriod(`${y}-Q${Math.floor((m - 1) / 3) + 1}`, zone)!
  const w = isoWeek(y, m, d)
  return parsePeriod(`${w.year}-W${pad(w.week)}`, zone)!
}

/** The period just before this one, of the same kind. */
export function previousPeriod(p: Period, zone: string): Period {
  return periodOf(p.kind, new Date(p.start.getTime() - 1), zone)
}

/** The last period of a kind to close by `now`: the one before the period `now` falls in. */
export function lastClosed(kind: PeriodKind, now: Date, zone: string): Period {
  return previousPeriod(periodOf(kind, now, zone), zone)
}

/**
 * The period a report's run covers (ORY-5022), worked out on the clock of the moment it
 * was asked (`at`) in `zone`: a key names itself; the word `current` names the
 * period of the layout's kind that `at` falls in; nothing names the one of that
 * kind that last closed by `at`. Null where nothing is asked and the layout
 * covers no kind of period, so it reads today. A string is why it names none.
 */
export function asked(value: string, covers: PeriodKind | null, at: Date, zone: string): Period | null | string {
  const word = value.trim()
  if (word === CURRENT_PERIOD) return covers ? periodOf(covers, at, zone) : `"${CURRENT_PERIOD}" names the period under way, and this layout covers no kind of period: say covers: day, week, month, or quarter`
  if (word) return parsePeriod(word, zone) ?? `"${word}" names no period: write ${PERIOD_EXAMPLES}, or ${CURRENT_PERIOD} for the one under way`
  return covers ? lastClosed(covers, at, zone) : null
}

/** Whether a period has ended by `now`. */
export function closed(p: Period, now: Date): boolean {
  return p.end.getTime() <= now.getTime()
}

/** A period in words: "March 5, 2026", "March 2026", "Q1 2026", "Week 10 of 2026". */
export function periodWords(key: string): string {
  const kind = periodKindOf(key)
  if (kind === 'day') return `${MONTHS[Number(key.slice(5, 7)) - 1] ?? key.slice(5, 7)} ${Number(key.slice(8))}, ${key.slice(0, 4)}`
  if (kind === 'month') return `${MONTHS[Number(key.slice(5)) - 1] ?? key.slice(5)} ${key.slice(0, 4)}`
  if (kind === 'quarter') return `${key.slice(5)} ${key.slice(0, 4)}`
  if (kind === 'week') return `Week ${Number(key.slice(6))} of ${key.slice(0, 4)}`
  return key
}

/** The names a report's words may hold of the period its edition covers, as `{{ period.<name> }}` (ORY-5023). */
export const PERIOD_WORDS = ['name', 'month', 'previous_month', 'year'] as const
export type PeriodWord = (typeof PERIOD_WORDS)[number]

/**
 * What each of `PERIOD_WORDS` says of a period, by its key: its name as an
 * edition's head says it, the month it starts in and the month before that,
 * and the year its key names.
 */
export function periodSaid(key: string): Readonly<Record<PeriodWord, string>> {
  const start = parsePeriod(key, 'UTC')?.start
  const m = start ? start.getUTCMonth() : 0
  return { name: periodWords(key), month: start ? MONTHS[m]! : '', previous_month: start ? MONTHS[(m + 11) % 12]! : '', year: key.slice(0, 4) }
}

/** The values the period names stand for: its key, and its start and end as ISO times. */
export function periodValues(p: Period): Readonly<Record<(typeof PERIOD_NAMES)[number], string>> {
  return { '@period': p.key, '@periodStart': p.start.toISOString(), '@periodEnd': p.end.toISOString() }
}

/** Whether a filter, a view, or a column list names the period: then it reads the catalog as it is, with the period filled in. */
export function namesPeriod(x: unknown): boolean {
  const text = JSON.stringify(x ?? null)
  return PERIOD_NAMES.some((n) => text.includes(`"${n}"`)) || PERIOD_COLUMNS.some((c) => text.includes(`"${c.id}"`))
}

/** A filter or a view with every period name in it filled in with the period's value. */
export function withPeriod<T>(x: T, p: Period): T {
  const values: Record<string, string> = periodValues(p)
  const fill = (v: unknown): unknown => {
    if (typeof v === 'string') return v in values ? values[v] : v
    if (Array.isArray(v)) return v.map(fill)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
    return v
  }
  return fill(x) as T
}

/** What a period column holds for a period, by the column's id; undefined for any other column. */
export function periodColumnValue(id: string, p: Period): string | undefined {
  if (id === '$period') return p.key
  if (id === '$period_start') return p.start.toISOString()
  if (id === '$period_end') return p.end.toISOString()
  return undefined
}
