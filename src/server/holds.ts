// Held entities (ORY-2005): a new entity of a blueprint the access policy
// holds waits for a person to vet it. Every hub keeps the rows that still
// withhold something in memory, as one snapshot replaced whole on each change,
// so `visibility.ts` reads them on every view without a query. A change on one
// hub is told to the others like a definition's (`0070-entity-holds.sql`).

import type pg from 'pg'
import { entityId, type EntityRef } from '../shared/model.ts'
import type { HeldEntity } from '../shared/api.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'

/** How one entity is held: waiting, or released to some audiences only. */
export interface Hold {
  heldAt: string
  /** Null while it waits; the audiences it was released to once a person released it to some. */
  releasedTo: readonly string[] | null
  /** While it waits again: who the version released before it still serves (ORY-2005 point 5), `to` null for everyone. */
  prior?: { to: readonly string[] | null }
}

/** An entity to hold, and whether it is held again: a change to one that was open, which keeps serving what was released. */
export interface HoldRef extends EntityRef {
  again?: boolean
}

/** The version a re-held entity still serves: who it is released to, and its values as a person released them, null when none were kept. */
export interface PriorVersion {
  to: readonly string[] | null
  values: Record<string, unknown> | null
}

/** Every entity that withholds something from someone, by blueprint, then by id. Replaced whole on each change, never changed in place. */
export type HoldSnapshot = ReadonlyMap<string, ReadonlyMap<string, Hold>>

const EMPTY: HoldSnapshot = new Map()

/** What a release did: the hold as it was, and who it is open to now. */
export interface Released {
  ref: EntityRef
  heldAt: string
  /** Null: everyone the blueprint lets in. */
  to: string[] | null
}

export class Holds {
  private current: HoldSnapshot = EMPTY
  private readonly db: Db
  private readonly log: Logger

  constructor(db: Db, log: Logger) {
    this.db = db
    this.log = log
  }

  /** What is held now. The same object until something is held or released. */
  snapshot(): HoldSnapshot {
    return this.current
  }

  /** Reads every hold that still withholds something: one that waits, or one released to some audiences only. */
  async load(): Promise<void> {
    const rows = await this.db.query<{ blueprint: string; key: string; held_at: Date; released_to: string[] | null; released_at: Date | null; prior: boolean; prior_to: string[] | null }>(
      'SELECT blueprint, key, held_at, released_at, released_to, prior, prior_to FROM entity_holds WHERE released_at IS NULL OR released_to IS NOT NULL',
    )
    const next = new Map<string, Map<string, Hold>>()
    for (const r of rows.rows) {
      let of = next.get(r.blueprint)
      if (!of) next.set(r.blueprint, (of = new Map()))
      of.set(entityId(r), { heldAt: r.held_at.toISOString(), releasedTo: r.released_at ? r.released_to : null, ...(!r.released_at && r.prior ? { prior: { to: r.prior_to } } : {}) })
    }
    this.current = next.size ? next : EMPTY
    this.log.debug('holds read', { blueprints: next.size, entities: rows.rows.length })
  }

