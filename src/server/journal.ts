// What the database wrote to `link_journal` since a reader last looked: every
// link added, dropped, or moved, and every entity that came, went, or crossed
// into or out of deleted. A reader keeps the oldest transaction that could
// still have been open at its last look and reads from there, so one that
// commits late is never passed over; reading a row twice must be harmless.
//
// A row stamped with a transaction id the database has not reached was
// carried from another server, one that had counted further, as a database
// restored from a copy carries it. No snapshot here ever shows it as done, so
// a reader that took it would read it on every look: every read leaves it out
// (`CARRIED`), and the pruner lets it go.
//
// A row marked `shown` says an entity's state, hidden flag, or title moved
// without crossing the deleted line. A read leaves those out unless it asks
// for them (`shown`).

import type { Db } from './db.ts'

/** What a journal read runs on: the pool, or a transaction's own connection. */
export type Queryable = Pick<Db, 'query'>

/** A reader that has not looked for this long works everything out afresh: the journal keeps an hour. */
export const STALE_MS = 30 * 60_000
/** How long the journal keeps what moved. */
export const JOURNAL_MS = 60 * 60_000

/** A row the database's own counter has not reached: it was written on another server, never here. */
const CARRIED = 'j.xid >= pg_snapshot_xmax(pg_current_snapshot())'

/** One row of the journal: a link that moved, or, with no relation, an entity that came, went, or crossed into or out of deleted (or, read with `shown`, whose state, hidden flag, or title moved). */
export interface Moved {
  seq: string
  blueprint: string
  key: string
  relation: string | null
  targetBlueprint: string | null
  targetKey: string | null
}

/** The oldest transaction that may still be open: what a reader keeps before it reads the database whole. */
export async function journalHorizon(db: Db): Promise<string> {
  const at = await db.query<{ xmin: string }>('SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin')
  return at.rows[0]!.xmin
}

/** What the database shows now, as a snapshot's text: a reader that keeps it reads only what it did not show. */
export async function journalSnapshot(db: Queryable): Promise<string> {
  const at = await db.query<{ snapshot: string }>('SELECT pg_current_snapshot()::text AS snapshot')
  return at.rows[0]!.snapshot
}

/**
 * Every row no snapshot of `seen` hides from the reader: what a transaction
 * that was still open, or not yet begun, in any of them wrote. A reader that
 * brought everything it keeps past each of `seen` reads each row once, however
 * long an old transaction stays open. With `seen` empty, every row. The
 * snapshot to keep is the one this read was taken in.
 */
export async function journalAfter(db: Queryable, seen: readonly string[], opts: { shown?: boolean } = {}): Promise<{ snapshot: string; moved: Moved[] }> {
  const from = seen.reduce<bigint | null>((least, s) => {
    const xmin = BigInt(s.slice(0, s.indexOf(':')))
    return least === null || xmin < least ? xmin : least
  }, null)
  const rows = await db.query<{ snapshot: string; seq: string | null; blueprint: string | null; key: string | null; relation: string | null; target_blueprint: string | null; target_key: string | null }>(
    `SELECT pg_current_snapshot()::text AS snapshot, j.seq::text AS seq, j.blueprint, j.key, j.relation, j.target_blueprint, j.target_key
     FROM (SELECT 1) AS one LEFT JOIN link_journal j ON j.xid >= $1::xid8 AND NOT ${CARRIED}${opts.shown ? '' : ' AND NOT j.shown'}
       AND NOT coalesce((SELECT bool_and(pg_visible_in_snapshot(j.xid, s::pg_snapshot)) FROM unnest($2::text[]) AS s), false)`,
    [String(from ?? 0n), seen],
  )
  const moved: Moved[] = []
  for (const r of rows.rows) if (r.seq !== null && r.blueprint !== null && r.key !== null) moved.push({ seq: r.seq, blueprint: r.blueprint, key: r.key, relation: r.relation, targetBlueprint: r.target_blueprint, targetKey: r.target_key })
  return { snapshot: rows.rows[0]!.snapshot, moved }
}

/** Every row from `horizon` on, and the horizon to read from next time. */
export async function journalSince(db: Queryable, horizon: string | null, opts: { shown?: boolean } = {}): Promise<{ horizon: string; moved: Moved[] }> {
  const rows = await db.query<{ xmin: string; seq: string | null; blueprint: string | null; key: string | null; relation: string | null; target_blueprint: string | null; target_key: string | null }>(
    `SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin, j.seq::text AS seq, j.blueprint, j.key, j.relation, j.target_blueprint, j.target_key
     FROM (SELECT 1) AS one LEFT JOIN link_journal j ON j.xid >= $1::xid8 AND NOT ${CARRIED}${opts.shown ? '' : ' AND NOT j.shown'}`,
    [horizon ?? '0'],
  )
  const moved: Moved[] = []
  for (const r of rows.rows) if (r.seq !== null && r.blueprint !== null && r.key !== null) moved.push({ seq: r.seq, blueprint: r.blueprint, key: r.key, relation: r.relation, targetBlueprint: r.target_blueprint, targetKey: r.target_key })
  return { horizon: rows.rows[0]!.xmin, moved }
}

/** Lets go of the rows another server wrote, stamped past what this database has counted. How many. */
export async function dropCarried(db: Queryable): Promise<number> {
  return (await db.query(`DELETE FROM link_journal j WHERE ${CARRIED}`)).rowCount ?? 0
}
