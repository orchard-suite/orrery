// What the desk works out of what it reads: the finished runs laid on a
// timeline by day and hour, and which runs each filter asks the hub for.

import type { BatchCounts } from '../shared/api.ts'
import { isFinished, type ActionRun, type ActionRunState } from '../shared/model.ts'
import { day, span } from './format.ts'

/** The states a run ends in. Under way is `queued` and `running`; `awaiting` waits on someone. */
export const FINISHED = ['succeeded', 'failed', 'unknown', 'declined', 'cancelled', 'returned'] as const

/** The filters over what finished: everyone's, the reader's own, what failed or ended unknown, and what changed something. */
export type FinishedFilter = 'everyone' | 'mine' | 'failed' | 'changes'

/** The runs one filter asks the hub for, a page of `limit` at a time, by when each ended, grouped by origin in the reader's time zone. */
export function finishedQuery(filter: FinishedFilter, me: string, limit: number, tz: string): URLSearchParams {
  const q = new URLSearchParams({ state: filter === 'failed' ? 'failed,unknown' : filter === 'changes' ? 'succeeded,failed,unknown' : FINISHED.join(','), limit: String(limit), group: 'origin', order: 'ended', tz })
  if (filter === 'changes') q.set('changed', 'true')
  if (filter === 'mine') q.set('by', me)
  return q
}

/** One hour of a day on the timeline: its label on the reader's clock and what happened in it, newest first. */
export interface Hour<T> {
  hour: string
  /** The same hour as a number, 0 to 23. */
  of: number
  lines: T[]
}