  /**
   * Holds these entities, in the writer's transaction: a new entity of a held
   * blueprint, or one a source marked to be vetted again. One held again
   * waits as a new version, and the version released before it keeps
   * serving whoever it was released to (ORY-2005 point 5): one with no row
   * was open to everyone; one released keeps its audiences and the values
   * a person released; one still waiting keeps the version it already
   * served. The snapshot takes them at once, before the commit, so no read
   * on this hub sees them open in between; a write that rolls back leaves a
   * hold on nothing, which withholds nothing.
   */
  async hold(client: pg.PoolClient, refs: HoldRef[], at: Date): Promise<void> {
    if (!refs.length) return
    const rows = await client.query<{ blueprint: string; key: string; prior: boolean; prior_to: string[] | null }>(
      `INSERT INTO entity_holds AS h (blueprint, key, held_at, prior) SELECT * FROM unnest($1::text[], $2::text[], $3::timestamptz[], $4::boolean[])
       ON CONFLICT (blueprint, key) DO UPDATE SET held_at = EXCLUDED.held_at,
         prior = EXCLUDED.prior AND (h.released_at IS NOT NULL OR h.prior),
         prior_to = CASE WHEN NOT EXCLUDED.prior THEN NULL WHEN h.released_at IS NOT NULL THEN h.released_to ELSE h.prior_to END,
         prior_values = CASE WHEN NOT EXCLUDED.prior THEN NULL WHEN h.released_at IS NOT NULL THEN h.released_values ELSE h.prior_values END,
         released_at = NULL, released_by = NULL, released_to = NULL, released_values = NULL
       RETURNING blueprint, key, prior, prior_to`,
      [refs.map((r) => r.blueprint), refs.map((r) => r.key), refs.map(() => at), refs.map((r) => !!r.again)],
    )
    const next = new Map<string, Map<string, Hold>>([...this.current].map(([bp, of]) => [bp, new Map(of)]))
    for (const r of rows.rows) {
      let of = next.get(r.blueprint)
      if (!of) next.set(r.blueprint, (of = new Map()))
      of.set(entityId(r), { heldAt: at.toISOString(), releasedTo: null, ...(r.prior ? { prior: { to: r.prior_to } } : {}) })
    }
    this.current = next
    this.log.info('entities held for vetting', { entities: refs.map(entityId) })
  }

  /**
   * Releases one held entity to everyone its blueprint lets in (`to` null),
   * or to the audiences named. Null when it is not held, or was already
   * released the same way.
   */
  async release(ref: EntityRef, to: string[] | null, by: string, values: Record<string, unknown>): Promise<Released | null> {
    const row = await this.db.query<{ held_at: Date; released_at: Date | null; released_to: string[] | null }>('SELECT held_at, released_at, released_to FROM entity_holds WHERE blueprint = $1 AND key = $2', [ref.blueprint, ref.key])
    const was = row.rows[0]
    if (!was) return null
    const sorted = to ? [...new Set(to)].sort() : null
    if (was.released_at && JSON.stringify(was.released_to ? [...was.released_to].sort() : null) === JSON.stringify(sorted)) return null
    await this.db.query('UPDATE entity_holds SET released_at = now(), released_by = $3, released_to = $4, released_values = $5, prior = false, prior_to = NULL, prior_values = NULL WHERE blueprint = $1 AND key = $2', [ref.blueprint, ref.key, by, sorted, JSON.stringify(values)])
    await this.load()
    return { ref, heldAt: was.held_at.toISOString(), to: sorted }
  }

  /** The version a re-held entity still serves, or null when it serves none: new, or no longer held. */
  async prior(ref: EntityRef): Promise<PriorVersion | null> {
    const row = (await this.db.query<{ prior_to: string[] | null; prior_values: Record<string, unknown> | null }>('SELECT prior_to, prior_values FROM entity_holds WHERE blueprint = $1 AND key = $2 AND released_at IS NULL AND prior', [ref.blueprint, ref.key])).rows[0]
    return row ? { to: row.prior_to, values: row.prior_values } : null
  }

  /**
   * What waits on these blueprints, oldest first, with each entity's title
   * and owner, for the list a person releases from. An entity no longer
   * active or missing waits for nothing.
   */
  async waiting(blueprints: string[]): Promise<HeldEntity[]> {
    if (!blueprints.length) return []
    const rows = await this.db.query<{ blueprint: string; key: string; title: string; owner: string; held_at: Date }>(
      `SELECT h.blueprint, h.key, e.title, e.owner, h.held_at FROM entity_holds h JOIN entities e ON e.blueprint = h.blueprint AND e.key = h.key
       WHERE h.released_at IS NULL AND h.blueprint = ANY($1::text[]) AND e.state IN ('active', 'missing') ORDER BY h.held_at, h.blueprint, h.key`,
      [blueprints],
    )
    return rows.rows.map((r) => ({ blueprint: r.blueprint, key: r.key, title: r.title, owner: r.owner, heldAt: r.held_at.toISOString() }))
  }
}
