// The catalog as it stood at a moment (ORY-3004). One transaction on one
// connection builds the past in temporary tables named `entities`,
// `relations`, and `derived`, which Postgres reads before the real ones on
// that connection, and hands a `Reader` over that connection to whoever asked:
// the ordinary read side, with no change, so a filter, a sort, a mirror, an
// aggregation, a calculation, and a relation path read the past the way they
// read today. The rows come from the history `value-history.ts` keeps; who may
// see what is the reader's view as it stands now. Nothing outlives the
// transaction. The past is built in Postgres, for only the blueprints the read
// reads, and derived a page at a time: the history never passes through the
// hub's memory.

import type pg from 'pg'
import type { QuerySpec } from '../shared/api.ts'
import { pathColumn } from '../shared/answer.ts'
import { parseEntityId, type Blueprint, type Filter } from '../shared/model.ts'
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
  /** The model's reach, for what a read of the past builds. */
  model: PastModel
  /** The most entities one read builds: past it the read is refused, never let take the hub's memory. */
  most: number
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

/** How many entities of the past are derived at once. */
const DERIVE_PAGE = 500

/** A read of the past that would build more than the hub reads at once. */
export class PastTooLarge extends Error {
  readonly entities: number
  constructor(entities: number, most: number) {
    super(`the catalog at that moment holds ${entities.toLocaleString('en-US')} entities across what this query reads, more than the ${most.toLocaleString('en-US')} one read of the past may build: read fewer kinds, or fewer path columns`)
    this.entities = entities
  }
}

/** What one source of a read names: its blueprint, and the filter it is read with. */
export interface PastSource {
  blueprint: string
  filter?: Filter
}

/** What a read of the past is planned from: the model's reach and relation paths. */
export interface PastModel {
  readsFor(id: string): ReadonlySet<string> | null
  kindsAlong(from: string, path: string): Set<string>[]
}

/**
 * The blueprints a read of the past builds: each source's own; everything its
 * derived fields, status, and scorecards read (`readsFor`); every blueprint a
 * path column or a relation condition steps through, a condition's `where`
 * read from where its path ends; and, for each of those, what it reads in
 * turn. Nothing else can move what the read answers. A blueprint whose reach
 * the model cannot tell takes every blueprint a relation joins to it.
 */
export function pastReads(model: PastModel, all: readonly Blueprint[], sources: readonly PastSource[], columns: QuerySpec['columns']): string[] {
  const out = new Set<string>()
  const add = (id: string): void => {
    if (out.has(id)) return
    out.add(id)
    for (const b of model.readsFor(id) ?? reachable(all, [id])) add(b)
  }
  const walk = (from: string, path: string): Set<string> => {
    const hops = model.kindsAlong(from, path)
    for (const hop of hops) for (const b of hop) add(b)
    return hops.at(-1) ?? new Set()
  }
  const conditions = (from: string, f: Filter): void => {
    if ('and' in f) return f.and.forEach((g) => conditions(from, g))
    if ('or' in f) return f.or.forEach((g) => conditions(from, g))
    if ('not' in f) return conditions(from, f.not)
    if ('relatedTo' in f) {
      const target = parseEntityId(f.relatedTo)
      if (target) add(target.blueprint)
      return
    }
    if (!('relation' in f)) return
    const ends = walk(from, f.relation)
    if (f.target) {
      const target = parseEntityId(f.target)
      if (target) add(target.blueprint)
    }
    if (f.where) for (const end of ends) conditions(end, f.where)
  }
  for (const source of sources) {
    add(source.blueprint)
    if (source.filter) conditions(source.blueprint, source.filter)
    for (const c of columns) {
      const id = typeof c === 'string' ? c : c.from[source.blueprint]
      const path = id ? pathColumn(id) : null
      if (path) walk(source.blueprint, path.path)
    }
  }
  const known = new Set(all.map((b) => b.id))
  return [...out].filter((id) => known.has(id))
}

/**
 * Every blueprint a relation joins to one of `sources`, either way, and on
 * from there: what a read may step into when the model cannot say what it
 * reads.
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
   * Builds the catalog at `at` for what a read of `sources` with `columns`
   * reads (`pastReads`), and calls `fn` with a reader of it. The reader reads
   * only inside `fn`. The past is built in Postgres and derived a page at a
   * time, so the hub's memory holds a page, never the history; a past larger
   * than `most` is refused (`PastTooLarge`) before any of it is
   * read into the hub.
   */
  async read<T>(at: Date, sources: readonly PastSource[], columns: QuerySpec['columns'], fn: (reader: Reader) => Promise<T>): Promise<T> {
    const resolved = sources.map((s) => ({ ...s, blueprint: this.deps.blueprints.resolve(s.blueprint) }))
    const blueprints = pastReads(this.deps.model, this.deps.blueprints.list(), resolved, columns)
    return timed('history.past', () => this.deps.db.tx(async (client) => {
      const started = new Date()
      const entities = await this.build(client, blueprints, at)
      if (entities > this.deps.most) {
        this.deps.log.warn('past refused: larger than one read builds', { at, blueprints: blueprints.length, entities, most: this.deps.most })
        throw new PastTooLarge(entities, this.deps.most)
      }
      const reader = new Reader(client, this.deps.blueprints, this.deps.sources, this.deps.icons)
      reader.now = () => at.getTime()
      let after: [string, string] = ['', '']
      for (;;) {
        const page = (await client.query<EntityRow>(`SELECT * FROM pg_temp.entities WHERE (blueprint, key) > ($1, $2) ORDER BY blueprint, key LIMIT ${DERIVE_PAGE}`, after)).rows
        if (!page.length) break
        await keepRows(client, rowsOf(await reader.derivation(page)), started)
        const last = page.at(-1)!
        after = [last.blueprint, last.key]
      }
      this.deps.log.info('past built', { at, blueprints: blueprints.length, entities, ms: Date.now() - started.getTime() })
      return fn(reader)
    }))
  }

  /** The temporary tables of the past, filled from the history in Postgres: entities with their layers then, and the links that stood then. Answers how many entities it holds. */
  private async build(client: pg.PoolClient, blueprints: readonly string[], at: Date): Promise<number> {
    await client.query(`CREATE TEMPORARY TABLE entities (LIKE public.entities INCLUDING ALL) ON COMMIT DROP`)
    await client.query(`CREATE TEMPORARY TABLE relations (LIKE public.relations INCLUDING ALL) ON COMMIT DROP`)
    await client.query(`CREATE TEMPORARY TABLE derived (LIKE public.derived INCLUDING ALL) ON COMMIT DROP`)
    const entities = await this.deps.history.build(client, blueprints, at)
    if (entities > this.deps.most) return entities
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
    return entities
  }
}
