// The catalog as it stood at a moment (ORY-3004). One transaction on one
// connection builds the past in temporary tables named `entities`,
// `relations`, and `derived`, which Postgres reads before the real ones on
// that connection, and hands a `Reader` over that connection to whoever asked:
// the ordinary read side, with no change, so a filter, a sort, a mirror, an
// aggregation, a calculation, and a relation path read the past the way they
// read today. The rows come from the history `value-history.ts` keeps; who may
// see what is the reader's view as it stands now. Nothing outlives the
// transaction.
//
// A read builds only the entities it reaches, never a whole kind it merely
// joins to: the rows it lists (by their keys, where its filter names them),
// what its filter and its path columns step to, and what deriving each of
// those reads in turn (`derivationSteps` in `read.ts`), each read from the
// history by its key. It derives only the rows its filter's stored part can
// match (`loosened`). The history never passes through the hub's memory, and
// a moment built once serves every read a caller makes of it (`Past.at`),
// such as a report's data sets at the end of one period, each read building
// only what the ones before it did not. A hub builds a few pasts at once and
// lets a few more wait (`PastBusy`); a past whose caller has gone stops
// (`PastGone`).

import type pg from 'pg'
import type { QuerySpec } from '../shared/api.ts'
import { pathColumn } from '../shared/answer.ts'
import { parsePath, type Hop } from '../shared/filter.ts'
import { entityId, isDerived, parseEntityId, type Blueprint, type EntityRef, type Filter } from '../shared/model.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import type { EntityRow } from './entities.ts'
import { keepRows, rowsOf } from './derive.ts'
import type { Logger } from './log.ts'
import { timed } from './metrics.ts'
import { Reader, type DerivationSteps } from './read.ts'
import type { Sources } from './sources.ts'
import type { ValueHistory } from './value-history.ts'

export interface PastDeps {
  db: Db
  blueprints: Blueprints
  sources: Sources
  icons: { has(name: string): boolean; names(): string[] }
  history: ValueHistory
  /** What deriving an entity of each blueprint reads beside it. */
  model: PastModel
  /** The most entities one moment builds: past it the read is refused, never let take the hub's memory. */
  most: number
  /** How many moments are built at once. */
  atOnce: number
  /** How many more wait for a turn; one past that is refused. */
  waiting: number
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
  /** Whether each entity's earliest known state was carried back to the moment (ORY-3005): only a partial read carries. */
  carried: boolean
}

/** What a read of the past carried back for one entity (ORY-3005). */
export interface Carried {
  /** What of it was carried: `state` (it exists only by carrying), a field, or `r:` and a relation. */
  parts: Set<string>
  /** Whether a value worked out for it reads an entity something was carried for. */
  reads: boolean
}

/** What a reader of the past is handed beside the reader. */
export interface PastBuilt {
  read: PastRead
  /** What was carried back for each of these entities, by entity id; an entity nothing touches is absent. */
  carried(refs: readonly EntityRef[]): Promise<Map<string, Carried>>
}

/** What deriving an entity reads beside it, by blueprint: `derivationSteps` in `read.ts`. */
export interface PastModel {
  derivationSteps(id: string): DerivationSteps
}

/** What one source of a read names: its blueprint, and the filter it is read with. */
export interface PastSource {
  blueprint: string
  filter?: Filter
}

/** How a moment is read: whether it carries state back (ORY-3005), and the signal that says its caller has gone. */
export interface PastOptions {
  carry?: boolean
  signal?: AbortSignal
}

/** One moment of the past (`Past.at`): each read of it builds and derives what it reaches that no read before it did. */
export interface PastMoment {
  /** How the moment stands against what the history keeps. */
  described: PastRead
  /** Reads `sources` with `columns` at the moment. */
  read<T>(sources: readonly PastSource[], columns: QuerySpec['columns'], fn: (reader: Reader, built: PastBuilt) => Promise<T>): Promise<T>
}

