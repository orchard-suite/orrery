// The history of every stored value and link (ORY-3004). The database writes
// it (`0073-value-history.sql`): a row for each layer entry whose value moved,
// a row when an entity's state moved, and a row each time a link comes or
// goes. This keeps the rest: it seeds once what stood before the triggers
// began, takes a source's dated observations of the past (a backfill), lets
// go of what retention no longer keeps, and builds, in Postgres, the rows the
// catalog held at a moment for `past.ts`. It keeps layers, never which one
// wins: that is worked out as the past is read.

import type { BackfillResponse, HistoryObservation } from '../shared/api.ts'
import { TITLE_FIELD, type EntityRef, type EntityState, type RunError, type Source } from '../shared/model.ts'
import type { Db } from './db.ts'
import type { Runner } from './derive.ts'
import type { Logger } from './log.ts'
import { timed } from './metrics.ts'

/** The most observations one backfill call carries. */
export const BACKFILL_MAX = 5000
/** The states an observation may say an entity was in. */
const STATES: readonly EntityState[] = ['active', 'missing', 'deleted']
/** The layers a value row may sit in. */
const LAYERS = ['ui', 'pushed', 'override', 'git'] as const
/** How many entities the seed reads at once. */
const SEED_PAGE = 2000

export type Observation = HistoryObservation
export type BackfillResult = BackfillResponse

export interface ValueHistoryDeps {
  db: Db
  /** The months the history is kept. */
  months: number
  /** The days every change is kept; older, the last of each day. */
  fineDays: number
  log: Logger
}

/** One point of a value's history: a layer entry as it became (null when it left the layer), or for the state series (`field` empty) the state. `before` marks the newest point of its layer before a span. */
export interface ValuePoint {
  key: string
  field: string
  layer: string
  at: Date
  entry: unknown
  before: boolean
}

/** One point of a link's history: it came (`present`) or went. `before` marks the newest point of its link before a span. */
export interface LinkPoint {
  key: string
  relation: string
  layer: string
  source: string
  target: EntityRef
  at: Date
  present: boolean
  before: boolean
}

interface LinkRow {
  key: string
  relation: string
  layer: string
  source: string
  target_blueprint: string
  target_key: string
  at: Date
  present: boolean
}

/** A span that moved more than one read of it holds: a read is refused whole, never answered cut short. */
export class SpanTooLarge extends Error {
  constructor(most: number) {
    super(`More than ${most} changes in that span: name a shorter one, or the fields to read`)
  }
}

/** The moment `months` calendar months before `now`. */
export function monthsBefore(now: Date, months: number): Date {
  const d = new Date(now)
  d.setUTCMonth(d.getUTCMonth() - months)
  return d
}

export class ValueHistory {
  private readonly deps: ValueHistoryDeps
  private sinceKept: Date | null = null

  constructor(deps: ValueHistoryDeps) {
    this.deps = deps
  }

  /** When the database began keeping history. A database emptied since says so again from now. */
  async since(): Promise<Date> {
    if (this.sinceKept) return this.sinceKept
    await this.deps.db.query(`INSERT INTO settings (key, value) VALUES ('history.since', to_jsonb(now())) ON CONFLICT (key) DO NOTHING`)
    const row = (await this.deps.db.query<{ value: string }>(`SELECT value FROM settings WHERE key = 'history.since'`)).rows[0]
    this.sinceKept = new Date(row!.value)
    return this.sinceKept
  }

  /** The oldest moment retention keeps. */
  horizon(now = new Date()): Date {
    return monthsBefore(now, this.deps.months)
  }

  /** From when every change is kept: before it, only the last change of each day of a series. */
  everyFrom(now = new Date()): Date {
    return new Date(now.getTime() - this.deps.fineDays * 86_400_000)
  }

