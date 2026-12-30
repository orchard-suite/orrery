// What the desk works out of what it reads: the finished runs laid on a
// timeline by day and hour, and which runs each filter asks the hub for.

import type { BatchCounts } from '../shared/api.ts'
import { isFinished, type ActionRun, type ActionRunState } from '../shared/model.ts'
import { day, span } from './format.ts'

/** The states a run ends in. Under way is `queued` and `running`; `awaiting` waits on someone. */
export const FINISHED = ['succeeded', 'failed', 'unknown', 'declined', 'cancelled', 'returned'] as const

/** The filters over what finished: everyone's, the reader's own, and what failed or ended unknown. */
export type FinishedFilter = 'everyone' | 'mine' | 'failed'

/** The runs one filter asks the hub for, a page of `limit` at a time, grouped by origin in the reader's time zone. */
export function finishedQuery(filter: FinishedFilter, me: string, limit: number, tz: string): URLSearchParams {
  const q = new URLSearchParams({ state: filter === 'failed' ? 'failed,unknown' : FINISHED.join(','), limit: String(limit), group: 'origin', tz })
  if (filter === 'mine') q.set('by', me)
  return q
}

/** One hour of a day on the timeline: its label on the reader's clock and what happened in it, newest first. */
export interface Hour<T> {
  hour: string
  lines: T[]
}

/** Lines under the local day each happened, then the local hour, newest first. */
export function timeline<T extends { at: string }>(lines: T[]): { day: string; hours: Hour<T>[] }[] {
  const days: { day: string; hours: Hour<T>[] }[] = []
  for (const l of [...lines].sort((a, b) => b.at.localeCompare(a.at))) {
    const d = day(l.at)
    const h = new Date(l.at).toLocaleTimeString(undefined, { hour: 'numeric' })
    let today = days.at(-1)
    if (today?.day !== d) days.push((today = { day: d, hours: [] }))
    let hour = today.hours.at(-1)
    if (hour?.hour !== h) today.hours.push((hour = { hour: h, lines: [] }))
    hour.lines.push(l)
  }
  return days
}

/** Half the runs that work take longer than usual, so one is running long only this far past it. */
const LONG = 1.5
/** And never by less than this, so a run of a few seconds is not called long for a slow start. */
const LONG_MS = 30_000

/** How far one run under way is, as its row says it. */
export interface Progress {
  /** The step it is on, or what it waits for. */
  word: string
  /** The icon the backend named for that step. */
  icon?: string
  /** It has not started: it waits its turn, or for its next try. */
  waits: boolean
  /** How long it has run, against how long its action usually takes where the hub knows. */
  time: string
  /** The part of the usual time that has gone, from 0 to 1. Null where nothing says how long it takes. It is time, never work done. */
  share: number | null
  /** It is well past its usual time. */
  long: boolean
  /** The whole of it as a sentence, for a screen reader and a hover. */
  said: string
}

/** How far a run is, from its newest step and its action's usual time. */
export function progressOf(r: Pick<ActionRun, 'state' | 'steps' | 'startedAt' | 'decidedAt' | 'createdAt' | 'retryAt' | 'attempt'>, usualSeconds: number | null | undefined, now: number): Progress {
  const since = (iso: string) => Math.max(0, now - Date.parse(iso))
  if (r.state === 'queued') {
    const due = r.retryAt ? Date.parse(r.retryAt) - now : 0
    if (due > 0) {
      const word = r.attempt > 1 ? 'Will try again' : 'Starts later'
      return { word, waits: true, time: `in ${span(due)}`, share: 0, long: false, said: `${word} in ${span(due)}` }
    }
    const time = span(since(r.decidedAt ?? r.createdAt))
    return { word: 'Waiting its turn', waits: true, time, share: 0, long: false, said: `Waiting its turn for ${time}` }
  }
  const step = r.steps.at(-1)
  const word = step?.name ?? 'Running'
  const ran = since(r.startedAt ?? r.createdAt)
  const usual = usualSeconds ? usualSeconds * 1000 : null
  const long = usual !== null && ran > Math.max(usual * LONG, usual + LONG_MS)
  const said = `${step ? `On the step ${word}, running` : 'Running'} for ${span(ran)}${usual === null ? '' : long ? `, longer than its usual ${span(usual)}` : `, and it usually takes ${span(usual)}`}`
  return { word, ...(step?.icon ? { icon: step.icon } : {}), waits: false, time: usual === null ? span(ran) : `${span(ran)} of ~${span(usual)}`, share: usual === null ? null : Math.min(1, ran / usual), long, said }
}

/** The states a tally's bar is drawn in: what ended, then what runs. What waits is the bar's empty part. */
const TALLIED: ActionRunState[] = ['succeeded', 'failed', 'unknown', 'declined', 'cancelled', 'returned', 'running']

/** How far many runs asked as one are: how many ended, of how many, how many failed, and the parts of the bar. */
export function tallyOf(counts: BatchCounts): { ended: number; total: number; failed: number; parts: { state: ActionRunState; share: number }[] } {
  const all = Object.entries(counts) as [ActionRunState, number][]
  const sum = (of: [ActionRunState, number][]) => of.reduce((n, [, c]) => n + c, 0)
  const total = sum(all)
  return {
    ended: sum(all.filter(([s]) => isFinished(s))),
    total,
    failed: counts.failed ?? 0,
    parts: TALLIED.flatMap((state) => (counts[state] ? [{ state, share: counts[state] / total }] : [])),
  }
}