/** A read of the past that would build more than the hub reads at once. */
export class PastTooLarge extends Error {
  readonly entities: number
  constructor(entities: number, most: number) {
    super(`the catalog at that moment holds more than ${most.toLocaleString('en-US')} entities across what this query reaches, more than one read of the past may build: read fewer rows, or fewer path columns`)
    this.entities = entities
  }
}

/** A read of the past refused because as many as the hub builds at once are under way and as many as may wait are waiting. */
export class PastBusy extends Error {
  /** When to ask again, in seconds. */
  readonly retryAfterSeconds = 30
  constructor() {
    super('the hub is reading as many pasts as it reads at once, and as many wait: ask again shortly')
  }
}

/** A read of the past stopped because whoever asked for it has gone. */
export class PastGone extends Error {
  constructor() {
    super('the read of the past was stopped: whoever asked for it has gone')
  }
}

/** How many entities of the past are derived at once. */
const DERIVE_PAGE = 500
/** How many entities are read from the history in one statement. */
const BUILD_PAGE = 2000
/** When a row of an entity's stored values alone is kept: before any derived row, so one replaces it. */
const STUB_AT = new Date(0)

/** A filter that holds everywhere, and one that holds nowhere. */
const EVERY: Filter = { and: [] }
const NONE: Filter = { or: [] }
/** What the hub keeps about every entity that a list reads from the entity's own row, never from what is derived. */
const ROW_NAMES = new Set(['key', 'title', 'blueprint', 'state', 'owner', 'createdAt', 'updatedAt', 'lastSeenAt'])

/**
 * A filter loosened to what an entity's stored values and links decide:
 * every leaf that reads what is derived (a derived field, the status, the
 * icon, a scorecard, the search text, what a relation reaches) holds where
 * that keeps the entity, under a `not` as well. It matches every entity the
 * filter matches, and judges what it keeps as the filter does.
 */
export function loosened(f: Filter, bp: Blueprint | undefined, keeps = true): Filter {
  if ('and' in f) return { and: f.and.map((g) => loosened(g, bp, keeps)) }
  if ('or' in f) return { or: f.or.map((g) => loosened(g, bp, keeps)) }
  if ('not' in f) return { not: loosened(f.not, bp, !keeps) }
  return storedLeaf(f, bp) ? f : keeps ? EVERY : NONE
}

/** Whether a leaf reads only an entity's stored values and links. */
function storedLeaf(f: Filter, bp: Blueprint | undefined): boolean {
  if ('state' in f || 'relatedTo' in f) return true
  if ('relation' in f) return !f.where
  if (!('field' in f)) return false
  const name = f.field
  if (name.startsWith('$')) return ROW_NAMES.has(name.slice(1))
  const bare = name.startsWith('fields.') ? name.slice(7) : name
  const def = bp?.fields[bare]
  if (def) return !isDerived(def) && def.type !== 'healthcheck'
  return !name.startsWith('fields.') && ROW_NAMES.has(name)
}

/**
 * The only keys a filter can match, where it names them (`$key` equal to one
 * or in a list, alone or under an `and`, or in every branch of an `or`); null
 * where it may match any.
 */
export function keysNamed(f: Filter | undefined, bp: Blueprint | undefined): Set<string> | null {
  if (!f) return null
  if ('and' in f) {
    const named = f.and.map((g) => keysNamed(g, bp)).filter((k): k is Set<string> => !!k)
    if (!named.length) return null
    return new Set([...named[0]!].filter((k) => named.every((n) => n.has(k))))
  }
  if ('or' in f) {
    if (!f.or.length) return new Set()
    const out = new Set<string>()
    for (const g of f.or) {
      const named = keysNamed(g, bp)
      if (!named) return null
      for (const k of named) out.add(k)
    }
    return out
  }
  if (!('field' in f)) return null
  const isKey = f.field === '$key' || (f.field === 'key' && !bp?.fields.key)
  if (!isKey) return null
  if (f.op === 'eq' && f.value !== undefined && f.value !== null && typeof f.value !== 'object') return new Set([String(f.value)])
  if (f.op === 'in' && Array.isArray(f.value) && f.value.every((v) => v !== null && typeof v !== 'object')) return new Set(f.value.map(String))
  return null
}

