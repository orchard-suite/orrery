// The time a dataset is read over (ORY-3012). A query names a range; the hub
// reads it here, the one place a range becomes the bounds its tool is called
// with: rounded out to whole steps, so readers who ask nearly the same span
// share one answer, and named by a key that answer is kept under. The same
// range is the span a source read as its changes reads (ORY-3013).

import { parseDuration } from './model.ts'
import type { QueryRange, ReadRange } from './api.ts'

/** The span a ranged dataset reads when a query names none, unless the dataset says. */
export const RANGE_LAST = '24h'
/** The most points one range is cut into: a longer span takes a wider step. */
export const RANGE_POINTS_MAX = 2000
/** The steps a range takes when it names none, from fine to coarse: the first that cuts the span into at most `RANGE_POINTS_AIM` points. */
const STEPS = ['10s', '30s', '1m', '5m', '15m', '30m', '1h', '3h', '6h', '12h', '1d', '7d'] as const
const RANGE_POINTS_AIM = 300
/** The finest step a range takes. */
const STEP_MIN_MS = 10_000

export class BadRange extends Error {}

/** What a dataset declares of its range: the span and step read when a query names neither. */
export interface RangeDefaults {
  last?: string
  step?: string
}

/** A duration as the shortest exact words for it, such as `5m` or `90s`. */
export function durationWords(ms: number): string {
  for (const [unit, size] of [['w', 604_800_000], ['d', 86_400_000], ['h', 3_600_000], ['m', 60_000], ['s', 1000]] as const) if (ms % size === 0) return `${ms / size}${unit}`
  return `${ms}ms`
}

function duration(text: string, what: string): number {
  try {
    return parseDuration(text)
  } catch {
    throw new BadRange(`${what} is a duration, such as 5m, 1h, or 7d: not "${text}"`)
  }
}

function moment(text: string, what: string, now: number): number {
  if (text === 'now') return now
  const at = Date.parse(text)
  if (Number.isNaN(at)) throw new BadRange(`${what} is an ISO time, such as 2026-03-31T00:00:00Z, or now: not "${text}"`)
  return at
}

/** Where a range starts: a time, or a span back from `to`. */
function startOf(text: string, to: number, now: number): number {
  return /^\d+(\.\d+)?\s*(ms|s|m|h|d|w)$/.test(text.trim()) ? to - duration(text, 'from') : moment(text, 'from', now)
}

/**
 * The bounds a range reads: `from` and `to` rounded out to whole steps of
 * the epoch, and the step. `from` is a time, or a span back from `to`; `to`
 * is a time, or now when left out. Left out, the range is the dataset's own
 * `last`, and the step the first of the usual steps that cuts the span into
 * a few hundred points, never finer than the dataset's own `step`. Refused when it ends before
 * it starts, or cuts into more than `RANGE_POINTS_MAX` points.
 */
export function readRange(asked: QueryRange | undefined, defaults: RangeDefaults = {}, now = Date.now()): ReadRange {
  const to = asked?.to ? moment(asked.to, 'to', now) : now
  const fromText = asked?.from ?? defaults.last ?? RANGE_LAST
  const from = startOf(fromText, to, now)
  if (!(from < to)) throw new BadRange('A range ends after it starts: from is before to')
  // A step left out is the first usual one that cuts the span into a few hundred points, and never finer than the dataset's own.
  const usual = parseDuration(STEPS.find((s) => (to - from) / parseDuration(s) <= RANGE_POINTS_AIM) ?? STEPS[STEPS.length - 1]!)
  const step = asked?.step ? duration(asked.step, 'step') : Math.max(usual, defaults.step ? duration(defaults.step, 'the dataset\'s step') : 0)
  if (step < STEP_MIN_MS) throw new BadRange(`A step is ${durationWords(STEP_MIN_MS)} at least`)
  const start = Math.floor(from / step) * step
  const end = Math.ceil(to / step) * step
  if ((end - start) / step > RANGE_POINTS_MAX) throw new BadRange(`A range is cut into ${RANGE_POINTS_MAX} steps at most: widen the step or narrow the range`)
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString(), step: durationWords(step) }
}

/** The span a source read as its changes reads when neither a period nor a range names one (ORY-3013). */
export const CHANGES_LAST = '30d'

/**
 * The span a source read as its changes reads (ORY-3013): a report's period
 * when it is read for one, else the range a query names, `from` a time or a
 * span back from `to`, `to` a time or now; else the last `CHANGES_LAST`. Not
 * rounded: a change is read where it happened. A range's step is passed over.
 */
export function changeSpan(asked: QueryRange | undefined, period: { start: Date; end: Date } | undefined, now = Date.now()): { from: Date; to: Date } {
  if (period) return { from: period.start, to: period.end }
  const to = asked?.to ? moment(asked.to, 'to', now) : now
  const fromText = asked?.from ?? CHANGES_LAST
  const from = startOf(fromText, to, now)
  if (!(from < to)) throw new BadRange('A span ends after it starts: from is before to')
  return { from: new Date(from), to: new Date(to) }
}

/**
 * The range a dataset that takes one reads when its query is read for a
 * report's period: up to the period's end, from the query's own `from` (a
 * time, or a span back from the end, such as the 12 weeks a number is worked
 * over) else from the period's start, at the query's own step. Read for no
 * period, it is the query's own.
 */
export function periodRange(asked: QueryRange | undefined, period: { start: Date; end: Date } | undefined): QueryRange | undefined {
  if (!period) return asked
  return { from: asked?.from ?? period.start.toISOString(), to: period.end.toISOString(), ...(asked?.step ? { step: asked.step } : {}) }
}

/** The name a range's answer is kept under. */
export const rangeKey = (r: ReadRange): string => `${r.from}/${r.to}/${r.step}`