  /**
   * What moved in a kind inside a span (ORY-3013), as the points it holds:
   * each point inside the span of a series it reads, and, for each series
   * that moved, the newest point of each of its layers before the span, so a
   * change's value before is known. Read by the span's index, then along the
   * history's key. `fields` and `relations` narrow what is read (a field of
   * `''` is the state), null for all; `keys` narrows the entities, null for
   * all. More than `most` points in the span, of values or of links, is
   * refused (`SpanTooLarge`), never cut short.
   */
  async changesIn(blueprint: string, from: Date, to: Date, read: { fields: readonly string[] | null; relations: readonly string[] | null; keys: readonly string[] | null }, most: number): Promise<{ values: ValuePoint[]; links: LinkPoint[] }> {
    return timed('history.changes', async () => {
      const values: ValuePoint[] = []
      if (!read.fields || read.fields.length) {
        const inside = await this.deps.db.query<{ key: string; field: string; layer: string; at: Date; entry: unknown }>(
          `SELECT key, field, layer, at, entry FROM value_history
           WHERE blueprint = $1 AND at >= $2 AND at < $3 AND ($4::text[] IS NULL OR field = ANY($4::text[])) AND ($5::text[] IS NULL OR key = ANY($5::text[]))
           LIMIT $6`,
          [blueprint, from, to, read.fields, read.keys, most + 1],
        )
        if (inside.rows.length > most) throw new SpanTooLarge(most)
        const moved = [...new Map(inside.rows.map((r) => [`${r.key}\u0000${r.field}`, r])).values()]
        const before = moved.length
          ? await this.deps.db.query<{ key: string; field: string; layer: string; at: Date; entry: unknown }>(
              `SELECT a.key, a.field, v.layer, v.at, v.entry FROM unnest($2::text[], $3::text[]) AS a(key, field)
               CROSS JOIN LATERAL (
                 SELECT DISTINCT ON (v.layer) v.layer, v.at, v.entry FROM value_history v
                 WHERE v.blueprint = $1 AND v.key = a.key AND v.field = a.field AND v.at < $4 ORDER BY v.layer DESC, v.at DESC
               ) v`,
              [blueprint, moved.map((r) => r.key), moved.map((r) => r.field), from],
            )
          : { rows: [] }
        for (const r of before.rows) values.push({ ...r, before: true })
        for (const r of inside.rows) values.push({ ...r, before: false })
      }
      const links: LinkPoint[] = []
      if (!read.relations || read.relations.length) {
        const inside = await this.deps.db.query<LinkRow>(
          `SELECT key, relation, layer, source, target_blueprint, target_key, at, present FROM relation_history
           WHERE blueprint = $1 AND at >= $2 AND at < $3 AND target_key <> '' AND ($4::text[] IS NULL OR relation = ANY($4::text[])) AND ($5::text[] IS NULL OR key = ANY($5::text[]))
           LIMIT $6`,
          [blueprint, from, to, read.relations, read.keys, most + 1],
        )
        if (inside.rows.length > most) throw new SpanTooLarge(most)
        const moved = [...new Map(inside.rows.map((r) => [`${r.key}\u0000${r.relation}`, r])).values()]
        // A backfilled set's marker names no target: it is how a set is read, not a link.
        const before = moved.length
          ? await this.deps.db.query<LinkRow>(
              `SELECT a.key, a.relation, h.layer, h.source, h.target_blueprint, h.target_key, h.at, h.present FROM unnest($2::text[], $3::text[]) AS a(key, relation)
               CROSS JOIN LATERAL (
                 SELECT DISTINCT ON (h.layer, h.source, h.target_blueprint, h.target_key) h.* FROM relation_history h
                 WHERE h.blueprint = $1 AND h.key = a.key AND h.relation = a.relation AND h.at < $4
                 ORDER BY h.layer DESC, h.source DESC, h.target_blueprint DESC, h.target_key DESC, h.at DESC
               ) h WHERE h.present AND h.target_key <> ''`,
              [blueprint, moved.map((r) => r.key), moved.map((r) => r.relation), from],
            )
          : { rows: [] }
        const point = (r: LinkRow, before: boolean): LinkPoint => ({ key: r.key, relation: r.relation, layer: r.layer, source: r.source, target: { blueprint: r.target_blueprint, key: r.target_key }, at: r.at, present: r.present, before })
        for (const r of before.rows) links.push(point(r, true))
        for (const r of inside.rows) links.push(point(r, false))
      }
      this.deps.log.debug('changes read', { blueprint, from, to, values: values.length, links: links.length })
      return { values, links }
    })
  }

  /**
   * From when an empty value in the past means empty, not unknown: the later of
   * when the history began and the retention horizon. Before it, a value with
   * no point reads as no history.
   */
  async wholeFrom(now = new Date()): Promise<Date> {
    const since = await this.since()
    const horizon = this.horizon(now)
    return since > horizon ? since : horizon
  }

