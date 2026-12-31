// Watches what the hub refuses for someone who keeps trying: many different
// keys nobody was given from one place, a signed-in caller refused far and
// wide, or a key that was taken away and is used again. One broken client that
// sends the same dead key all day is one thing, so it is never many. What it
// finds is a count an alert reads, a row in the activity log, and a notice to
// the admins; it blocks nobody, since many people can share an address. Each
// hub watches what it answered itself.

import { createHash } from 'node:crypto'
import { record } from './activity.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { recordSuspected, type Suspicion } from './metrics.ts'

const MINUTE = 60_000

export const ABUSE_LIMITS = {
  /** Different keys nobody was given, from one address. */
  keys: { tries: 10, windowMs: 10 * MINUTE },
  /** The same from every address together, for someone who spreads their tries. */
  keysEverywhere: { tries: 100, windowMs: 10 * MINUTE },
  /** Different things one signed-in caller was refused, or that are not there. */
  doors: { tries: 100, windowMs: 10 * MINUTE },
  /** A key that was taken away is told once a day, however often it calls. */
  revoked: { tries: 1, windowMs: 24 * 60 * MINUTE },
} as const
type Limit = keyof typeof ABUSE_LIMITS

/** The most callers kept count of at once, so a flood of addresses never fills the hub's memory. */
const CALLERS_MAX = 20_000
/** The most rows written in ten minutes; the count still holds the rest. */
const ROWS_MAX = 20
const EVERYWHERE = '*'

/** A key the hub gave out once and took back. */
export interface RetiredKey {
  hash: string
  kind: string
  name: string
  source: string | null
  owner: string | null
  retiredAt: string
}

export class Watch {
  private readonly db: Db
  private readonly log: Logger
  private readonly now: () => number
  private readonly seen = new Map<string, { ends: number; things: Set<string>; told: boolean }>()
  private rows = { ends: 0, count: 0 }
  private readonly writing = new Set<Promise<void>>()

  constructor(db: Db, log: Logger, now: () => number = Date.now) {
    this.db = db
    this.log = log
    this.now = now
  }

  /** Lets go of what is remembered of a key a year after it was taken away: whoever still holds it is an unknown caller from then on. */
  async prune(): Promise<void> {
    const gone = await this.db.query(`DELETE FROM retired_keys WHERE retired_at < now() - interval '1 year'`)
    if (gone.rowCount) this.log.info('keys taken away over a year ago forgotten', { keys: gone.rowCount })
  }

  /** A key nobody was given was sent. One that ends by itself (a sign-in's hour, a run's own) is none: an honest caller sends it once more. */
  unknownKey(key: string, address: string | undefined): void {
    const thing = digest(key).slice(0, 16)
    const from = address ?? 'unknown'
    if (this.reaches('keys', from, thing)) this.suspect('keys', { address: from, tries: ABUSE_LIMITS.keys.tries })
    else if (this.reaches('keysEverywhere', EVERYWHERE, thing)) this.suspect('keys', { address: EVERYWHERE, tries: ABUSE_LIMITS.keysEverywhere.tries })
  }

  /** A signed-in caller was refused something, or asked for what is not there. */
  refused(who: { kind: string; name: string; agent?: string }, address: string | undefined, what: string): void {
    if (this.reaches('doors', `${who.kind}:${who.name}`, digest(what).slice(0, 16))) this.suspect('doors', { who: who.name, ...(who.agent ? { agent: who.agent } : {}), address: address ?? 'unknown', tries: ABUSE_LIMITS.doors.tries })
  }

  /** A key that was taken away was used again. */
  revokedKey(key: RetiredKey, address: string | undefined): void {
    if (this.reaches('revoked', key.hash, key.hash)) this.suspect('revoked', { key: key.name, keyKind: key.kind, ...(key.source ? { source: key.source } : {}), ...(key.owner ? { who: key.owner } : {}), revokedAt: key.retiredAt, address: address ?? 'unknown' })
  }

  /** The key the hub gave out and took back, when this is one: its hash is kept a year. */
  async retired(key: string): Promise<RetiredKey | null> {
    const r = (await this.db.query<{ hash: string; kind: string; name: string; source: string | null; owner: string | null; retired_at: Date }>('SELECT hash, kind, name, source, owner, retired_at FROM retired_keys WHERE hash = $1', [digest(key)])).rows[0]
    return r ? { hash: r.hash, kind: r.kind, name: r.name, source: r.source, owner: r.owner, retiredAt: r.retired_at.toISOString() } : null
  }

  /** Resolves once every row it began is written. */
  async settled(): Promise<void> {
    await Promise.all(this.writing)
  }

  /** Notes one thing a caller tried: true the moment the different ones first reach the limit in its window. */
  private reaches(limit: Limit, who: string, thing: string): boolean {
    const { tries, windowMs } = ABUSE_LIMITS[limit]
    const key = `${limit}\n${who}`
    const now = this.now()
    let w = this.seen.get(key)
    if (!w || now >= w.ends) {
      if (!w && this.seen.size >= CALLERS_MAX) {
        for (const [k, v] of this.seen) if (now >= v.ends) this.seen.delete(k)
        if (this.seen.size >= CALLERS_MAX) return false
      }
      this.seen.set(key, (w = { ends: now + windowMs, things: new Set(), told: false }))
    }
    if (w.told) return false
    w.things.add(thing)
    if (w.things.size < tries) return false
    w.told = true
    w.things.clear()
    return true
  }

  private suspect(kind: Suspicion, detail: Record<string, unknown>): void {
    recordSuspected(kind)
    this.log.warn('abuse suspected', { kind, ...detail })
    const now = this.now()
    if (now >= this.rows.ends) this.rows = { ends: now + 10 * MINUTE, count: 0 }
    if (++this.rows.count > ROWS_MAX) return
    const written = record(this.db, 'abuse.suspected', null, null, null, { kind, ...detail }, new Date(now), 'refused')
      .catch((error: unknown) => this.log.error('abuse suspected and not written to the activity log', { kind, error }))
      .finally(() => this.writing.delete(written))
    this.writing.add(written)
  }
}

function digest(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}
