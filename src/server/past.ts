// The catalog as it stood at a moment (ORY-3004). One transaction on one
// connection builds the past in temporary tables named `entities`,
// `relations`, and `derived`, which Postgres reads before the real ones on
// that connection, and hands a `Reader` over that connection to whoever asked:
// the ordinary read side, with no change, so a filter, a sort, a mirror, an
// aggregation, a calculation, and a relation path read the past the way they
// read today. The rows come from the history `value-history.ts` keeps; who may
// see what is the reader's view as it stands now. Nothing outlives the
// transaction.

import type pg from 'pg'
import type { Blueprint } from '../shared/model.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import type { EntityRow } from './entities.ts'
import { keepRows, rowsOf } from './derive.ts'
import type { Logger } from './log.ts'
import { timed } from './metrics.ts'
import { Reader } from './read.ts'
import type { Sources } from './sources.ts'
import type { ValueHistory } from './value-history.ts'

export interface PastDeps {
  db: Db
  blueprints: Blueprints
  sources: Sources
  icons: { has(name: string): boolean; names(): string[] }
  history: ValueHistory
  log: Logger
}

/** What a read of the past says of itself beside its answer. */
export interface PastRead {
  /** The moment it reads. */
  at: Date
  /** From when the history is whole: before it, a value read as empty may be one the hub never kept. */
  wholeFrom: Date
  /** Whether the moment is before that, so an empty value is unknown rather than empty. */
  partial: boolean
}

/**
 * The blueprints a read of `sources` may step into: every blueprint a
 * relation joins to one of them, either way, and on from there. A mirror, an
 * aggregation, a rollup, an inherited relation, and a path column only ever
 * walk relations, so nothing outside these is read.
 */
export function reachable(all: readonly Blueprint[], sources: readonly string[]): string[] {
  const next = new Map<string, Set<string>>()
  const join = (a: string, b: string) => {
    if (!next.has(a)) next.set(a, new Set())
    next.get(a)!.add(b)
  }
  for (const bp of all) for (const rel of Object.values(bp.relations)) {
    join(bp.id, rel.target)
    join(rel.target, bp.id)
  }
  const seen = new Set(sources)
  const queue = [...sources]
  while (queue.length) for (const n of next.get(queue.pop()!) ?? []) if (!seen.has(n)) {
    seen.add(n)
    queue.push(n)
  }
  const known = new Set(all.map((b) => b.id))
  return [...seen].filter((id) => known.has(id))
}

export class Past {
  private readonly deps: PastDeps

  constructor(deps: PastDeps) {
    this.deps = deps
  }

  /** How a read at this moment stands against what the history keeps. */
  async describe(at: Date, now = new Date()): Promise<PastRead> {
    const wholeFrom = await this.deps.history.wholeFrom(now)
    return { at, wholeFrom, partial: at < wholeFrom }
  }

  /**
   * Builds the catalog at `at` for what `sources` may reach, and calls `fn`
   * with a reader of it. The reader reads only inside `fn`.
   */
  async read<T>(at: Date, sources: readonly string[], fn: (reader: Reader) => Promise<T>): Promise<T> {
    const blueprints = reachable(this.deps.blueprints.list(), sources.map((s) => this.deps.blueprints.resolve(s)))
    return timed('history.past', () => this.deps.db.tx(async (client) => {
      const started = new Date()
      await this.build(client, blueprints, at)
      const reader = new Reader(client, this.deps.blueprints, this.deps.sources, this.deps.icons)
      reader.now = () => at.getTime()
      const rows = (await client.query<EntityRow>('SELECT * FROM pg_temp.entities')).rows
      const derived = await reader.derivation(rows)
      await keepRows(client, rowsOf(derived), started)
      this.deps.log.info('past built', { at, blueprints: blueprints.length, entities: rows.length, ms: Date.now() - started.getTime() })
      return fn(reader)
    }))
  }

  /** The temporary tables of the past, filled from the history: entities with their layers then, and the links that stood then. */
  private async build(client: pg.PoolClient, blueprints: readonly string[], at: Date): Promise<void> {
    await client.query(`CREATE TEMPORARY TABLE entities (LIKE public.entities INCLUDING ALL) ON COMMIT DROP`)
    await client.query(`CREATE TEMPORARY TABLE relations (LIKE public.relations INCLUDING ALL) ON COMMIT DROP`)
    await client.query(`CREATE TEMPORARY TABLE derived (LIKE public.derived INCLUDING ALL) ON COMMIT DROP`)
    const rows = await this.deps.history.rowsAt(client, blueprints, at)
    if (rows.length) {
      await client.query(`INSERT INTO pg_temp.entities SELECT * FROM jsonb_populate_recordset(NULL::pg_temp.entities, $1::jsonb)`, [JSON.stringify(rows)])
    }
    await client.query(
      `INSERT INTO pg_temp.relations (blueprint, key, relation, layer, source, target_blueprint, target_key, at)
       SELECT blueprint, key, relation, layer, source, target_blueprint, target_key, at FROM (
         SELECT DISTINCT ON (blueprint, key, relation, layer, source, target_blueprint, target_key) *
         FROM public.relation_history WHERE blueprint = ANY($1::text[]) AND at <= $2
         ORDER BY blueprint, key, relation, layer, source, target_blueprint, target_key, at DESC
       ) h WHERE present
       ON CONFLICT DO NOTHING`,
      [blueprints, at],
    )
    await client.query('ANALYZE pg_temp.entities')
    await client.query('ANALYZE pg_temp.relations')
  }
}