  /**
   * Seeds, once, what stood before the triggers began: each layer entry at the
   * time it was last set, each entity's state from when it was made, and each
   * link from when it was made. What changed since the triggers began they
   * wrote themselves, so only what is older is seeded. Runs on the leader.
   */
  async seed(): Promise<number> {
    const done = await this.deps.db.query(`SELECT 1 FROM settings WHERE key = 'history.seeded'`)
    if (done.rowCount) return 0
    return timed('history.seed', async () => {
      const since = await this.since()
      let points = 0
      let after = ''
      let afterKey = ''
      for (;;) {
        const page = await this.deps.db.query<{ blueprint: string; key: string }>(
          `SELECT blueprint, key FROM entities WHERE (blueprint, key) > ($1, $2) ORDER BY blueprint, key LIMIT ${SEED_PAGE}`,
          [after, afterKey],
        )
        if (!page.rows.length) break
        const last = page.rows.at(-1)!
        after = last.blueprint
        afterKey = last.key
        const bps = page.rows.map((r) => r.blueprint)
        const keys = page.rows.map((r) => r.key)
        const values = await this.deps.db.query(
          `INSERT INTO value_history (blueprint, key, field, layer, at, entry)
           SELECT e.blueprint, e.key, f.key, l.layer, COALESCE((f.value->>'at')::timestamptz, e.created_at), f.value - 'at' - 'prev' - 'observedAt'
           FROM entities e
           CROSS JOIN LATERAL (VALUES ('ui', e.ui), ('pushed', e.pushed), ('override', e.override), ('git', e.git)) AS l(layer, n)
           CROSS JOIN LATERAL jsonb_each(l.n) AS f
           WHERE (e.blueprint, e.key) IN (SELECT * FROM unnest($1::text[], $2::text[])) AND COALESCE((f.value->>'at')::timestamptz, e.created_at) < $3
           ON CONFLICT DO NOTHING`,
          [bps, keys, since],
        )
        const states = await this.deps.db.query(
          `INSERT INTO value_history (blueprint, key, field, layer, at, entry)
           SELECT blueprint, key, '', 'state', created_at, '"active"'::jsonb FROM entities
             WHERE (blueprint, key) IN (SELECT * FROM unnest($1::text[], $2::text[])) AND created_at < $3
           UNION ALL
           SELECT blueprint, key, '', 'state', CASE state WHEN 'missing' THEN missing_since ELSE deleted_at END, to_jsonb(state) FROM entities
             WHERE (blueprint, key) IN (SELECT * FROM unnest($1::text[], $2::text[])) AND state <> 'active'
               AND CASE state WHEN 'missing' THEN missing_since ELSE deleted_at END < $3
               AND CASE state WHEN 'missing' THEN missing_since ELSE deleted_at END > created_at
           ON CONFLICT DO NOTHING`,
          [bps, keys, since],
        )
        const links = await this.deps.db.query(
          `INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present)
           SELECT blueprint, key, relation, layer, source, target_blueprint, target_key, at, true FROM relations
           WHERE (blueprint, key) IN (SELECT * FROM unnest($1::text[], $2::text[])) AND at < $3
           ON CONFLICT DO NOTHING`,
          [bps, keys, since],
        )
        points += (values.rowCount ?? 0) + (states.rowCount ?? 0) + (links.rowCount ?? 0)
      }
      await this.deps.db.query(`INSERT INTO settings (key, value) VALUES ('history.seeded', to_jsonb(now())) ON CONFLICT (key) DO NOTHING`)
      this.deps.log.info('value history seeded from what stood before it began', { points, since })
      return points
    })
  }

