// What the desk works out of what it reads: the finished runs laid on a
// timeline by day and hour, and which runs each filter asks the hub for.

import { day } from './format.ts'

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
