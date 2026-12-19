// Which of a report's editions stands for it, and the order its editions are
// listed in (ORY-5012). Editions are numbered in publish order, but a report
// that covers periods reads by period: a past period published late takes the
// next number and still lies in its own place. Every reader of "the newest
// edition" (the report page, the list, the shelves, the editor, the mail,
// `get_report`, the REST reads, the section reader, and the report's own
// record) asks here and nowhere else.

import { parsePeriod } from './period.ts'

/** What placing an edition reads of it. */
export interface Placed {
  number: number
  period?: string | null
  revision?: number | null
  publishedAt: string | Date
}

/** Where an edition lies in time: the start of the period it covers, else when it was published. */
export function placeOf(e: Pick<Placed, 'period' | 'publishedAt'>): string {
  const published = typeof e.publishedAt === 'string' ? e.publishedAt : e.publishedAt.toISOString()
  return e.period ? (parsePeriod(e.period, 'UTC')?.start.toISOString() ?? published) : published
}

/**
 * The editions newest first: a report that covers no period by number; one
 * that covers periods by where each lies, the newest period first and its
 * revisions under it, the newest first. An edition that covers no period
 * beside ones that do lies where it was published.
 */
export function inOrder<T extends Placed>(editions: readonly T[]): T[] {
  if (!editions.some((e) => e.period)) return editions.slice().sort((a, b) => b.number - a.number)
  const at = new Map(editions.map((e) => [e, placeOf(e)]))
  return editions.slice().sort((a, b) => at.get(b)!.localeCompare(at.get(a)!) || b.number - a.number)
}

/** The edition that stands for a report: the newest revision of its newest period where it covers periods, else its highest number; undefined where it has none. */
export function standing<T extends Placed>(editions: readonly T[]): T | undefined {
  return inOrder(editions)[0]
}

/** The edition that stands for each period, by key: its newest revision. */
export function standingOfPeriods<T extends Placed>(editions: readonly T[]): Map<string, T> {
  const out = new Map<string, T>()
  for (const e of inOrder(editions)) if (e.period && !out.has(e.period)) out.set(e.period, e)
  return out
}

/** The editions in order, each period once by the revision that stands for it with its older revisions under it, the newest first. */
export function byPeriod<T extends Placed>(editions: readonly T[]): { stands: T; older: T[] }[] {
  const out: { stands: T; older: T[] }[] = []
  const of = new Map<string, { stands: T; older: T[] }>()
  for (const e of inOrder(editions)) {
    const group = e.period ? of.get(e.period) : undefined
    if (group) group.older.push(e)
    else {
      const made = { stands: e, older: [] as T[] }
      out.push(made)
      if (e.period) of.set(e.period, made)
    }
  }
  return out
}