/** The leaves of a filter that read what a relation reaches, as conditions of the entity they are on. */
function relationLeaves(f: Filter): { relation: string; where?: Filter }[] {
  if ('and' in f) return f.and.flatMap(relationLeaves)
  if ('or' in f) return f.or.flatMap(relationLeaves)
  if ('not' in f) return relationLeaves(f.not)
  return 'relation' in f ? [f] : []
}

/** The entities a filter names by `relatedTo`. */
function relatedNamed(f: Filter): EntityRef[] {
  if ('and' in f) return f.and.flatMap(relatedNamed)
  if ('or' in f) return f.or.flatMap(relatedNamed)
  if ('not' in f) return relatedNamed(f.not)
  if (!('relatedTo' in f)) return []
  const ref = parseEntityId(f.relatedTo)
  return ref ? [ref] : []
}

/** Refs by blueprint. */
function byBlueprint(refs: readonly EntityRef[]): Map<string, EntityRef[]> {
  const out = new Map<string, EntityRef[]>()
  for (const r of refs) {
    let list = out.get(r.blueprint)
    if (!list) out.set(r.blueprint, (list = []))
    list.push(r)
  }
  return out
}

/** Each ref once. */
function unique(refs: readonly EntityRef[]): EntityRef[] {
  return [...new Map(refs.map((r) => [entityId(r), r])).values()]
}

/** `refs` cut into pages of `size`. */
function* pagesOf<T>(refs: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < refs.length; i += size) yield refs.slice(i, i + size)
}

/** The columns of refs a statement takes as two arrays. */
function cols(refs: readonly EntityRef[]): [string[], string[]] {
  return [refs.map((r) => r.blueprint), refs.map((r) => r.key)]
}

/**
 * One moment of the past as it is built: what of it is in its tables so far,
 * and the steps that build more. Each step builds only what no step before it
 * did, so reads of one moment share what they reach.
 */
class Building {
  private readonly deps: PastDeps
  readonly client: pg.PoolClient
  readonly reader: Reader
  private readonly at: Date
  private readonly carry: boolean
  private readonly signal: AbortSignal | undefined
  private readonly started = new Date()
  /** The entities asked of the history, whether or not they stood then. */
  private readonly asked = new Set<string>()
  /** The entities that stood then: those in the past's `entities`. */
  readonly stood = new Set<string>()
  /** The entities whose own links are in the past's `relations`, with the rows of what they link to. */
  private readonly linked = new Set<string>()
  /** Who pointed at an entity is built, by `id|relation`, or `id|*` for every relation. */
  private readonly pointedAt = new Set<string>()
  /** The entities whose every read for deriving is built. */
  private readonly closed = new Set<string>()
  /** The entities kept as a row of their stored values alone, and those derived. */
  private readonly stubbed = new Set<string>()
  private readonly derived = new Set<string>()
  /** The blueprints every key of which was asked of the history. */
  private readonly keysAsked = new Map<string, EntityRef[]>()
  /** How many entities the tables held when Postgres last measured them. */
  private measured = 0
  derivedCount = 0

  constructor(deps: PastDeps, client: pg.PoolClient, at: Date, carry: boolean, signal: AbortSignal | undefined) {
    this.deps = deps
    this.client = client
    this.at = at
    this.carry = carry
    this.signal = signal
    this.reader = new Reader(client, deps.blueprints, deps.sources, deps.icons)
    this.reader.now = () => at.getTime()
  }

  /** Makes the moment's tables. */
  async begin(): Promise<void> {
    await this.client.query(`CREATE TEMPORARY TABLE entities (LIKE public.entities INCLUDING ALL) ON COMMIT DROP`)
    await this.client.query(`CREATE TEMPORARY TABLE relations (LIKE public.relations INCLUDING ALL) ON COMMIT DROP`)
    await this.client.query(`CREATE TEMPORARY TABLE derived (LIKE public.derived INCLUDING ALL) ON COMMIT DROP`)
    await this.deps.history.begin(this.client)
  }