/** A moment's local day as `YYYY-MM-DD`, as the hub names the days it counts. */
function dateOf(t: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}`
}

/** Lines under the local day each happened, then the local hour, newest first. `date` is the day as the hub names it. */
export function timeline<T extends { at: string }>(lines: T[]): { day: string; date: string; hours: Hour<T>[] }[] {
  const days: { day: string; date: string; hours: Hour<T>[] }[] = []
  for (const l of [...lines].sort((a, b) => b.at.localeCompare(a.at))) {
    const t = new Date(l.at)
    const date = dateOf(t)
    const h = t.toLocaleTimeString(undefined, { hour: 'numeric' })
    let today = days.at(-1)
    if (today?.date !== date) days.push((today = { day: day(l.at), date, hours: [] }))
    let hour = today.hours.at(-1)
    if (hour?.hour !== h) today.hours.push((hour = { hour: h, of: t.getHours(), lines: [] }))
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
export function progressOf(r: Pick<ActionRun, 'state' | 'steps' | 'startedAt' | 'decidedAt' | 'createdAt' | 'retryAt' | 'attempt'> & Partial<Pick<ActionRun, 'readyAt'>>, usualSeconds: number | null | undefined, now: number): Progress {
  const since = (iso: string) => Math.max(0, now - Date.parse(iso))
  if (r.state === 'queued') {
    const due = r.retryAt ? Date.parse(r.retryAt) - now : 0
    if (due > 0) {
      const word = r.attempt > 1 ? 'Will try again' : 'Starts later'
      return { word, waits: true, time: `in ${span(due)}`, share: 0, long: false, said: `${word} in ${span(due)}` }
    }
    if (r.readyAt) {
      const time = span(since(r.readyAt))
      return { word: 'Ready to start', waits: true, time, share: 0, long: false, said: `Ready for whoever asked to start it, for ${time}` }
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

/** Whether a run changed something, or tried to: its plan names a thing, or, without one, it stated a change. */
export const changes = (r: Pick<ActionRun, 'plan' | 'statementDigest'>): boolean => (r.plan ? r.plan.counts.length > 0 : !!r.statementDigest)

/** The fewest runs of one action in an hour that are folded into one line. */
export const FOLD = 3

/** Several runs of one action that ended in the same hour, the last to end first, as one line. */
export interface Fold {
  action: string
  runs: ActionRun[]
}

/** An hour's lines, with the runs of one action folded where there are `FOLD` or more. A run that changed something always stands alone. A fold stands where its last run ended. */
export function folded<T extends { kind: string }>(lines: T[], runOf: (l: T) => ActionRun | null): (T | Fold)[] {
  const plain = (l: T): ActionRun | null => {
    const r = runOf(l)
    return r && !changes(r) ? r : null
  }
  const by = new Map<string, ActionRun[]>()
  for (const l of lines) {
    const r = plain(l)
    if (r) by.set(r.action, [...(by.get(r.action) ?? []), r])
  }
  const put = new Set<string>()
  return lines.flatMap((l): (T | Fold)[] => {
    const r = plain(l)
    const runs = r ? by.get(r.action)! : []
    if (!r || runs.length < FOLD) return [l]
    if (put.has(r.action)) return []
    put.add(r.action)
    return [{ action: r.action, runs }]
  })
}

/** Whether a run ended without doing what it was asked, so a reader may have to do something. */
export const broke = (r: Pick<ActionRun, 'state'>): boolean => r.state === 'failed' || r.state === 'unknown'

/** Why a run that ended needs a look, in one line: the step it broke on, else what its backend said, or what a person wrote as they sent it back or declined it. */
export function whyEnded(r: Pick<ActionRun, 'state' | 'steps' | 'summary' | 'label' | 'note'>): string | null {
  if (!broke(r)) return r.state === 'returned' || r.state === 'declined' ? r.note : null
  const step = r.steps.at(-1)?.name
  const said = r.summary ?? r.label
  return step ? `${step} ${r.state === 'failed' ? 'failed' : 'never said how it ended'}` : (said?.split('\n')[0] ?? null)
}

const ENDED: Partial<Record<ActionRunState, string>> = { succeeded: 'Done', failed: 'Failed', unknown: 'Unknown', declined: 'Declined', cancelled: 'Cancelled', returned: 'Sent back' }

/** How a run ended, and how long it ran where it ran for a second or more. */
export function endedWords(r: Pick<ActionRun, 'state' | 'startedAt' | 'finishedAt'>): string {
  const ran = r.startedAt && r.finishedAt ? Date.parse(r.finishedAt) - Date.parse(r.startedAt) : 0
  const word = ENDED[r.state] ?? r.state
  return broke(r) || r.state === 'succeeded' ? `${word}${ran >= 1000 ? `${r.state === 'unknown' ? ' after' : ' in'} ${span(ran)}` : ''}` : word
}

/** Runs that broke the same way on the same thing, as one, the last to end first in each. */
export function alike(runs: ActionRun[], on: (r: ActionRun) => string | null): ActionRun[][] {
  const by = new Map<string, ActionRun[]>()
  for (const r of runs) {
    const key = JSON.stringify([on(r), whyEnded(r)])
    by.set(key, [...(by.get(key) ?? []), r])
  }
  return [...by.values()]
}

/** What a fold says: how many worked, of how many, the things that broke or ran, and how many of those that broke worked later. */
export function foldWords(runs: ActionRun[], on: (r: ActionRun) => string | null): { word: string; broken: number; names: string; later: string | null; settled: boolean } {
  const bad = runs.filter(broke)
  const done = runs.filter((r) => r.state === 'succeeded').length
  const named = [...new Set((bad.length ? bad : runs).flatMap((r) => on(r) ?? []))]
  const most = bad.length ? 2 : 3
  const some = named.length > most + 1 ? named.slice(0, most) : named
  const rest = named.length - some.length
  const names = rest ? `${some.join(', ')} and ${rest.toLocaleString('en-US')} more` : some.join(', ')
  const later = bad.filter((r) => r.workedLater).length
  return {
    word: done === runs.length ? `${done.toLocaleString('en-US')} done` : `${done.toLocaleString('en-US')} of ${runs.length.toLocaleString('en-US')} done`,
    broken: bad.length,
    names,
    later: !later ? null : later < bad.length ? `${later.toLocaleString('en-US')} of ${bad.length.toLocaleString('en-US')} worked later` : bad.length === 1 ? 'It worked later' : bad.length === 2 ? 'Both worked later' : 'All worked later',
    settled: later === bad.length,
  }
}