  /**
   * Lets go of what retention no longer keeps. Inside the fine window every
   * change stays; older, the last change of each day of a series does. Past the
   * horizon a point goes only when a newer one at or before the horizon stands
   * for it, so a read never takes a wrong value, only an unknown one; every
   * point of an entity purged before the horizon goes.
   *
   * A point is written when its change is, so the days a pass thins are only
   * those that left the fine window since the pass before, whose edge is
   * kept in `settings` (`history.compacted`): from the start of its day.
   * Kept nowhere, every day before the window is thinned. Each kind's span
   * is read by its index on time, which stays narrow where the points of a
   * span lie spread over the table.
   */
  async compact(now = new Date()): Promise<number> {
    return timed('history.compact', async () => {
      const fine = new Date(now.getTime() - this.deps.fineDays * 86_400_000)
      const horizon = this.horizon(now)
      const was = (await this.deps.db.query<{ value: string }>(`SELECT value FROM settings WHERE key = 'history.compacted'`)).rows[0]
      const from = was ? new Date(Math.floor(Math.min(new Date(was.value).getTime(), fine.getTime()) / 86_400_000) * 86_400_000) : new Date(0)
      // Every point of the span but the last of its series' day, a point backfilled aside.
      const daily = await this.deps.db.query(
        `WITH RECURSIVE kinds AS (
           SELECT min(blueprint) AS b FROM value_history
           UNION ALL SELECT (SELECT min(v.blueprint) FROM value_history v WHERE v.blueprint > k.b) FROM kinds k WHERE k.b IS NOT NULL),
         span AS MATERIALIZED (
           SELECT p.ctid AS id, p.backfill, row_number() OVER (PARTITION BY p.blueprint, p.key, p.field, p.layer, date_trunc('day', p.at, 'UTC') ORDER BY p.at DESC) AS place
           FROM kinds k CROSS JOIN LATERAL (SELECT v.ctid, v.blueprint, v.key, v.field, v.layer, v.at, v.backfill FROM value_history v WHERE v.blueprint = k.b AND v.at >= $2 AND v.at < $1 ORDER BY v.at) p)
         DELETE FROM value_history h USING span s WHERE h.ctid = s.id AND s.place > 1 AND NOT s.backfill`,
        [fine, from],
      )
      const old = await this.deps.db.query(
        `DELETE FROM value_history h WHERE h.at < $1 AND EXISTS (
           SELECT 1 FROM value_history n WHERE n.blueprint = h.blueprint AND n.key = h.key AND n.field = h.field AND n.layer = h.layer AND n.at > h.at AND n.at <= $1)`,
        [horizon],
      )
      // A series with no point at or after the horizon has every point before it.
      const purged = await this.deps.db.query(
        `DELETE FROM value_history h WHERE h.at < $1 AND NOT EXISTS (SELECT 1 FROM entities e WHERE e.blueprint = h.blueprint AND e.key = h.key)
           AND NOT EXISTS (SELECT 1 FROM value_history n WHERE n.blueprint = h.blueprint AND n.key = h.key AND n.at >= $1)`,
        [horizon],
      )
      const links = await this.deps.db.query(
        `DELETE FROM relation_history h WHERE h.at < $1 AND EXISTS (
           SELECT 1 FROM relation_history n WHERE n.blueprint = h.blueprint AND n.key = h.key AND n.relation = h.relation AND n.layer = h.layer AND n.source = h.source
             AND n.target_blueprint = h.target_blueprint AND n.target_key = h.target_key AND n.at > h.at AND n.at <= $1)`,
        [horizon],
      )
      // A link that went before the horizon says nothing a read after it needs.
      const gone = await this.deps.db.query(
        `DELETE FROM relation_history h WHERE h.at < $1 AND NOT h.present AND NOT EXISTS (
           SELECT 1 FROM relation_history n WHERE n.blueprint = h.blueprint AND n.key = h.key AND n.relation = h.relation AND n.layer = h.layer AND n.source = h.source
             AND n.target_blueprint = h.target_blueprint AND n.target_key = h.target_key AND n.at > h.at)`,
        [horizon],
      )
      await this.deps.db.query(`INSERT INTO settings (key, value) VALUES ('history.compacted', to_jsonb($1::timestamptz)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [fine])
      const n = [daily, old, purged, links, gone].reduce((sum, r) => sum + (r.rowCount ?? 0), 0)
      if (n) this.deps.log.info('value history compacted', { daily: daily.rowCount ?? 0, pastHorizon: old.rowCount ?? 0, purged: purged.rowCount ?? 0, links: (links.rowCount ?? 0) + (gone.rowCount ?? 0), fine, horizon })
      else this.deps.log.debug('value history kept whole: nothing past its window', { fine, horizon })
      return n
    })
  }

  /**
   * Keeps a source's dated observations of the past as history alone: no
   * current value moves. Each is checked as a write of its values would be
   * (`check`), and must fall inside what the history keeps and before now. An
   * observation of a field at a moment replaces one the source gave before for
   * that field and moment, and so does a relation's set of links
   * (`backfillLinks`), so a backfill runs again safely; it never replaces what
   * the hub saw as it happened. Links are taken only for a moment before the
   * hub kept them.
   */
  async backfill(source: Source, observations: readonly Observation[], check: (o: Observation) => Promise<{ ref: EntityRef; fields: Record<string, unknown>; relations: Map<string, EntityRef[] | null> } | { errors: RunError[] }>, now = new Date()): Promise<BackfillResult> {
    const horizon = this.horizon(now)
    const since = await this.since()
    const errors: BackfillResult['errors'] = []
    const rows = { blueprint: [] as string[], key: [] as string[], field: [] as string[], layer: [] as string[], at: [] as string[], entry: [] as string[] }
    const sets = { blueprint: [] as string[], key: [] as string[], relation: [] as string[], at: [] as string[] }
    const links = { blueprint: [] as string[], key: [] as string[], relation: [] as string[], at: [] as string[], targetBlueprint: [] as string[], targetKey: [] as string[] }
    let kept = 0
    let points = 0
    for (const [index, o] of observations.entries()) {
      const at = typeof o.at === 'string' ? new Date(o.at) : new Date(Number.NaN)
      const refuse = (reason: string, field?: string) => errors.push({ index, blueprint: o.blueprint, key: o.key, ...(field ? { field } : {}), reason })
      if (Number.isNaN(at.getTime())) {
        refuse('at is an ISO time')
        continue
      }
      if (at > now) {
        refuse('at is in the future: a backfill says what held in the past')
        continue
      }
      if (at < horizon) {
        refuse(`at is before ${horizon.toISOString()}, the oldest moment the history keeps`)
        continue
      }
      if (o.state !== undefined && !STATES.includes(o.state)) {
        refuse(`state is one of ${STATES.join(', ')}`)
        continue
      }
      if (o.relations && Object.keys(o.relations).length && at >= since) {
        refuse(`relations are backfilled only before ${since.toISOString()}, when the hub began keeping links: from then on it saw each link itself`)
        continue
      }
      const checked = await check(o)
      if ('errors' in checked) {
        for (const e of checked.errors) refuse(e.reason, e.field)
        continue
      }
      const push = (field: string, layer: string, entry: unknown) => {
        rows.blueprint.push(checked.ref.blueprint)
        rows.key.push(checked.ref.key)
        rows.field.push(field)
        rows.layer.push(layer)
        rows.at.push(at.toISOString())
        rows.entry.push(JSON.stringify(entry))
      }
      push('', 'state', o.state ?? 'active')
      for (const [field, value] of Object.entries(checked.fields)) {
        push(field, 'pushed', { value, source: source.id })
        points++
      }
      for (const [relation, targets] of checked.relations) {
        sets.blueprint.push(checked.ref.blueprint)
        sets.key.push(checked.ref.key)
        sets.relation.push(relation)
        sets.at.push(at.toISOString())
        for (const t of targets ?? []) {
          links.blueprint.push(checked.ref.blueprint)
          links.key.push(checked.ref.key)
          links.relation.push(relation)
          links.at.push(at.toISOString())
          links.targetBlueprint.push(t.blueprint)
          links.targetKey.push(t.key)
          points++
        }
      }
      kept++
    }
    await this.deps.db.tx(async (client) => {
      if (rows.blueprint.length) {
        await client.query(
          `INSERT INTO value_history (blueprint, key, field, layer, at, entry, backfill)
           SELECT * , true FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::jsonb[])
           ON CONFLICT (blueprint, key, field, layer, at) DO UPDATE SET entry = EXCLUDED.entry WHERE value_history.backfill`,
          [rows.blueprint, rows.key, rows.field, rows.layer, rows.at, rows.entry],
        )
      }
      if (sets.blueprint.length) await this.backfillLinks(client, source.id, sets, links, since)
    })
    this.deps.log.info('history backfilled', { source: source.id, observations: observations.length, kept, points, relations: sets.blueprint.length, refused: errors.length })
    return { kept, points, errors }
  }

  /**
   * Keeps a backfill's links. Each relation an observation names is the whole
   * relation at that moment: a set, kept as one marker row (no target) beside
   * a present row for each target it names. Sending a set again replaces the
   * one given for that moment. A link is a series of its own for each target,
   * so a set also says, for every other target the relation ever held, that
   * it was not linked then, and the last set before the history began ends
   * at `since`, from when the hub saw every link itself. What the hub kept
   * itself is never replaced, and never contradicted where it says a link
   * stood: worked out again for the whole relation on every backfill, so the
   * order sets arrive in changes nothing.
   */
  private async backfillLinks(client: Runner, source: string, sets: { blueprint: string[]; key: string[]; relation: string[]; at: string[] }, links: { blueprint: string[]; key: string[]; relation: string[]; at: string[]; targetBlueprint: string[]; targetKey: string[] }, since: Date): Promise<void> {
    const series = `unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[]) AS s(blueprint, key, relation, at)`
    await client.query(
      `DELETE FROM relation_history h USING ${series}
       WHERE h.blueprint = s.blueprint AND h.key = s.key AND h.relation = s.relation AND h.layer = 'pushed' AND h.source = $5 AND h.at = s.at AND h.backfill`,
      [sets.blueprint, sets.key, sets.relation, sets.at, source],
    )
    await client.query(
      `INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present, backfill)
       SELECT DISTINCT s.blueprint, s.key, s.relation, 'pushed', $5, '', '', s.at, false, true FROM ${series}
       ON CONFLICT DO NOTHING`,
      [sets.blueprint, sets.key, sets.relation, sets.at, source],
    )
    if (links.blueprint.length) {
      await client.query(
        `INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present, backfill)
         SELECT DISTINCT l.blueprint, l.key, l.relation, 'pushed', $7, l.target_blueprint, l.target_key, l.at, true, true
         FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::text[], $6::text[]) AS l(blueprint, key, relation, at, target_blueprint, target_key)
         ON CONFLICT DO NOTHING`,
        [links.blueprint, links.key, links.relation, links.at, links.targetBlueprint, links.targetKey, source],
      )
    }
    // Every moment a set was given, and the moment the hub began seeing links, says each target it does not name was not linked then.
    await client.query(
      `WITH series AS (SELECT DISTINCT blueprint, key, relation FROM unnest($1::text[], $2::text[], $3::text[]) AS s(blueprint, key, relation)),
       mine AS (
         SELECT h.* FROM relation_history h JOIN series s ON h.blueprint = s.blueprint AND h.key = s.key AND h.relation = s.relation
         WHERE h.layer = 'pushed' AND h.source = $4
       ),
       targets AS (SELECT DISTINCT blueprint, key, relation, target_blueprint, target_key FROM mine WHERE target_key <> ''),
       moments AS (
         SELECT DISTINCT blueprint, key, relation, at FROM mine WHERE backfill AND target_key = ''
         UNION SELECT blueprint, key, relation, $5::timestamptz FROM series
       )
       INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present, backfill)
       SELECT t.blueprint, t.key, t.relation, 'pushed', $4, t.target_blueprint, t.target_key, m.at, false, true
       FROM targets t JOIN moments m ON m.blueprint = t.blueprint AND m.key = t.key AND m.relation = t.relation
       WHERE NOT COALESCE((
         SELECT x.present FROM mine x
         WHERE x.blueprint = t.blueprint AND x.key = t.key AND x.relation = t.relation AND x.target_blueprint = t.target_blueprint AND x.target_key = t.target_key
           AND NOT x.backfill AND x.at <= m.at
         ORDER BY x.at DESC LIMIT 1), false)
       ON CONFLICT DO NOTHING`,
      [sets.blueprint, sets.key, sets.relation, source, since],
    )
  }

  /**
   * Makes the working tables a past is built with, beside the temporary
   * `entities`, `relations`, and `derived` that `past.ts` makes:
   * `pg_temp.carried`, which names every part carried back (ORY-3005), and
   * the points and links of one batch.
   */
  async begin(client: Runner): Promise<void> {
    await client.query(`CREATE TEMPORARY TABLE carried (blueprint TEXT NOT NULL, key TEXT NOT NULL, part TEXT NOT NULL, PRIMARY KEY (blueprint, key, part)) ON COMMIT DROP`)
    await client.query(`CREATE TEMPORARY TABLE past_points (blueprint TEXT NOT NULL, key TEXT NOT NULL, field TEXT NOT NULL, layer TEXT NOT NULL, at TIMESTAMPTZ NOT NULL, entry JSONB, backfill BOOLEAN NOT NULL, carried BOOLEAN NOT NULL) ON COMMIT DROP`)
    await client.query(`CREATE INDEX ON pg_temp.past_points (blueprint, key, field)`)
    await client.query(`CREATE TEMPORARY TABLE past_links (LIKE public.relations) ON COMMIT DROP`)
  }

  /** The keys of every entity of `blueprint` the history holds a state for at any time: every one that can stand at a moment. */
  async keysOf(client: Runner, blueprint: string): Promise<string[]> {
    const res = await client.query<{ key: string }>(`SELECT DISTINCT key FROM public.value_history WHERE blueprint = $1 AND field = '' AND layer = 'state'`, [blueprint])
    return res.rows.map((r) => r.key)
  }

  /**
   * Writes to `pg_temp.entities` the rows of these entities as they stood at
   * a moment, inside Postgres: each layer as its newest point at or before
   * the moment left it, the title as `resolve` in `values.ts` reads it, and
   * the state its newest state point says. An entity with no state point then
   * did not exist then, and is not written. Nothing of the history passes
   * through the hub's memory, and each entity is read through the history's
   * key, so a read costs what it reaches, whatever the history holds. The
   * real tables are named in full, so it reads them beside temporary tables
   * of the same names.
   *
   * With `carry`, a moment before the history is whole reads each entity's
   * earliest known state back (ORY-3005): a field with no point at or before
   * the moment, in any layer, takes its earliest point after it, and so does
   * the state of an entity no source backfilled. A backfill is a known
   * beginning: an entity a source backfilled did not exist before its
   * earliest backfilled point, and nothing is carried past it. Every part
   * carried is named in `pg_temp.carried` (`state`, a field, or `r:` and a
   * relation, by `buildLinks`), which `past.ts` reads to mark what rests on it.
   * Answers the entities it wrote: those that stood at the moment.
   */
  async build(client: Runner, refs: readonly EntityRef[], moment: Date, carry = false): Promise<EntityRef[]> {
    if (!refs.length) return []
    const asked = [refs.map((r) => r.blueprint), refs.map((r) => r.key)]
    const ASKED = `(SELECT DISTINCT * FROM unnest($1::text[], $2::text[]) AS a(blueprint, key))`
    await client.query('TRUNCATE pg_temp.past_points')
    // Each entity's newest point of each series, read along the history's key backwards with no sort: a series is
    // as many points as it moved, and only its last before the moment is kept.
    await client.query(
      `INSERT INTO pg_temp.past_points
       SELECT a.blueprint, a.key, v.field, v.layer, v.at, v.entry, v.backfill, false FROM ${ASKED} a
       CROSS JOIN LATERAL (
         SELECT DISTINCT ON (v.field, v.layer) v.field, v.layer, v.at, v.entry, v.backfill FROM public.value_history v
         WHERE v.blueprint = a.blueprint AND v.key = a.key AND v.at <= $3 ORDER BY v.field DESC, v.layer DESC, v.at DESC
       ) v`,
      [...asked, moment],
    )
    if (carry) {
      // The earliest point after the moment of each series, read forwards the same way, kept where nothing before it is.
      await client.query(
        `INSERT INTO pg_temp.past_points
         SELECT a.blueprint, a.key, v.field, v.layer, v.at, v.entry, v.backfill, true FROM ${ASKED} a
         CROSS JOIN LATERAL (
           SELECT DISTINCT ON (v.field, v.layer) v.field, v.layer, v.at, v.entry, v.backfill FROM public.value_history v
           WHERE v.blueprint = a.blueprint AND v.key = a.key AND v.at > $3 ORDER BY v.field, v.layer, v.at
         ) v
         WHERE NOT EXISTS (SELECT 1 FROM pg_temp.past_points k WHERE k.blueprint = a.blueprint AND k.key = a.key AND k.field = v.field AND NOT k.carried AND (k.layer = 'state') = (v.layer = 'state'))
           AND (v.layer <> 'state' OR NOT EXISTS (SELECT 1 FROM public.value_history b WHERE b.blueprint = a.blueprint AND b.key = a.key AND b.backfill))`,
        [...asked, moment],
      )
    }
    const entry = (layer: string) =>
      `COALESCE(jsonb_object_agg(p.field, p.entry || jsonb_build_object('at', to_char(p.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
         || CASE WHEN p.backfill THEN '{"backfilled": true}'::jsonb ELSE '{}'::jsonb END) FILTER (WHERE p.layer = '${layer}' AND jsonb_typeof(p.entry) = 'object'), '{}'::jsonb) AS ${layer}`
    const res = await client.query<EntityRef>(
      `WITH held AS (
         SELECT p.blueprint, p.key, max(p.at) FILTER (WHERE NOT p.carried) AS latest,
           (array_agg(p.entry #>> '{}') FILTER (WHERE p.layer = 'state'))[1] AS state,
           ${LAYERS.map(entry).join(', ')}
         FROM pg_temp.past_points p GROUP BY p.blueprint, p.key
       ), firsts AS (
         SELECT v.blueprint, v.key, min(v.at) AS first FROM ${ASKED} a
         JOIN public.value_history v ON v.blueprint = a.blueprint AND v.key = a.key AND v.field = '' AND v.layer = 'state' AND v.at <= $3
         GROUP BY v.blueprint, v.key
       )
       INSERT INTO pg_temp.entities (blueprint, key, title, state, owner, scope, hidden, ui, pushed, override, git,
         created_at, updated_at, last_seen_at, missing_since, missing_runs, grace_until, deleted_at, blocked_until)
       SELECT h.blueprint, h.key,
         COALESCE(CASE
           WHEN h.git ? $4 THEN h.git -> $4 ->> 'value'
           WHEN h.override ? $4 AND h.pushed ? $4 AND h.override -> $4 -> 'basis' = h.pushed -> $4 -> 'value' THEN h.override -> $4 ->> 'value'
           WHEN h.pushed ? $4 THEN h.pushed -> $4 ->> 'value'
           WHEN h.ui ? $4 THEN h.ui -> $4 ->> 'value'
         END, h.key),
         h.state, COALESCE(n.owner, 'history'), n.scope, COALESCE(n.hidden, false), h.ui, h.pushed, h.override, h.git,
         COALESCE(f.first, h.latest, $3), COALESCE(h.latest, $3), COALESCE(h.latest, $3),
         CASE WHEN h.state = 'missing' THEN COALESCE(h.latest, $3) END, 0, NULL, CASE WHEN h.state = 'deleted' THEN COALESCE(h.latest, $3) END, NULL
       FROM held h
       LEFT JOIN firsts f ON f.blueprint = h.blueprint AND f.key = h.key
       LEFT JOIN public.entities n ON n.blueprint = h.blueprint AND n.key = h.key
       WHERE h.state = ANY($5::text[])
       ON CONFLICT DO NOTHING
       RETURNING blueprint, key`,
      [...asked, moment, TITLE_FIELD, STATES],
    )
    if (carry) {
      await client.query(
        `INSERT INTO pg_temp.carried (blueprint, key, part)
         SELECT DISTINCT p.blueprint, p.key, CASE WHEN p.layer = 'state' THEN 'state' ELSE p.field END
         FROM pg_temp.past_points p WHERE p.carried AND EXISTS (SELECT 1 FROM pg_temp.entities e WHERE e.blueprint = p.blueprint AND e.key = p.key)
         ON CONFLICT DO NOTHING`,
      )
    }
    return res.rows
  }

  /**
   * Writes to `pg_temp.relations` the links that stood at a moment from these
   * entities, each read through the history's key: each link's newest point
   * at or before it. With `carry`, a relation of an entity `build` wrote with
   * no point at all at or before the moment takes its earliest known set
   * (ORY-3005): the set its earliest backfilled set names, where a source
   * backfilled one; else the links the hub saw before the first of them went
   * (every link it saw, if none went), a set that stood. Each relation carried
   * is named in `pg_temp.carried`.
   */
  async buildLinks(client: Runner, refs: readonly EntityRef[], moment: Date, carry = false): Promise<void> {
    if (!refs.length) return
    const asked = [refs.map((r) => r.blueprint), refs.map((r) => r.key)]
    const ASKED = `(SELECT DISTINCT * FROM unnest($1::text[], $2::text[]) AS a(blueprint, key))`
    await client.query(
      `INSERT INTO pg_temp.relations (blueprint, key, relation, layer, source, target_blueprint, target_key, at)
       SELECT a.blueprint, a.key, h.relation, h.layer, h.source, h.target_blueprint, h.target_key, h.at FROM ${ASKED} a
       CROSS JOIN LATERAL (
         SELECT DISTINCT ON (h.relation, h.layer, h.source, h.target_blueprint, h.target_key) h.* FROM public.relation_history h
         WHERE h.blueprint = a.blueprint AND h.key = a.key AND h.at <= $3
         ORDER BY h.relation DESC, h.layer DESC, h.source DESC, h.target_blueprint DESC, h.target_key DESC, h.at DESC
       ) h WHERE h.present
       ON CONFLICT DO NOTHING`,
      [...asked, moment],
    )
    if (!carry) return
    await client.query('TRUNCATE pg_temp.past_links')
    await client.query(
      `INSERT INTO pg_temp.past_links (blueprint, key, relation, layer, source, target_blueprint, target_key, at)
       WITH later AS (
         SELECT r.* FROM ${ASKED} a
         JOIN public.relation_history r ON r.blueprint = a.blueprint AND r.key = a.key AND r.at > $3
         WHERE EXISTS (SELECT 1 FROM pg_temp.entities e WHERE e.blueprint = r.blueprint AND e.key = r.key)
           AND NOT EXISTS (SELECT 1 FROM public.relation_history k WHERE k.blueprint = r.blueprint AND k.key = r.key AND k.relation = r.relation AND k.at <= $3)
       ), marked AS (
         SELECT blueprint, key, relation, min(at) AS at FROM later WHERE backfill AND target_key = '' GROUP BY blueprint, key, relation
       ), went AS (
         SELECT blueprint, key, relation, min(at) AS at FROM later WHERE NOT present AND target_key <> '' GROUP BY blueprint, key, relation
       ), firsts AS (
         SELECT DISTINCT ON (blueprint, key, relation, layer, source, target_blueprint, target_key) *
         FROM later WHERE target_key <> ''
         ORDER BY blueprint, key, relation, layer, source, target_blueprint, target_key, at
       )
       SELECT l.blueprint, l.key, l.relation, l.layer, l.source, l.target_blueprint, l.target_key, l.at
       FROM later l JOIN marked m ON m.blueprint = l.blueprint AND m.key = l.key AND m.relation = l.relation
       WHERE l.at = m.at AND l.present AND l.target_key <> ''
       UNION ALL
       SELECT f.blueprint, f.key, f.relation, f.layer, f.source, f.target_blueprint, f.target_key, f.at
       FROM firsts f LEFT JOIN went w ON w.blueprint = f.blueprint AND w.key = f.key AND w.relation = f.relation
       WHERE f.present AND (w.at IS NULL OR f.at < w.at)
         AND NOT EXISTS (SELECT 1 FROM marked m WHERE m.blueprint = f.blueprint AND m.key = f.key AND m.relation = f.relation)`,
      [...asked, moment],
    )
    await client.query(
      `INSERT INTO pg_temp.relations (blueprint, key, relation, layer, source, target_blueprint, target_key, at)
       SELECT blueprint, key, relation, layer, source, target_blueprint, target_key, at FROM pg_temp.past_links
       ON CONFLICT DO NOTHING`,
    )
    await client.query(
      `INSERT INTO pg_temp.carried (blueprint, key, part)
       SELECT DISTINCT blueprint, key, 'r:' || relation FROM pg_temp.past_links
       ON CONFLICT DO NOTHING`,
    )
  }

  /**
   * Every entity the history says ever linked to one of `refs`, through one
   * of `relations` or, with null, through any: a superset of who pointed at
   * them at any moment, read through the history's index on what a link
   * points at.
   */
  async pointers(client: Runner, refs: readonly EntityRef[], relations: readonly string[] | null): Promise<EntityRef[]> {
    if (!refs.length) return []
    const res = await client.query<EntityRef>(
      `SELECT DISTINCT h.blueprint, h.key FROM (SELECT DISTINCT * FROM unnest($1::text[], $2::text[]) AS a(blueprint, key)) a
       JOIN public.relation_history h ON h.target_blueprint = a.blueprint AND h.target_key = a.key
       WHERE ($3::text[] IS NULL OR h.relation = ANY($3::text[]))`,
      [refs.map((r) => r.blueprint), refs.map((r) => r.key), relations],
    )
    return res.rows
  }
}