  /** Stops here when whoever asked has gone. */
  private live(): void {
    if (this.signal?.aborted) throw new PastGone()
  }

  /** Every entity of `blueprint` that can stand at any moment, read from the history once. */
  async keysOf(blueprint: string): Promise<EntityRef[]> {
    let refs = this.keysAsked.get(blueprint)
    if (!refs) {
      this.live()
      refs = (await this.deps.history.keysOf(this.client, blueprint)).map((key) => ({ blueprint, key }))
      this.keysAsked.set(blueprint, refs)
    }
    return refs
  }

  /** Writes the rows of these entities as they stood; answers those that stood. */
  async rows(refs: readonly EntityRef[]): Promise<EntityRef[]> {
    const todo = unique(refs).filter((r) => !this.asked.has(entityId(r)))
    for (const page of pagesOf(todo, BUILD_PAGE)) {
      this.live()
      for (const r of page) this.asked.add(entityId(r))
      for (const r of await this.deps.history.build(this.client, page, this.at, this.carry)) this.stood.add(entityId(r))
      if (this.stood.size > this.deps.most) {
        this.deps.log.warn('past refused: larger than one read builds', { at: this.at, entities: this.stood.size, most: this.deps.most })
        throw new PastTooLarge(this.stood.size, this.deps.most)
      }
    }
    return refs.filter((r) => this.stood.has(entityId(r)))
  }

