// The history of every stored value and link (ORY-3004). The database writes
// it (`0073-value-history.sql`): a row for each layer entry whose value moved,
// a row when an entity's state moved, and a row each time a link comes or
// goes. This keeps the rest: it seeds once what stood before the triggers
// began, takes a source's dated observations of the past (a backfill), lets
// go of what retention no longer keeps, and reads the rows the catalog held
// at a moment for `past.ts`. It keeps layers, never which one wins: `resolve`
// in `values.ts` works that out as the past is read.

import type { BackfillResponse, HistoryObservation } from '../shared/api.ts'
import { TITLE_FIELD, type EntityRef, type EntityState, type RunError, type Source } from '../shared/model.ts'
import type { Db } from './db.ts'
import type { Runner } from './derive.ts'
import type { EntityRow } from './entities.ts'
import type { Logger } from './log.ts'
import { timed } from './metrics.ts'
import { emptyLayers, resolve, type Layers } from './values.ts'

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
   */
  async compact(now = new Date()): Promise<number> {
    return timed('history.compact', async () => {
      const fine = new Date(now.getTime() - this.deps.fineDays * 86_400_000)
      const horizon = this.horizon(now)
      const daily = await this.deps.db.query(
        `DELETE FROM value_history h WHERE h.at < $1 AND NOT h.backfill AND EXISTS (
           SELECT 1 FROM value_history n WHERE n.blueprint = h.blueprint AND n.key = h.key AND n.field = h.field AND n.layer = h.layer
             AND n.at > h.at AND n.at < $1 AND date_trunc('day', n.at, 'UTC') = date_trunc('day', h.at, 'UTC'))`,
        [fine],
      )
      const old = await this.deps.db.query(
        `DELETE FROM value_history h WHERE h.at < $1 AND EXISTS (
           SELECT 1 FROM value_history n WHERE n.blueprint = h.blueprint AND n.key = h.key AND n.field = h.field AND n.layer = h.layer AND n.at > h.at AND n.at <= $1)`,
        [horizon],
      )
      const purged = await this.deps.db.query(
        `DELETE FROM value_history h WHERE NOT EXISTS (SELECT 1 FROM entities e WHERE e.blueprint = h.blueprint AND e.key = h.key)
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
   * that field and moment, so a backfill runs again safely; it never replaces
   * what the hub saw as it happened.
   */
  async backfill(source: Source, observations: readonly Observation[], check: (o: Observation) => Promise<{ ref: EntityRef; fields: Record<string, unknown> } | { errors: RunError[] }>, now = new Date()): Promise<BackfillResult> {
    const horizon = this.horizon(now)
    const errors: BackfillResult['errors'] = []
    const rows = { blueprint: [] as string[], key: [] as string[], field: [] as string[], layer: [] as string[], at: [] as string[], entry: [] as string[] }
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
      kept++
    }
    if (rows.blueprint.length) {
      await this.deps.db.query(
        `INSERT INTO value_history (blueprint, key, field, layer, at, entry, backfill)
         SELECT * , true FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::jsonb[])
         ON CONFLICT (blueprint, key, field, layer, at) DO UPDATE SET entry = EXCLUDED.entry WHERE value_history.backfill`,
        [rows.blueprint, rows.key, rows.field, rows.layer, rows.at, rows.entry],
      )
    }
    this.deps.log.info('history backfilled', { source: source.id, observations: observations.length, kept, points, refused: errors.length })
    return { kept, points, errors }
  }

  /**
   * The entity rows the catalog held at a moment, for these blueprints: each
   * layer as its newest point at or before the moment left it, the title as
   * `resolve` reads it, and the state its newest state point says. An entity
   * with no state point then did not exist then. Read through `client`, the
   * tables named in full, so it reads the real history beside a past built in
   * temporary tables of the same names.
   */
  async rowsAt(client: Runner, blueprints: readonly string[], moment: Date): Promise<EntityRow[]> {
    const points = await client.query<{ blueprint: string; key: string; field: string; layer: string; at: Date; entry: unknown; backfill: boolean }>(
      `SELECT DISTINCT ON (blueprint, key, field, layer) blueprint, key, field, layer, at, entry, backfill
       FROM public.value_history WHERE blueprint = ANY($1::text[]) AND at <= $2
       ORDER BY blueprint, key, field, layer, at DESC`,
      [blueprints, moment],
    )
    const firsts = await client.query<{ blueprint: string; key: string; first: Date }>(
      `SELECT blueprint, key, min(at) AS first FROM public.value_history WHERE blueprint = ANY($1::text[]) AND layer = 'state' AND at <= $2 GROUP BY blueprint, key`,
      [blueprints, moment],
    )
    const now = await client.query<{ blueprint: string; key: string; owner: string; scope: string | null; hidden: boolean }>(
      `SELECT blueprint, key, owner, scope, hidden FROM public.entities WHERE blueprint = ANY($1::text[])`,
      [blueprints],
    )
    const first = new Map(firsts.rows.map((r) => [`${r.blueprint}:${r.key}`, r.first]))
    const current = new Map(now.rows.map((r) => [`${r.blueprint}:${r.key}`, r]))
    const built = new Map<string, { ref: EntityRef; state: EntityState | null; layers: Layers; latest: Date }>()
    for (const p of points.rows) {
      const id = `${p.blueprint}:${p.key}`
      let e = built.get(id)
      if (!e) built.set(id, (e = { ref: { blueprint: p.blueprint, key: p.key }, state: null, layers: emptyLayers(), latest: p.at }))
      if (p.at > e.latest) e.latest = p.at
      if (p.layer === 'state') {
        e.state = typeof p.entry === 'string' && (STATES as readonly string[]).includes(p.entry) ? (p.entry as EntityState) : null
        continue
      }
      if (p.entry === null || typeof p.entry !== 'object' || !(LAYERS as readonly string[]).includes(p.layer)) continue
      const entry = { ...(p.entry as Record<string, unknown>), at: p.at.toISOString(), ...(p.backfill ? { backfilled: true } : {}) }
      ;(e.layers[p.layer as (typeof LAYERS)[number]] as Record<string, unknown>)[p.field] = entry
    }
    const rows: EntityRow[] = []
    for (const [id, e] of built) {
      if (!e.state) continue
      const held = current.get(id)
      const created = first.get(id) ?? e.latest
      rows.push({
        ...e.ref,
        title: String(resolve(TITLE_FIELD, e.layers, undefined)?.value ?? e.ref.key),
        state: e.state,
        owner: held?.owner ?? 'history',
        scope: held?.scope ?? null,
        hidden: held?.hidden ?? false,
        ...e.layers,
        created_at: created,
        updated_at: e.latest,
        last_seen_at: e.latest,
        missing_since: e.state === 'missing' ? e.latest : null,
        missing_runs: 0,
        grace_until: null,
        deleted_at: e.state === 'deleted' ? e.latest : null,
        blocked_until: null,
      })
    }
    return rows
  }
}