  /** Writes the rows of these entities, their own links as they stood, and the rows of what each links to; answers those that stood. */
  async links(refs: readonly EntityRef[]): Promise<EntityRef[]> {
    const stood = await this.rows(refs)
    const todo = unique(stood).filter((r) => !this.linked.has(entityId(r)))
    for (const page of pagesOf(todo, BUILD_PAGE)) {
      this.live()
      for (const r of page) this.linked.add(entityId(r))
      await this.deps.history.buildLinks(this.client, page, this.at, this.carry)
      const targets = await this.client.query<EntityRef>(
        `SELECT DISTINCT target_blueprint AS blueprint, target_key AS key FROM pg_temp.relations
         WHERE (blueprint, key) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
        cols(page),
      )
      await this.rows(targets.rows)
    }
    return stood
  }

  /** The links that stood from these entities through `relations`, with the rows of their ends built, by the id of where each starts. */
  private async linksFrom(refs: readonly EntityRef[], relations: readonly string[]): Promise<Map<string, { relation: string; end: EntityRef }[]>> {
    const out = new Map<string, { relation: string; end: EntityRef }[]>()
    const stood = await this.links(refs)
    if (!stood.length || !relations.length) return out
    const res = await this.client.query<{ blueprint: string; key: string; relation: string; tb: string; tk: string }>(
      `SELECT DISTINCT blueprint, key, relation, target_blueprint AS tb, target_key AS tk FROM pg_temp.relations
       WHERE (blueprint, key) IN (SELECT * FROM unnest($1::text[], $2::text[])) AND relation = ANY($3::text[])`,
      [...cols(stood), [...new Set(relations)]],
    )
    for (const r of res.rows) {
      const end = { blueprint: r.tb, key: r.tk }
      if (!this.stood.has(entityId(end))) continue
      const id = `${r.blueprint}:${r.key}`
      let list = out.get(id)
      if (!list) out.set(id, (list = []))
      list.push({ relation: r.relation, end })
    }
    return out
  }

  /**
   * Who pointed at these entities as they stood, through `relations` or,
   * with none, through every relation, by the id of what they point at: each
   * found from what the history says ever pointed at them, read through its
   * index on what a link points at, and built with its own links.
   */
  async pointersTo(refs: readonly EntityRef[], relations: readonly string[] | null): Promise<Map<string, { relation: string; from: EntityRef }[]>> {
    const out = new Map<string, { relation: string; from: EntityRef }[]>()
    const stood = unique(await this.rows(refs))
    if (!stood.length || relations?.length === 0) return out
    const asked = relations ? [...new Set(relations)] : null
    const todo = new Map<string, { refs: EntityRef[]; relations: Set<string> | null }>()
    for (const r of stood) {
      const id = entityId(r)
      if (this.pointedAt.has(`${id}|*`)) continue
      const missing = asked ? asked.filter((rel) => !this.pointedAt.has(`${id}|${rel}`)) : null
      if (missing && !missing.length) continue
      const k = missing ? missing.join(',') : '*'
      let t = todo.get(k)
      if (!t) todo.set(k, (t = { refs: [], relations: missing ? new Set(missing) : null }))
      t.refs.push(r)
    }
    for (const t of todo.values()) for (const page of pagesOf(t.refs, BUILD_PAGE)) {
      this.live()
      for (const r of page) for (const rel of t.relations ?? ['*']) this.pointedAt.add(`${entityId(r)}|${rel}`)
      await this.links(await this.deps.history.pointers(this.client, page, t.relations ? [...t.relations] : null))
    }
    const res = await this.client.query<{ blueprint: string; key: string; relation: string; tb: string; tk: string }>(
      `SELECT DISTINCT blueprint, key, relation, target_blueprint AS tb, target_key AS tk FROM pg_temp.relations
       WHERE (target_blueprint, target_key) IN (SELECT * FROM unnest($1::text[], $2::text[])) AND ($3::text[] IS NULL OR relation = ANY($3::text[]))`,
      [...cols(stood), asked],
    )
    for (const r of res.rows) {
      const from = { blueprint: r.blueprint, key: r.key }
      if (!this.stood.has(entityId(from))) continue
      const id = `${r.tb}:${r.tk}`
      let list = out.get(id)
      if (!list) out.set(id, (list = []))
      list.push({ relation: r.relation, from })
    }
    return out
  }

  /**
   * The ends of several relation paths, each from its own entities, walked
   * side by side a hop at a time, so a hop costs a few statements however
   * many paths take it. Every entity a path steps through is built on the
   * way, with its links.
   */
  async walk(walkers: readonly { from: readonly EntityRef[]; hops: readonly Hop[] }[]): Promise<EntityRef[][]> {
    const at = walkers.map((w) => unique(w.from))
    for (let depth = 0; ; depth++) {
      const live = walkers.flatMap((w, i) => (w.hops.length > depth && at[i]!.length ? [i] : []))
      if (!live.length) break
      const hop = (i: number) => walkers[i]!.hops[depth]!
      const outward = live.filter((i) => !hop(i).incoming)
      const inward = live.filter((i) => hop(i).incoming)
      const links = await this.linksFrom(outward.flatMap((i) => at[i]!), outward.map((i) => hop(i).relation))
      const pointed = await this.pointersTo(inward.flatMap((i) => at[i]!), inward.map((i) => hop(i).relation))
      for (const i of live) {
        const h = hop(i)
        const next: EntityRef[] = []
        for (const r of at[i]!) {
          if (h.incoming) for (const p of pointed.get(entityId(r)) ?? []) {
            if (p.relation === h.relation && (!h.from || p.from.blueprint === h.from)) next.push(p.from)
          }
          else for (const l of links.get(entityId(r)) ?? []) if (l.relation === h.relation) next.push(l.end)
        }
        at[i] = unique(next)
      }
    }
    return walkers.map((w, i) => (w.hops.length ? at[i]! : []))
  }

  /**
   * Builds everything deriving these entities reads, as `derivation` in
   * `read.ts` reads it: their own links and what they link to, who points at
   * them where that is read, each path their derived fields and status
   * follow, who points at a path's ends where a filter on them asks, and, for
   * an end derived in turn, all of this again.
   */
  async closure(refs: readonly EntityRef[]): Promise<void> {
    let todo = unique(refs).filter((r) => !this.closed.has(entityId(r)))
    while (todo.length) {
      for (const r of todo) this.closed.add(entityId(r))
      const stood = await this.links(todo)
      const pointed: EntityRef[] = []
      const walkers: { from: EntityRef[]; hops: Hop[]; deep: boolean; pointedEnds: boolean }[] = []
      for (const [blueprint, group] of byBlueprint(stood)) {
        const steps = this.deps.model.derivationSteps(blueprint)
        if (steps.pointed) pointed.push(...group)
        for (const path of steps.paths) walkers.push({ from: group, hops: path.hops, deep: path.deep, pointedEnds: path.pointedEnds })
      }
      await this.pointersTo(pointed, null)
      const ends = await this.walk(walkers)
      await this.pointersTo(walkers.flatMap((w, i) => (w.pointedEnds ? ends[i]! : [])), null)
      todo = unique(walkers.flatMap((w, i) => (w.deep ? ends[i]! : []))).filter((r) => !this.closed.has(entityId(r)))
    }
  }

  /** Asks Postgres to measure the tables once they have grown by a fifth, so a list's plan fits what they hold. */
  async measure(): Promise<void> {
    if (this.stood.size <= this.measured * 1.2 + 100) return
    this.measured = this.stood.size
    await this.client.query('ANALYZE pg_temp.entities')
    await this.client.query('ANALYZE pg_temp.relations')
    await this.client.query('ANALYZE pg_temp.derived')
  }

  /** Keeps a row of each entity's stored values and links alone, older than any derived row, for those not kept or derived yet. */
  private async stub(refs: readonly EntityRef[]): Promise<void> {
    const todo = unique(await this.links(refs)).filter((r) => !this.stubbed.has(entityId(r)) && !this.derived.has(entityId(r)))
    for (const page of pagesOf(todo, DERIVE_PAGE)) {
      this.live()
      for (const r of page) this.stubbed.add(entityId(r))
      const rows = await this.rowsOf(page)
      await keepRows(this.client, rowsOf({ entities: await this.reader.storedOf(rows), reads: new Map(), expires: new Map(), pointed: new Map() }), STUB_AT)
    }
  }

  /** Derives these entities, once everything their derivation reads is built, and keeps each row. */
  async derive(refs: readonly EntityRef[]): Promise<void> {
    await this.closure(refs)
    const todo = unique(refs).filter((r) => this.stood.has(entityId(r)) && !this.derived.has(entityId(r)))
    for (const page of pagesOf(todo, DERIVE_PAGE)) {
      this.live()
      for (const r of page) this.derived.add(entityId(r))
      await keepRows(this.client, rowsOf(await this.reader.derivation(await this.rowsOf(page))), this.started)
      this.derivedCount += page.length
    }
  }

  /**
   * Derives what a list of `refs` with `filter` may take, as the list's own
   * SQL judges it: each is kept first as a row of its stored values and
   * links, with who points at it where the filter asks, and only those the
   * filter's stored part matches on that row (`loosened`) are derived. One
   * the stored part does not match cannot match the whole filter on that
   * same row, so the list never takes it. What a relation condition reaches
   * from those is derived the same way, by its `where`. Answers those derived.
   */
  async select(refs: readonly EntityRef[], filter: Filter | undefined): Promise<EntityRef[]> {
    const taken: EntityRef[] = []
    for (const [blueprint, group] of byBlueprint(unique(refs))) {
      let candidates: EntityRef[]
      if (!filter) candidates = await this.rows(group)
      else {
        await this.pointersTo(group, relationLeaves(filter).flatMap((leaf) => (leaf.relation.startsWith('<-') ? [parsePath(leaf.relation)[0]!.relation] : [])))
        await this.links(relatedNamed(filter))
        await this.stub(group)
        await this.measure()
        this.live()
        const asked = new Set(group.map(entityId))
        candidates = (await this.reader.matching(blueprint, loosened(filter, this.deps.blueprints.get(blueprint)))).filter((r) => asked.has(entityId(r)))
      }
      await this.derive(candidates)
      const reaching = filter ? relationLeaves(filter).filter((leaf) => leaf.where) : []
      const reached = await this.walk(reaching.map((leaf) => ({ from: candidates, hops: parsePath(leaf.relation).slice(0, 1) })))
      for (const [i, leaf] of reaching.entries()) await this.select(reached[i]!, leaf.where)
      taken.push(...candidates)
    }
    return taken
  }

  /** Builds what a path column reads from `refs`: the ends' rows, and, where it reads a field there, what deriving them reads. */
  async column(refs: readonly EntityRef[], path: string, field: string | null): Promise<void> {
    let hops: Hop[]
    try {
      hops = parsePath(path)
    } catch {
      return
    }
    const [ends] = await this.walk([{ from: refs, hops }])
    if (field !== null && !ROW_NAMES.has(field.replace(/^\$/, ''))) await this.closure(ends!)
  }

  /** The rows of these entities in the past's own tables. */
  private async rowsOf(refs: readonly EntityRef[]): Promise<EntityRow[]> {
    const res = await this.client.query<EntityRow>(
      `SELECT * FROM pg_temp.entities WHERE (blueprint, key) IN (SELECT * FROM unnest($1::text[], $2::text[])) ORDER BY blueprint, key`,
      cols(refs),
    )
    return res.rows
  }
}

/** A turn to build a moment, waited for in order. */
interface Waiter {
  resolve(): void
  reject(error: Error): void
}

export class Past {
  private readonly deps: PastDeps
  private running = 0
  private readonly line: Waiter[] = []

  constructor(deps: PastDeps) {
    this.deps = deps
  }

  /** How a read at this moment stands against what the history keeps. */
  async describe(at: Date, carry = true, now = new Date()): Promise<PastRead> {
    const wholeFrom = await this.deps.history.wholeFrom(now)
    const partial = at < wholeFrom
    return { at, wholeFrom, partial, carried: partial && carry }
  }

  /** Reads `sources` with `columns` at `at`: `at` for one read. */
  async read<T>(at: Date, sources: readonly PastSource[], columns: QuerySpec['columns'], fn: (reader: Reader, built: PastBuilt) => Promise<T>, opts: PastOptions = {}): Promise<T> {
    return this.at(at, (moment) => moment.read(sources, columns, fn), opts)
  }

  /**
   * Opens the catalog at `at` and calls `fn` with the moment: each read of
   * it builds what it reaches that no read before it built, derives what it
   * may list, and is handed a reader of it, which reads only inside `fn`. The
   * past is built in Postgres and derived a page at a time, so the hub's
   * memory holds a page, never the history; a past of more than `most`
   * entities is refused (`PastTooLarge`). With `carry`, a moment before the
   * history is whole reads each entity's earliest known state back (`build`
   * in `value-history.ts`, ORY-3005), and each read is told what was carried.
   * It waits its turn behind the moments already being built, or is refused
   * when too many wait (`PastBusy`), and stops when `signal` says its caller
   * has gone (`PastGone`), the statement under way included.
   */
  async at<T>(at: Date, fn: (moment: PastMoment) => Promise<T>, opts: PastOptions = {}): Promise<T> {
    const { signal } = opts
    // The turn is taken as the call is made, so the line keeps the order of the calls.
    await this.turn(signal)
    try {
      const described = await this.describe(at, opts.carry ?? true)
      return await timed('history.past', () => this.deps.db.tx(async (client) => {
        const building = new Building(this.deps, client, at, described.carried, signal)
        // A caller that goes stops the statement under way; the steps after it stop on their own.
        const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid
        const cancel = () => void this.deps.db.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => undefined)
        signal?.addEventListener('abort', cancel, { once: true })
        try {
          await building.begin()
          const built: PastBuilt = { read: described, carried: (refs) => this.carriedOf(client, refs, described.carried) }
          return await fn({
            described,
            read: async (sources, columns, read) => {
              const from = Date.now()
              const had = { entities: building.stood.size, derived: building.derivedCount }
              for (const source of sources) {
                const blueprint = this.deps.blueprints.resolve(source.blueprint)
                const bp = this.deps.blueprints.get(blueprint)
                const named = keysNamed(source.filter, bp)
                const refs = named ? [...named].map((key) => ({ blueprint, key })) : await building.keysOf(blueprint)
                const listed = await building.select(refs, source.filter)
                for (const c of columns) {
                  const id = typeof c === 'string' ? c : c.from[source.blueprint]
                  const path = id ? pathColumn(id) : null
                  if (path) await building.column(listed, path.path, path.field)
                }
              }
              await building.measure()
              this.deps.log.info('past read', { at, carried: described.carried, entities: building.stood.size - had.entities, derived: building.derivedCount - had.derived, held: building.stood.size, ms: Date.now() - from })
              if (signal?.aborted) throw new PastGone()
              return read(building.reader, built)
            },
          })
        } catch (error) {
          if (signal?.aborted) throw new PastGone()
          throw error
        } finally {
          signal?.removeEventListener('abort', cancel)
        }
      }))
    } finally {
      this.leave()
    }
  }

  /** Waits for a turn to build a moment: at once while fewer than `atOnce` are built, in order behind them while fewer than `waiting` wait. */
  private turn(signal: AbortSignal | undefined): Promise<void> {
    if (signal?.aborted) return Promise.reject(new PastGone())
    if (this.running < this.deps.atOnce) {
      this.running++
      return Promise.resolve()
    }
    if (this.line.length >= this.deps.waiting) {
      this.deps.log.warn('past refused: too many at once', { running: this.running, waiting: this.line.length })
      return Promise.reject(new PastBusy())
    }
    return new Promise<void>((resolve, reject) => {
      const gone = () => {
        const i = this.line.indexOf(waiter)
        if (i >= 0) this.line.splice(i, 1)
        reject(new PastGone())
      }
      const waiter: Waiter = {
        resolve: () => {
          signal?.removeEventListener('abort', gone)
          resolve()
        },
        reject,
      }
      signal?.addEventListener('abort', gone, { once: true })
      this.line.push(waiter)
    })
  }

  /** Gives the turn to the first in line, or frees it. */
  private leave(): void {
    const next = this.line.shift()
    if (next) next.resolve()
    else this.running--
  }

  /** What was carried for each of these entities, read in the past's own tables: its own parts, and whether its worked-out values read an entity something was carried for. */
  private async carriedOf(client: pg.PoolClient, refs: readonly EntityRef[], carry: boolean): Promise<Map<string, Carried>> {
    const out = new Map<string, Carried>()
    if (!carry || !refs.length) return out
    const res = await client.query<{ blueprint: string; key: string; parts: string[]; reads: boolean }>(
      `WITH asked AS (SELECT DISTINCT * FROM unnest($1::text[], $2::text[]) AS a(blueprint, key)),
       ids AS MATERIALIZED (SELECT DISTINCT blueprint || ':' || key AS id FROM pg_temp.carried),
       parts AS (SELECT c.blueprint, c.key, array_agg(c.part) AS parts FROM pg_temp.carried c JOIN asked a USING (blueprint, key) GROUP BY c.blueprint, c.key),
       readers AS (
         SELECT DISTINCT d.blueprint, d.key FROM pg_temp.derived d JOIN asked a USING (blueprint, key)
         CROSS JOIN LATERAL unnest(d.reads) AS r(id) JOIN ids ON ids.id = r.id
       )
       SELECT a.blueprint, a.key, COALESCE(p.parts, '{}') AS parts, r.key IS NOT NULL AS reads
       FROM asked a
       LEFT JOIN parts p USING (blueprint, key)
       LEFT JOIN readers r USING (blueprint, key)
       WHERE p.parts IS NOT NULL OR r.key IS NOT NULL`,
      [refs.map((r) => r.blueprint), refs.map((r) => r.key)],
    )
    for (const r of res.rows) if (r.parts.length || r.reads) out.set(`${r.blueprint}:${r.key}`, { parts: new Set(r.parts), reads: r.reads })
    return out
  }
}
