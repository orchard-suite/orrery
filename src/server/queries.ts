// Queries: the catalog read whole, on demand, across one or more blueprints.
// The grid reads a blueprint a page at a time as a person scrolls; a query
// reads every row that matches, of every blueprint it names, into one table
// with the columns the person picked, to look at, to export as a workbook, or
// to run an action on. A column may read a different field from each
// blueprint. A query is kept by name in its owner's library, may belong to one
// entity (its home, as an action's), and is shared with everyone, with one
// audience its owner is in, or with the people who own its home. Every row and every column is
// read through the reader's own view, so a shared query never shows anyone
// more than they may see.

import { randomBytes } from 'node:crypto'
import { plannedInput } from '../shared/input-kinds.ts'
import { plannedText, readPlanned } from '../shared/planned.ts'
import { CHANGE_COLUMNS, isChangeColumn, ROUTE_WORDS, RUN_COLUMNS, RUNS_SOURCE, STATE_CHANGE, type ChangeSpan, type ChangesRead, type GridClause, type QueryAnswer, type QueryAnswerGroup, type QueryAudiencesResponse, type QueryColumn, type QueryRange, type ReadRange, type QueryColumnSpec, type QueryResult, type QueryRow, type QuerySpec, type QueryView, type SaveQueryRequest, type SavedQuery } from '../shared/api.ts'
import { askedView, columnBudget, columnFormat, columnKind, columnLight, columnLink, keptRows, labelOf, META_COLUMNS, metaIn, pathColumn, shape, viewProblem, type AnswerGroup } from '../shared/answer.ts'
import { sheetMoney } from '../shared/currency.ts'
import { askerValue, FilterError, forAsker, matches, namesAsker, neighbourWheres, parsePath, whereSets, type Asker } from '../shared/filter.ts'
import { datasetOf, ENTITY_STATES, entityId, isDerived, parseEntityId, TITLE_FIELD, type ActionRun, type Blueprint, type Entity, type EntityRef, type EntityState, type Filter, type Identity } from '../shared/model.ts'
import { audienceGrants } from '../shared/policy.ts'
import { namesPeriod, PERIOD_COLUMNS, PERIOD_EXAMPLES, periodColumnValue, withPeriod, type Period } from '../shared/period.ts'
import type { Actions } from './actions.ts'
import type { Askers } from './askers.ts'
import type { Blueprints } from './blueprints.ts'
import { DatasetError, type DatasetRead, type Datasets } from './datasets.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { keysNamed, PastTooLarge, type Carried, type Past, type PastBuilt, type PastMoment } from './past.ts'
import { winningLayer, type Reader } from './read.ts'
import { inOrder, linkChanges, valueChanges, type Change } from './changes.ts'
import { BadRange, changeSpan, periodRange } from '../shared/range.ts'
import { SpanTooLarge, type ValueHistory } from './value-history.ts'
import type { View, Visibility } from './visibility.ts'
import { cellValue, workbook, type Sheet } from './xlsx.ts'
import { conditionsFilter, typesIn } from '../shared/clauses.ts'

/** The most blueprints one query reads. */
export const QUERY_SOURCES_MAX = 20
/** The most rows one answer holds, over every source. */
export const QUERY_ROWS_MAX = 50_000
/** How many rows are read at a time. */
const READ_PAGE = 1000
/** How many runs are read at a time. */
const RUN_PAGE = 2000
/** The most points of history one source read as its changes reads, of values and of links each: past it the read is refused, never cut short. */
export const CHANGE_POINTS_MAX = 250_000

/** One source of a query as the hub reads it: its conditions already made one filter, and checked against the reader's view. */
export interface ReadSource {
  blueprint: string
  /** For the runs source alone: its conditions on the run columns. */
  runClauses?: GridClause[]
  filter?: Filter
  states?: EntityState[]
  hidden?: boolean
  /** For a dataset, the time it is read over when it takes one (ORY-3012); for a source read as its changes, its span (ORY-3013). */
  range?: QueryRange
  /** Read as its changes (ORY-3013), its fields already checked against the reader's view. */
  changes?: ChangesRead
}

/**
 * A saved or sent query's sources as the hub reads them: each blueprint one
 * the reader sees some of, and each source's conditions one filter that reads
 * nothing they may not see. A blueprint the reader may not see is left out,
 * never marked, so a query shared with them reads what they may see of it;
 * only a reader who sees everything is told a blueprint is unknown, since
 * for them it is.
 */
export function sourcesOf(spec: QuerySpec, view: View, blueprints: Pick<Blueprints, 'get'> & Partial<Pick<Blueprints, 'narrowed'>>, log?: Pick<Logger, 'debug'>): ReadSource[] {
  return spec.sources.flatMap((s): ReadSource[] => {
    // Runs are filtered by their own columns, and each reader sees the runs the runs list shows them.
    if (s.blueprint === RUNS_SOURCE) return [{ blueprint: RUNS_SOURCE, runClauses: s.clauses.filter((c) => c.field) }]
    if (datasetOf(s.blueprint) !== null) {
      // A dataset's rows are read whole and its conditions judged on them here; whether the reader may read it is asked as it is read.
      const data = blueprints.get(s.blueprint)
      if (!data) {
        if (view.all) throw new QueryError(`Unknown dataset "${datasetOf(s.blueprint)}"`, 404)
        log?.debug('query source left out: no such dataset', { source: s.blueprint })
        return []
      }
      const filter = conditionsFilter(s.clauses, s.search, typesIn(data, (id) => blueprints.get(id)))
      return [{ blueprint: s.blueprint, ...(filter ? { filter } : {}), ...(spec.range ? { range: spec.range } : {}) }]
    }
    // A source may name a blueprint by an id it had before: it is read, and judged against the reader's view, by the id it has now.
    const bp = blueprints.get(s.blueprint)
    if (!bp || !view.seesSome(bp.id)) {
      if (view.all) throw new QueryError(`Unknown blueprint "${s.blueprint}"`, 404)
      log?.debug('query source left out: not seen by the reader', { blueprint: s.blueprint })
      return []
    }
    log?.debug('query source read', { blueprint: bp.id })
    // A value is read as the field it tests holds it, along a relation's own conditions too. A source that names a
    // kind folded into another reads only what the fold marked, as the reader's own condition.
    const asked = conditionsFilter(s.clauses, s.search, typesIn(bp, (id) => blueprints.get(id)))
    const filter = blueprints.narrowed ? blueprints.narrowed(s.blueprint, asked) : asked
    const read = filter ? view.refusedQuery(bp.id, filter) : null
    if (read) throw new QueryError(`The filter reads "${read}", which you cannot see`, 403)
    return [{ blueprint: bp.id, ...(filter ? { filter } : {}), ...(s.states ? { states: s.states } : {}), ...(s.hidden ? { hidden: true } : {}), ...(s.changes ? { changes: { ...(s.changes.fields ? { fields: [...new Set(s.changes.fields)] } : {}) }, ...(spec.range ? { range: spec.range } : {}) } : {}) }]
  })
}

/** A group as an answer carries it: what it holds and adds up to, and, for one with no groups inside it, where its shown rows stand among the answer's rows, so a caller folds it. */
function groupSummary(g: AnswerGroup, at: ReadonlyMap<QueryRow, number>): QueryAnswerGroup {
  return { column: g.column, value: g.path.at(-1) === null ? null : labelOf(g.value), count: g.count, totals: g.totals, ...(g.groups ? { groups: g.groups.map((inner) => groupSummary(inner, at)) } : { rows: g.rows.flatMap((r) => at.get(r) ?? []) }) }
}

export class QueryError extends Error {
  readonly status: 400 | 403 | 404 | 502
  constructor(message: string, status: 400 | 403 | 404 | 502 = 400) {
    super(message)
    this.status = status
  }
}

interface SavedRow {
  id: string
  title: string
  description: string | null
  owner: string
  shared: boolean
  audience: string | null
  home: string | null
  home_shared: boolean
  spec: QuerySpec
  created_at: Date
  updated_at: Date
}

export interface QueriesDeps {
  db: Db
  actions: Actions
  reader: Reader
  blueprints: Blueprints
  datasets: Datasets
  visibility: Pick<Visibility, 'accessPolicy' | 'grantsLetIn' | 'homeLetsIn' | 'view'>
  /** What `@me` and the day names stand for, for whoever a query is read for. */
  askers: Pick<Askers, 'of'>
  /** The reader of the past; a hub without it reads only the catalog as it is. */
  past?: Past
  /** The history a source read as its changes reads (ORY-3013); a hub without it reads none. */
  history?: ValueHistory
  log: Logger
}

/** When a query reads: as of a moment in the past, and for a period whose names it fills in. */
export interface QueryMoment {
  asOf?: Date
  period?: Period
  /**
   * Whether a moment before the history is whole carries each entity's
   * earliest known state back to it (ORY-3005). On unless a caller turns it
   * off: an estimated past, marked, says more than an empty one.
   */
  carry?: boolean
  /** The moment of the past `asOf` names, opened already for several reads (`Queries.at`); left out, the read opens its own. */
  past?: PastMoment
  /** Says the caller has gone, so a read of the past stops. */
  signal?: AbortSignal
  /** The clock the day names are read on, in place of the reader's own: a report's (ORY-5012). */
  zone?: string
}

/** The columns that name what a row is, never what it held: known whenever the row is. */
const NAMES_ROW = new Set(['$key', 'key', '$type', 'type', 'blueprint'])

/**
 * An answer read from a past that carried state back (ORY-3005), with each
 * row naming, in `estimated`, the columns whose value rests on something
 * carried, and each such column marked estimated. A row whose entity exists
 * only by carrying rests on it whole, but for what names it. Otherwise a
 * stored field rests on it where that field was carried; a relation column,
 * where its first relation was or a value worked out for it reads something
 * carried; a worked-out field, where anything of its entity was carried or
 * it reads something that was; and the title, where it was carried.
 */
export function carriedMarks(result: QueryResult, carried: ReadonlyMap<string, Carried>, derived: (blueprint: string, field: string) => boolean): QueryResult {
  if (!carried.size) return result
  const marked = new Set<number>()
  const rests = (id: string, blueprint: string, c: Carried): boolean => {
    if (NAMES_ROW.has(id)) return false
    if (c.parts.has('state')) return true
    if (id === 'title') return c.parts.has('title')
    if (id.startsWith('$') || id === 'state') return false
    const path = pathColumn(id)
    if (path) {
      const [first] = parsePath(path.path)
      return c.reads || (!!first && !first.incoming && c.parts.has(`r:${first.relation}`))
    }
    if (derived(blueprint, id)) return c.reads || c.parts.size > 0
    return c.parts.has(id)
  }
  const rows = result.rows.map((r) => {
    const c = carried.get(`${r.blueprint}:${r.key}`)
    if (!c) return r
    const estimated = result.columns.flatMap((col, i) => {
      const id = col.from[r.blueprint]
      return id && rests(id, r.blueprint, c) ? (marked.add(i), [col.id]) : []
    })
    return estimated.length ? { ...r, estimated } : r
  })
  return { ...result, rows, columns: result.columns.map((c, i) => (marked.has(i) ? { ...c, estimated: true } : c)) }
}

/**
 * An answer read before the history was whole, with each empty value marked
 * as unknown on its row and each column holding one marked estimated. The
 * columns every entity has (its key, title, kind) are known whenever the
 * entity is.
 */
export function noHistory(result: QueryResult): QueryResult {
  const marked = new Set<number>()
  const rows = result.rows.map((r) => {
    if (r.blueprint === RUNS_SOURCE || datasetOf(r.blueprint) !== null) return r
    const unknown = result.columns.flatMap((c, i) => (!c.id.startsWith('$') && !BARE_KNOWN.has(c.id) && c.from[r.blueprint] && empty(r.values[i]) ? (marked.add(i), [c.id]) : []))
    return unknown.length ? { ...r, noHistory: unknown } : r
  })
  return { ...result, rows, columns: result.columns.map((c, i) => (marked.has(i) ? { ...c, estimated: true } : c)) }
}

/** The columns read from an entity's own head, known whenever the entity is. */
const BARE_KNOWN = new Set(['title', 'key', 'type', 'state', 'blueprint'])
const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)

export class Queries {
  private readonly deps: QueriesDeps

  constructor(deps: QueriesDeps) {
    this.deps = deps
  }

  /** A query's sources as the hub reads them, through `sourcesOf`. */
  sources(spec: QuerySpec, view: View): ReadSource[] {
    return sourcesOf(spec, view, { get: (id) => this.kind(id), narrowed: (id, filter) => this.deps.blueprints.narrowed(id, filter) }, this.deps.log)
  }

  /** A blueprint, or a dataset read as one, by the id a source names; undefined when there is neither. */
  kind(id: string): Blueprint | undefined {
    if (datasetOf(id) === null) return this.deps.blueprints.get(id)
    return this.deps.datasets.blueprints().find((b) => b.id === id)
  }

  /** Every blueprint, and every dataset read as one: what a column's kind and format are worked out against. */
  private kinds(): Blueprint[] {
    return [...this.deps.blueprints.list(), ...this.deps.datasets.blueprints()]
  }

  /**
   * Every row the sources match, as the reader may see it, with the columns
   * asked for. Given a moment (`at.asOf`), the catalog's sources are read as
   * they stood then, through `past.ts` (ORY-3004); given a period, its names
   * in a condition and its columns are filled in (ORY-5012). Before the
   * history is whole, each entity's earliest known state is carried back
   * unless `at.carry` is false, and what rests on it is marked (ORY-3005).
   */
  async run(sources: readonly ReadSource[], columns: QuerySpec['columns'], view: View, identity?: Identity, at: QueryMoment = {}): Promise<QueryResult> {
    // Who it is read for, now: what `@me` and the day names in its conditions stand for, and in its view's, which the answer carries.
    const who = identity ? await this.deps.askers.of(identity, { ...(at.zone ? { zone: at.zone } : {}), sees: (r) => view.seesEntity(r) }) : null
    const asked = who ? { asked: { address: who.address, times: who.times } } : {}
    // A query that names a report's period reads nothing without one, so it says so in place of an empty answer.
    if (!at.period && (namesPeriod(sources) || namesPeriod(columns))) throw new QueryError(`It reads for a report's period: name one (${PERIOD_EXAMPLES}), or read it in its report`, 400)
    const filled = this.filled(sources, at, who)
    const catalog = this.catalogOf(filled)
    if (!at.asOf || !catalog.length || !this.deps.past) return { ...(await this.read(this.deps.reader, filled, columns, view, identity, at)), ...asked }
    const past = this.deps.past
    const asOf = at.asOf
    const derived = (blueprint: string, field: string) => {
      const def = this.deps.blueprints.get(blueprint)?.fields[field]
      return !!def && isDerived(def)
    }
    const readPast = async (reader: Reader, built: PastBuilt) => {
      const answer = await this.read(reader, filled, columns, view, identity, at)
      return { result: carriedMarks(answer, await built.carried(answer.rows), derived), read: built.read }
    }
    const { result, read } = await (at.past ? at.past.read(catalog, columns, readPast) : past.read(asOf, catalog, columns, readPast, { carry: at.carry ?? true, ...(at.signal ? { signal: at.signal } : {}) })).catch((error: unknown) => {
      if (error instanceof PastTooLarge) throw new QueryError(error.message, 400)
      throw error
    })
    const flagged = read.partial ? noHistory(result) : result
    return { ...flagged, asOf: { at: asOf.toISOString(), wholeFrom: read.wholeFrom.toISOString(), partial: read.partial, carried: read.carried }, ...asked }
  }

  /**
   * Opens the moment `asOf` once (ORY-3004) and calls `fn` with what each
   * read passes to `run` as its moment: several reads of one moment, such as
   * a report's data sets at the end of a period, share one past, and each
   * builds only what the reads before it did not reach. With no past to read,
   * each read reads as `run` alone would.
   */
  async at<T>(asOf: Date, carry: boolean, period: Period | undefined, fn: (at: QueryMoment) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const base: QueryMoment = { asOf, carry, ...(period ? { period } : {}), ...(signal ? { signal } : {}) }
    if (!this.deps.past) return fn(base)
    return this.deps.past.at(asOf, (past) => fn({ ...base, past }), { carry, ...(signal ? { signal } : {}) }).catch((error: unknown) => {
      if (error instanceof PastTooLarge) throw new QueryError(error.message, 400)
      throw error
    })
  }

  /**
   * The sources with a period's names filled in, and who asks where they
   * name them: a filter's `@me` and day names, and a run condition's. A
   * filter that names the reader's own entity, when the catalog holds none
   * they see, is refused.
   */
  private filled(sources: readonly ReadSource[], at: QueryMoment, who: Asker | null): readonly ReadSource[] {
    const filter = (f: Filter): Filter => {
      const dated = at.period ? withPeriod(f, at.period) : f
      if (!who || !namesAsker(dated)) return dated
      try {
        return forAsker(dated, who)
      } catch (error) {
        if (error instanceof FilterError) throw new QueryError(error.message, 400)
        throw error
      }
    }
    return sources.map((s) => ({
      ...s,
      ...(s.filter ? { filter: filter(s.filter) } : {}),
      ...(s.runClauses ? { runClauses: s.runClauses.map((c) => runClause(c, at, who)) } : {}),
    }))
  }

  /** The sources that read the catalog as of a moment: neither the runs, a dataset, nor a source read as its changes, which reads a span of the history and the catalog as it is. */
  private catalogOf(sources: readonly ReadSource[]): ReadSource[] {
    return sources.filter((s) => s.blueprint !== RUNS_SOURCE && datasetOf(s.blueprint) === null && !s.changes)
  }

  /** `run` over one reader: the catalog as it is, or as it stood. */
  private async read(reader: Reader, sources: readonly ReadSource[], columns: QuerySpec['columns'], view: View, identity: Identity | undefined, at: QueryMoment): Promise<QueryResult> {
    const started = Date.now()
    const bps = sources.filter((s) => s.blueprint !== RUNS_SOURCE).map((s) => this.blueprint(s.blueprint))
    const changed = sources.flatMap((s) => (s.changes ? [this.deps.blueprints.resolve(s.blueprint)] : []))
    const cols = this.columns(columns, bps, view, sources.some((s) => s.blueprint === RUNS_SOURCE), at.period, changed)
    const rows: QueryRow[] = []
    const counts: Record<string, number> = {}
    const ranges: Record<string, ReadRange> = {}
    const spans: Record<string, ChangeSpan> = {}
    let truncated = false
    for (const source of sources) {
      if (source.blueprint === RUNS_SOURCE) {
        if (!identity) throw new QueryError('Runs are read as someone: they show each person what they may see', 400)
        const read = await this.runRows(source.runClauses ?? [], cols, view, identity, QUERY_ROWS_MAX - rows.length)
        rows.push(...read.rows)
        counts[RUNS_SOURCE] = read.rows.length
        if (read.truncated) truncated = true
        continue
      }
      const dataset = datasetOf(source.blueprint)
      if (dataset !== null) {
        if (!identity) throw new QueryError('A dataset is read as someone: its tool runs as a call of theirs', 400)
        if (!(await this.deps.datasets.open(dataset, identity, view))) {
          this.deps.log.debug('query source left out: the dataset is not open to the reader', { dataset, by: identity.name })
          continue
        }
        let read: DatasetRead
        try {
          read = await this.deps.datasets.read(dataset, identity, view, false, periodRange(source.range, at.period))
        } catch (error) {
          if (error instanceof DatasetError) throw new QueryError(error.message, error.status === 409 ? 400 : error.status)
          throw error
        }
        const data = bps.find((b) => b.id === source.blueprint)!
        const room = QUERY_ROWS_MAX - rows.length
        let matched = 0
        for (const [i, values] of read.rows.entries()) {
          const e = rowEntity(data, read, values, i)
          if (source.filter && !matches(e, source.filter)) continue
          matched++
          if (matched > room) {
            truncated = true
            continue
          }
          rows.push({ blueprint: data.id, key: e.key, values: cols.map((c) => { const id = c.from[data.id]; return id ? valueOf(e, id, data) : null }) })
        }
        counts[data.id] = matched
        if (read.range) ranges[data.id] = read.range
        if (read.truncated) truncated = true
        continue
      }
      const bp = bps.find((b) => b.id === this.deps.blueprints.resolve(source.blueprint))!
      if (source.changes) {
        const read = await this.changesOf(bp, source, cols, view, at, QUERY_ROWS_MAX - rows.length)
        rows.push(...read.rows)
        counts[bp.id] = (counts[bp.id] ?? 0) + read.matched
        spans[bp.id] = read.span
        if (read.truncated) {
          truncated = true
          break
        }
        continue
      }
      let after = null
      let first = true
      for (;;) {
        const room = QUERY_ROWS_MAX - rows.length
        if (room <= 0) {
          truncated = true
          break
        }
        const page = await reader.list({ blueprint: bp.id, filter: source.filter, states: source.states, includeHidden: !!source.hidden, sort: 'title', limit: Math.min(READ_PAGE, room), after, view })
        if (first) counts[bp.id] = (counts[bp.id] ?? 0) + page.total
        first = false
        const far = await this.reached(reader, page.entities, cols.map((c) => c.from[bp.id]).filter((id): id is string => !!id && walked(id)), view)
        for (const e of page.entities) rows.push({ blueprint: e.blueprint, key: e.key, values: cols.map((c) => { const id = c.from[bp.id]; return id ? this.cell(e, id, bp, far, at) : null }) })
        if (!page.next || page.entities.length === 0) break
        after = page.next
      }
      if (truncated) break
    }
    const ms = Date.now() - started
    this.deps.log.info('query run', { sources: sources.map((s) => s.blueprint), columns: cols.length, rows: rows.length, truncated, ms })
    return { columns: cols, rows, counts, truncated, ms, ...(Object.keys(ranges).length ? { ranges } : {}), ...(Object.keys(spans).length ? { spans } : {}) }
  }

  /** What one entity fills a column with: read along a path, a report's period, or its own. */
  private cell(e: Entity, id: string, bp: Blueprint, far: Map<string, Map<string, Entity[]>>, at: QueryMoment): unknown {
    if (walked(id)) return this.farValue(far, e, id)
    const period = at.period ? periodColumnValue(id, at.period) : undefined
    return period !== undefined ? period : valueOf(e, id, bp)
  }

  /**
   * A source read as its changes (ORY-3013): one row for each change, inside
   * the span, of an entity the source's conditions pick as it stands now,
   * through the reader's view, deleted ones too unless the source names its
   * states. A change of a field shows where the reader may see that field on
   * that entity; a relation's, where they see some of what it points at, its
   * targets they may not see left out. The entity's columns read it as it
   * stands now; the change columns read the change.
   */
  private async changesOf(bp: Blueprint, source: ReadSource, cols: QueryColumn[], view: View, at: QueryMoment, room: number): Promise<{ rows: QueryRow[]; matched: number; truncated: boolean; span: ChangeSpan }> {
    const history = this.deps.history
    if (!history) throw new QueryError('This hub keeps no history to read changes from', 400)
    for (const name of source.changes?.fields ?? []) changeRefused(bp, name, view)
    let span: { from: Date; to: Date }
    try {
      span = changeSpan(source.range, at.period)
    } catch (error) {
      if (error instanceof BadRange) throw new QueryError(error.message, 400)
      throw error
    }
    const named = source.changes?.fields
    const fields = (named ?? [TITLE_FIELD, ...Object.keys(bp.fields)]).filter((f) => f === TITLE_FIELD || (!!bp.fields[f] && !isDerived(bp.fields[f]!) && fieldReadable(bp, f, view)))
    const relations = (named ? named.filter((n) => n.startsWith('r:')).map((n) => n.slice(2)) : Object.keys(bp.relations)).filter((r) => !!bp.relations[r] && view.seesSome(bp.relations[r]!.target))
    const state = !named || named.includes(STATE_CHANGE)
    const keys = keysNamed(source.filter, bp)
    let points
    try {
      points = await history.changesIn(bp.id, span.from, span.to, { fields: [...fields, ...(state ? [''] : [])], relations, keys: keys ? [...keys] : null }, CHANGE_POINTS_MAX)
    } catch (error) {
      if (error instanceof SpanTooLarge) throw new QueryError(error.message, 400)
      throw error
    }
    const defOf = (f: string) => (f === TITLE_FIELD ? bp.fields[f] : bp.fields[f] && !isDerived(bp.fields[f]) ? bp.fields[f] : null)
    const changes = inOrder([...valueChanges(points.values, defOf), ...linkChanges(points.links, winningLayer)])
    const entities = await this.changedEntities(bp, source, changes, view)
    const titles = await this.targetTitles(changes, view)
    const walks = cols.map((c) => c.from[bp.id]).filter((id): id is string => !!id && walked(id))
    const far = await this.reached(this.deps.reader, [...entities.values()], walks, view)
    const rows: QueryRow[] = []
    let matched = 0
    let truncated = false
    for (const c of changes) {
      const e = entities.get(c.key)
      if (!e || (c.kind === 'value' && view.hiddenOn(e).has(c.field))) continue
      matched++
      if (rows.length >= room) {
        truncated = true
        continue
      }
      rows.push({ blueprint: bp.id, key: e.key, values: cols.map((col) => { const id = col.from[bp.id]; return id ? (isChangeColumn(id) ? changeValue(c, id, bp, titles) : this.cell(e, id, bp, far, at)) : null }) })
    }
    const since = await history.since()
    const span_ = { from: span.from.toISOString(), to: span.to.toISOString(), everyFrom: history.everyFrom().toISOString(), since: since.toISOString() }
    this.deps.log.debug('changes source read', { blueprint: bp.id, from: span_.from, to: span_.to, changes: changes.length, entities: entities.size, rows: rows.length, matched })
    return { rows, matched, truncated, span: span_ }
  }

  /** The entities changes are of, by key, as the source's conditions pick them now and the reader sees them. */
  private async changedEntities(bp: Blueprint, source: ReadSource, changes: readonly Change[], view: View): Promise<Map<string, Entity>> {
    const out = new Map<string, Entity>()
    const states = source.states ?? [...ENTITY_STATES]
    const live = states.filter((s) => s !== 'deleted')
    const gone = states.includes('deleted')
    const keys = [...new Set(changes.map((c) => c.key))]
    for (let i = 0; i < keys.length; i += READ_PAGE) {
      const chunk = keys.slice(i, i + READ_PAGE)
      const named: Filter = { field: '$key', op: 'in', value: chunk }
      const read = (filter: Filter, states: EntityState[]) => this.deps.reader.list({ blueprint: bp.id, filter, states, includeHidden: !!source.hidden, limit: chunk.length, view })
      if (live.length) for (const e of (await read(source.filter ? { and: [source.filter, named] } : named, live)).entities) out.set(e.key, e)
      if (!gone) continue
      const deleted = (await read(named, ['deleted'])).entities
      const kept = source.filter ? await this.judged(deleted, source.filter, view) : deleted
      this.deps.log.debug('changes source: deleted entities judged on their own values', { blueprint: bp.id, read: deleted.length, kept: kept.length })
      for (const e of kept) out.set(e.key, e)
    }
    return out
  }

  /**
   * The entities among `list` a filter holds of, judged in memory. A deleted
   * entity keeps no stored row of what the hub works out, which is what the
   * SQL of a list reads, so it is read whole and judged here, with the sets
   * `matches` needs: who each `relatedTo` names, and, for a relation leaf
   * with a `where`, the entities it reaches that meet it, as the reader sees
   * them, one hop at a time.
   */
  private async judged(list: Entity[], filter: Filter, view: View): Promise<Entity[]> {
    const reader = this.deps.reader
    const related = await reader.relatedSets(filter)
    const reached = new Map<string, Entity>()
    let from = list
    let wheres = neighbourWheres(filter)
    let leaves = relationLeaves(filter)
    while (leaves.length && from.length) {
      if (leaves.some((l) => l.startsWith('<-'))) await reader.attachIncoming(from)
      const refs = new Map<string, EntityRef>()
      for (const e of from) for (const l of leaves) for (const t of l.startsWith('<-') ? Object.values(e.incomingRefs ?? {}).flat() : (e.relations[l] ?? [])) if (!reached.has(entityId(t))) refs.set(entityId(t), t)
      from = view.entities(await reader.hydrated([...refs.values()]))
      for (const e of from) reached.set(e.id, e)
      leaves = wheres.flatMap(relationLeaves)
      wheres = wheres.flatMap(neighbourWheres)
    }
    if (relationLeaves(filter).some((l) => l.startsWith('<-'))) await reader.attachIncoming(list)
    const sets = whereSets(filter, [...reached.values()], related)
    return list.filter((e) => matches(e, filter, sets))
  }

  /** The titles of what changed links point at, by id, of those the reader sees. */
  private async targetTitles(changes: readonly Change[], view: View): Promise<Map<string, string>> {
    const refs = new Map<string, EntityRef>()
    for (const c of changes) for (const t of [...(c.targets?.from ?? []), ...(c.targets?.to ?? [])]) if (view.seesEntity(t)) refs.set(entityId(t), t)
    return refs.size ? this.deps.reader.titlesOf([...refs.values()]) : new Map()
  }

  /**
   * The ends of every path these entities' columns walk, as the reader sees
   * them: by path, then by the starting entity's id. The ids are walked
   * first, then every end is read once from its stored row, so an end shows
   * its worked-out values and status, and passes through the view: an end
   * the reader may not see is left out, and a field they may not see on it
   * is withheld.
   */
  private async reached(reader: Reader, entities: readonly Entity[], ids: readonly string[], view: View): Promise<Map<string, Map<string, Entity[]>>> {
    const paths = [...new Set(ids.map((id) => pathColumn(id)!.path))]
    const out = new Map<string, Map<string, Entity[]>>()
    if (!paths.length || !entities.length) return out
    const reach = await reader.reachAll(entities.map((e) => ({ blueprint: e.blueprint, key: e.key })), paths)
    const wanted = new Map<string, EntityRef>()
    for (const byStart of reach.values()) for (const ends of byStart.values()) for (const id of ends) wanted.set(id, refOf(id))
    const ends = new Map<string, Entity>()
    for (const e of await reader.hydrated([...wanted.values()])) {
      const seen = view.entity(e)
      if (seen) ends.set(seen.id, seen)
    }
    for (const [path, byStart] of reach) out.set(path, new Map([...byStart].map(([start, list]) => [start, list.map((id) => ends.get(id)).filter((e): e is Entity => !!e)])))
    return out
  }

  /** A path column's value for one entity: the titles at the end of its path, or a field of each end, as a list; null when it reaches nothing. */
  private farValue(far: Map<string, Map<string, Entity[]>>, e: Entity, id: string): unknown {
    const { path, field } = pathColumn(id)!
    const ends = far.get(path)?.get(entityId(e)) ?? []
    const values = ends.map((end) => {
      if (field === null) return end.title
      const bp = this.deps.blueprints.get(end.blueprint)
      return bp ? valueOf(end, field, bp) : null
    }).filter((v) => v !== null && v !== undefined)
    return values.length ? values : null
  }

  /**
   * An answer as its view shows it, for a caller that does not shape it itself: the rows the view keeps, the first
   * of them up to `limit`, the groups and the totals it asks for, and each column with how its numbers are shown.
   */
  shown(result: QueryResult, view: QueryView | undefined, limit: number): QueryAnswer {
    const bps = this.kinds()
    const kinds = result.columns.map((c) => columnKind(c, bps))
    const shaped = shape(result.rows, askedView(view, result.asked), result.columns, kinds)
    // A column shown as money says so, so its stored minor units are read as the amounts they are.
    // Each column says what its cells hold, so a caller shows a time as a time without reading the model.
    const columns = result.columns.map((c, i) => {
      const format = columnFormat(c, bps)
      const link = columnLink(c, bps)
      const light = columnLight(c, result.columns, bps)
      const budget = columnBudget(c, result.columns, bps)
      const kind = kinds[i]
      return { ...c, ...(kind ? { kind } : {}), ...(format ? { format } : {}), ...(link ? { link } : {}), ...(light ? { light } : {}), ...(budget ? { budget } : {}) }
    })
    const rows = shaped.rows.slice(0, limit)
    const at = new Map(rows.map((r, i) => [r, i]))
    return { counts: result.counts, columns, kept: shaped.rows.length, rows, shown: rows.length, truncated: result.truncated, ...(shaped.groups ? { groups: shaped.groups.map((g) => groupSummary(g, at)) } : {}), ...(Object.keys(shaped.totals).length ? { totals: shaped.totals } : {}), ...(result.asOf ? { asOf: result.asOf } : {}), ...(result.ranges ? { ranges: result.ranges } : {}), ...(result.spans ? { spans: result.spans } : {}) }
  }

  /** What in a view a caller just sent cannot be judged against the answer, said so they mend it, or null (`viewProblem`). */
  problem(result: QueryResult, view: QueryView | undefined): string | null {
    const bps = this.kinds()
    return viewProblem(askedView(view, result.asked), result.columns, result.columns.map((c) => columnKind(c, bps)))
  }

  /** The rows of an answer a query's view keeps, in its order: what an export, a batch, or a schedule takes. */
  kept(result: QueryResult, view: QueryView | undefined): QueryRow[] {
    if (!view?.where?.length && !view?.sort?.length) return result.rows
    const bps = this.kinds()
    return keptRows(result.rows, askedView(view, result.asked), result.columns, result.columns.map((c) => columnKind(c, bps)))
  }

  /** The entities a saved or sent query's answer keeps through its view, of the blueprints asked: what a schedule on it runs on. */
  async keptRefs(spec: QuerySpec, view: View, identity: Identity | undefined, blueprints: ReadonlySet<string>): Promise<EntityRef[]> {
    const sources = this.sources(spec, view).filter((s) => blueprints.has(s.blueprint))
    if (!sources.length) return []
    const result = await this.run(sources, spec.columns, view, identity)
    // A source read as its changes holds an entity once for each change: a schedule runs on it once.
    return [...new Map(this.kept(result, spec.view).map((r) => [`${r.blueprint}:${r.key}`, { blueprint: r.blueprint, key: r.key }])).values()]
  }

  /** The answer as a workbook: one sheet of every row, and a sheet for each blueprint when it reads more than one. */
  async export(sources: readonly ReadSource[], columns: QuerySpec['columns'], view: View, title: string, identity?: Identity, shown?: QueryView, at: QueryMoment = {}): Promise<Buffer> {
    const result = await this.run(sources, columns, view, identity, at)
    const rows = this.kept(result, shown)
    const header = result.columns.map((c) => c.title)
    // A column shown as money is written as amounts in the currency's major unit, with Excel's money format, so the sheet adds what a person reads.
    const money = result.columns.map((c) => {
      const format = columnFormat(c, this.kinds())
      return format?.kind === 'currency' ? sheetMoney(format) : undefined
    })
    const formats = money.map((m) => m?.code)
    const valueOf = (v: unknown, i: number) => {
      const m = money[i]
      return m && typeof v === 'number' ? m.amount(v) : cellValue(v)
    }
    const sheetOf = (name: string, list: QueryRow[]): Sheet => ({ name, columns: header, formats, rows: list.map((r) => r.values.map(valueOf)) })
    const sheets: Sheet[] = [sheetOf(title, rows)]
    if (sources.length > 1) for (const s of sources) sheets.push(sheetOf(s.blueprint === RUNS_SOURCE ? 'Action runs' : this.blueprint(s.blueprint).title, rows.filter((r) => r.blueprint === s.blueprint)))
    return workbook(sheets)
  }

  /**
   * The columns, in the order asked, each with what fills it in each
   * blueprint read, and in the runs when they are read (`RUNS_SOURCE`). An id
   * names the field of that id in every blueprint that has it, titled by the
   * first; one no blueprint has, or the reader may see in none, is left out.
   * A column that names its fields keeps its own title, and reads, in each
   * blueprint, only what the reader may see.
   */
  columns(asked: QuerySpec['columns'], bps: readonly Blueprint[], view: View, runs = false, period?: Period, changed: readonly string[] = []): QueryColumn[] {
    const out: QueryColumn[] = []
    const ids = new Set<string>()
    for (const c of asked) {
      const id = typeof c === 'string' ? c : c.id
      if (ids.has(id)) continue
      ids.add(id)
      if (typeof c !== 'string') {
        out.push(this.named(c, bps, view, runs, changed))
        continue
      }
      const run = runs ? RUN_COLUMNS.find((r) => r.id === c) : undefined
      if (run) {
        out.push({ ...run, from: { [RUNS_SOURCE]: c } })
        continue
      }
      // A change column is filled by the sources read as their changes alone.
      const change = CHANGE_COLUMNS.find((r) => r.id === c)
      if (change) {
        if (changed.length) out.push({ id: change.id, title: change.title, from: Object.fromEntries(changed.map((bp) => [bp, c])) })
        continue
      }
      const named = period ? PERIOD_COLUMNS.find((p) => p.id === c) : undefined
      if (named) {
        out.push({ id: named.id, title: named.title, from: everyOne(bps, c, runs) })
        continue
      }
      const meta = META_COLUMNS.find((m) => m.id === c)
      if (meta) {
        out.push({ id: meta.id, title: meta.title, from: everyOne(bps, c, runs) })
        continue
      }
      const all = this.deps.blueprints.list()
      const having = bps.filter((bp) => readable(bp, c, view, all))
      if (having.length) out.push({ id: c, title: titleOf(having[0]!, c, all), from: Object.fromEntries(having.map((bp) => [bp.id, c])) })
    }
    if (out.length) return out
    // A query of datasets alone that asks for no column shows every column they name: a table's row has no title or status of its own.
    if (bps.length && !runs && bps.every((bp) => datasetOf(bp.id) !== null)) {
      const seen = new Set<string>()
      for (const bp of bps) for (const [id, field] of Object.entries(bp.fields)) if (!seen.has(id)) {
        seen.add(id)
        out.push({ id, title: field.title ?? id, from: Object.fromEntries(bps.filter((b) => b.fields[id]).map((b) => [b.id, id])) })
      }
      return out
    }
    return [
      ...META_COLUMNS.slice(0, 4).map((m) => ({ id: m.id, title: m.title, from: everyOne(bps, m.id, runs) })),
      ...(changed.length ? CHANGE_COLUMNS.map((c) => ({ id: c.id, title: c.title, from: Object.fromEntries(changed.map((bp) => [bp, c.id])) })) : []),
    ]
  }

  /** A column that names its own field in each blueprint: the blueprints by their ids today, and each only where the reader may see it. The runs take one of their own columns, or one every row has. */
  private named(c: QueryColumnSpec, bps: readonly Blueprint[], view: View, runs: boolean, changed: readonly string[]): QueryColumn {
    const from: Record<string, string> = {}
    for (const [named, field] of Object.entries(c.from)) {
      if (named === RUNS_SOURCE) {
        if (runs && (RUN_COLUMNS.some((r) => r.id === field) || metaIn({ fields: {} }, field))) from[RUNS_SOURCE] = field
        continue
      }
      const bp = bps.find((b) => b.id === (datasetOf(named) === null ? this.deps.blueprints.resolve(named) : named))
      if (bp && isChangeColumn(field)) {
        if (changed.includes(bp.id)) from[bp.id] = field
        continue
      }
      if (bp && readable(bp, field, view, this.deps.blueprints.list())) from[bp.id] = field
    }
    return { id: c.id, title: c.title, from }
  }

  /** The runs the reader may see that the conditions match, newest first, as rows. */
  private async runRows(clauses: readonly GridClause[], cols: QueryColumn[], view: View, identity: Identity, room: number): Promise<{ rows: QueryRow[]; truncated: boolean }> {
    const rows: QueryRow[] = []
    let before: string | null = null
    for (;;) {
      const page: ActionRun[] = await this.deps.actions.runsMatching(view, clauses, RUN_PAGE, before)
      const seen = await this.deps.actions.runsFor(identity, view, page)
      for (const r of seen) {
        if (rows.length >= room) return { rows, truncated: true }
        rows.push({ blueprint: RUNS_SOURCE, key: r.id, values: cols.map((c) => (c.from[RUNS_SOURCE] ? runValue(r, c.from[RUNS_SOURCE]!, this.deps.actions) : null)) })
      }
      if (page.length < RUN_PAGE) return { rows, truncated: false }
      before = page.at(-1)!.createdAt
    }
  }

  private blueprint(id: string): Blueprint {
    const bp = datasetOf(id) === null ? this.deps.blueprints.get(this.deps.blueprints.resolve(id)) : this.kind(id)
    if (!bp) throw new QueryError(`Unknown blueprint "${id}"`, 404)
    return bp
  }

  // Saved queries ------------------------------------------------------------

  /** The audiences of the access policy this person or token is in: the ones they may share with, and see what is shared with. */
  async audiences(identity: Identity): Promise<QueryAudiencesResponse['audiences']> {
    const policy = this.deps.visibility.accessPolicy()
    const out: QueryAudiencesResponse['audiences'] = []
    for (const a of policy.audiences) if (await this.inAudience(identity, a.id)) out.push({ id: a.id, title: a.title, description: a.description ?? null })
    return out
  }

  /** Whether the identity is in an audience, judged as every rule naming it is; an audience the policy no longer holds lets nobody in. */
  private async inAudience(identity: Identity, audience: string): Promise<boolean> {
    return this.deps.visibility.grantsLetIn(identity.name, audienceGrants(this.deps.visibility.accessPolicy(), [audience]))
  }

  /** Whether the identity may open a saved query: theirs, shared with everyone, with an audience they are in, or with the people of a home they own, or any to an admin when asked by id. */
  private async opens(row: SavedRow, identity: Identity, byId: boolean): Promise<boolean> {
    if (row.owner === identity.name || row.shared || (byId && identity.admin)) return true
    if (row.audience !== null && (await this.inAudience(identity, row.audience))) return true
    return row.home_shared && row.home !== null && this.deps.visibility.homeLetsIn(identity, row.home, true)
  }

  /**
   * The reader's own queries, and every one shared with them: with everyone,
   * with an audience they are in, or with the people of a home they own,
   * newest change first. Given a home, only the queries that belong to it.
   */
  async list(identity: Identity, home?: string): Promise<SavedQuery[]> {
    const rows = await this.deps.db.query<SavedRow>('SELECT * FROM saved_queries WHERE (owner = $1 OR shared OR audience IS NOT NULL OR home_shared) AND ($2::text IS NULL OR home = $2) ORDER BY updated_at DESC', [identity.name, home ?? null])
    const opened = new Map<string, boolean>()
    const kept: SavedRow[] = []
    for (const r of rows.rows) {
      const why = r.owner === identity.name || r.shared ? null : `${r.audience ?? ''}\u0000${r.home_shared ? (r.home ?? '') : ''}`
      if (why !== null && !opened.has(why)) opened.set(why, await this.opens(r, identity, false))
      if (why === null || opened.get(why)) kept.push(r)
    }
    return this.toSaved(kept, identity)
  }

  async get(id: string, identity: Identity): Promise<SavedQuery> {
    const row = (await this.deps.db.query<SavedRow>('SELECT * FROM saved_queries WHERE id = $1', [id])).rows[0]
    if (!row || !(await this.opens(row, identity, true))) throw new QueryError(`Unknown query "${id}"`, 404)
    return (await this.toSaved([row], identity))[0]!
  }

  /**
   * Saves a new query as the reader's, or changes one: only whoever saved it,
   * or an admin, changes it. Shared with everyone, it names no audience and
   * opens to nobody by its home. An audience it newly names must be one the
   * person saving is in. A home must be an entity they see, and it opens to
   * the people who own it only as someone who owns it, or an admin, says so.
   */
  async save(id: string | null, input: SaveQueryRequest, identity: Identity): Promise<SavedQuery> {
    const shared = !!input.shared
    const audience = shared ? null : (input.audience ?? null)
    const row = id ? (await this.deps.db.query<SavedRow>('SELECT * FROM saved_queries WHERE id = $1', [id])).rows[0] : undefined
    if (id && (!row || !(await this.opens(row, identity, true)))) throw new QueryError(`Unknown query "${id}"`, 404)
    if (row && row.owner !== identity.name && !identity.admin) throw new QueryError('Only whoever saved a query, or an admin, changes it', 403)
    if (audience !== null && audience !== row?.audience) {
      if (!this.deps.visibility.accessPolicy().audiences.some((a) => a.id === audience)) throw new QueryError(`Unknown audience "${audience}"`, 400)
      if (!(await this.inAudience(identity, audience))) {
        this.deps.log.info('query not shared: not in the audience', { id, by: identity.name, audience })
        throw new QueryError('You can share a query only with an audience you are in', 403)
      }
    }
    // A home left out is kept as it is, so a reader who was not shown it never takes it off.
    const home = input.home === undefined ? (row?.home ?? null) : input.home
    if (home !== null && home !== row?.home) {
      const ref = parseEntityId(home)
      const view = await this.deps.visibility.view(identity)
      const seen = ref && view.seesBlueprint(ref.blueprint) ? view.entities(await this.deps.reader.hydrated([ref])) : []
      if (!seen.length) {
        this.deps.log.info('query not homed: no such entity in sight', { id, by: identity.name, home })
        throw new QueryError(`Unknown home "${home}"`, 400)
      }
    }
    const homeShared = !shared && audience === null && home !== null && !!input.homeShared
    if (homeShared && !(row?.home_shared && row.home === home) && !identity.admin && !(await this.deps.visibility.homeLetsIn(identity, home!, true))) {
      this.deps.log.info('query not shared: does not own the home', { id, by: identity.name, home })
      throw new QueryError('You can share a query with the people of its home only when you are one of them', 403)
    }
    const values = [input.title, input.description ?? null, shared, audience, home, homeShared, JSON.stringify(input.spec)]
    const told = { by: identity.name, shared, audience, home, homeShared, sources: input.spec.sources.length }
    if (id) {
      await this.deps.db.query('UPDATE saved_queries SET title = $2, description = $3, shared = $4, audience = $5, home = $6, home_shared = $7, spec = $8, updated_at = now() WHERE id = $1', [id, ...values])
      this.deps.log.info('query saved', { id, ...told })
      return this.get(id, identity)
    }
    const fresh = randomBytes(6).toString('hex')
    await this.deps.db.query('INSERT INTO saved_queries (id, title, description, shared, audience, home, home_shared, spec, owner) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [fresh, ...values, identity.name])
    this.deps.log.info('query saved', { id: fresh, ...told, created: true })
    return this.get(fresh, identity)
  }

  async remove(id: string, identity: Identity): Promise<void> {
    const held = await this.get(id, identity)
    if (!held.mine) throw new QueryError('Only whoever saved a query, or an admin, removes it', 403)
    await this.deps.db.query('DELETE FROM saved_queries WHERE id = $1', [id])
    this.deps.log.info('query removed', { id, by: identity.name })
  }

  /** Saved queries as one reader gets them, their homes read in one batch through the reader's view. */
  private async toSaved(rows: readonly SavedRow[], identity: Identity): Promise<SavedQuery[]> {
    const homed = rows.some((r) => r.home !== null)
    const homes = homed ? await this.deps.actions.homes(identity, await this.deps.visibility.view(identity), rows.map((r) => r.home)) : new Map()
    const audiences = this.deps.visibility.accessPolicy().audiences
    return rows.map((r) => {
      const audience = r.audience === null ? null : { id: r.audience, title: audiences.find((a) => a.id === r.audience)?.title ?? r.audience }
      const home = (r.home !== null && homes.get(r.home)) || null
      return { id: r.id, title: r.title, description: r.description, owner: r.owner, shared: r.shared, audience, home, homeShared: r.home_shared, spec: r.spec, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), mine: r.owner === identity.name || !!identity.admin }
    })
  }
}

/** One row of a dataset as the entity the column and filter code reads: its columns as fields, its first column as its title, its place as its key. */
function rowEntity(bp: Blueprint, read: DatasetRead, values: readonly unknown[], i: number): Entity {
  const fields = Object.fromEntries(read.columns.map((c, k) => [c.id, values[k] ?? null]))
  const first = values[0]
  const key = String(i + 1)
  return { id: `${bp.id}:${key}`, blueprint: bp.id, key, title: first === null || first === undefined ? key : String(first), fields, relations: {}, state: 'active', status: { level: 'grey', reasons: [] }, owner: null, lastSeenAt: null, updatedAt: read.fetchedAt } as unknown as Entity
}

/** A column every row has, filled from each blueprint read, and from the runs when they are read. */
function everyOne(bps: readonly Blueprint[], id: string, runs: boolean): Record<string, string> {
  return Object.fromEntries([...bps.map((bp) => [bp.id, id]), ...(runs ? [[RUNS_SOURCE, id]] : [])])
}

/** Whether a column id is read through relations rather than from the row's own entity: a path of more than one hop, a hop in, or a field at the end. A relation of the row's own is read off the row. */
function walked(id: string): boolean {
  const path = pathColumn(id)
  return !!path && (path.field !== null || path.path.includes('.') || path.path.startsWith('<-'))
}

/** An entity id as a reference. */
function refOf(id: string): EntityRef {
  const at = id.indexOf(':')
  return { blueprint: id.slice(0, at), key: id.slice(at + 1) }
}

/** The blueprints a path steps through, each with the title of the hop into it; null where a hop names no relation, or a path that does not parse. */
function hopsOf(bp: Blueprint, path: string, blueprints: readonly Blueprint[]): { bp: Blueprint; title: string }[] | null {
  let hops
  try {
    hops = parsePath(path)
  } catch {
    return null
  }
  const out: { bp: Blueprint; title: string }[] = []
  let at = bp
  for (const hop of hops) {
    if (hop.incoming) {
      const source = hop.from ? blueprints.find((b) => b.id === hop.from) : blueprints.find((b) => b.relations[hop.relation]?.target === at.id)
      if (!source || source.relations[hop.relation]?.target !== at.id) return null
      out.push({ bp: source, title: source.title })
      at = source
    } else {
      const rel = at.relations[hop.relation]
      const target = rel && blueprints.find((b) => b.id === rel.target)
      if (!rel || !target) return null
      out.push({ bp: target, title: rel.title ?? hop.relation })
      at = target
    }
  }
  return out
}

/**
 * Refuses a name a source read as its changes may not read: one that is no
 * field or relation of its blueprint (nor its title or `$state`), a field the
 * hub works out, which keeps no history, or one the reader may not see.
 */
function changeRefused(bp: Blueprint, name: string, view: View): void {
  if (name === STATE_CHANGE || name === TITLE_FIELD) return
  const unknown = () => new QueryError(`The changes read "${name}", which is no field or relation of ${bp.title}: name a field, a relation as r:<relation>, or ${STATE_CHANGE}`, 400)
  if (name.startsWith('r:')) {
    const rel = bp.relations[name.slice(2)]
    if (!rel) throw unknown()
    if (!view.seesSome(rel.target)) throw new QueryError(`The changes read "${name}", which you cannot see`, 403)
    return
  }
  const def = bp.fields[name]
  if (!def) throw unknown()
  if (isDerived(def)) throw new QueryError(`"${name}" is worked out by the hub, so no history of its changes is kept: name a field a source or a person sets`, 400)
  if (!fieldReadable(bp, name, view)) throw new QueryError(`The changes read "${name}", which you cannot see`, 403)
}

/** What one change fills a change column with: a field's or relation's title for what changed, a link's targets by the titles the reader sees. */
function changeValue(c: Change, id: string, bp: Blueprint, titles: ReadonlyMap<string, string>): unknown {
  const shown = (v: unknown): unknown => (c.kind === 'link' && Array.isArray(v) ? v.flatMap((t) => titles.get(String(t)) ?? []) : v)
  switch (id) {
    case 'change:at':
      return c.at.toISOString()
    case 'change:field':
      return c.field === STATE_CHANGE ? 'State' : c.field === TITLE_FIELD ? 'Title' : (bp.fields[c.field]?.title ?? bp.relations[c.field]?.title ?? c.field)
    case 'change:kind':
      return c.kind
    case 'change:from':
      return shown(c.from)
    case 'change:to':
      return shown(c.to)
    case 'change:by':
      return c.by
  }
  return null
}

/** Whether the reader may read a field, or a column every entity has, on a blueprint: on some of its entities, as theirs where a class opens it so. */
function fieldReadable(bp: Blueprint, id: string, view: View): boolean {
  if (metaIn(bp, id)) return true
  return !!bp.fields[id] && (!view.hiddenFields(bp.id).has(id) || view.ownerOpened(bp.id).has(id))
}

/**
 * Whether the reader may read a column id on a blueprint: a column every
 * entity has, a field they may see on some of it, or a path of relations
 * whose every hop reaches a blueprint they see some of, and whose field at
 * the end they may see there.
 */
function readable(bp: Blueprint, id: string, view: View, blueprints: readonly Blueprint[]): boolean {
  const path = pathColumn(id)
  if (!path) return fieldReadable(bp, id, view)
  const hops = hopsOf(bp, path.path, blueprints)
  if (!hops?.length || !hops.every((h) => view.seesSome(h.bp.id))) return false
  return path.field === null || fieldReadable(hops.at(-1)!.bp, path.field, view)
}

/** What a blueprint calls a column id: its field's title, or for a path the title of each hop and of the field at its end, joined by ›; else the id. */
function titleOf(bp: Blueprint, id: string, blueprints: readonly Blueprint[]): string {
  const meta = metaIn(bp, id)
  if (meta) return meta.title
  const path = pathColumn(id)
  if (!path) return bp.fields[id]?.title ?? id
  const hops = hopsOf(bp, path.path, blueprints)
  if (!hops) return id.slice(2)
  const parts = hops.map((h) => h.title)
  if (path.field !== null) {
    const end = hops.at(-1)!.bp
    parts.push(metaIn(end, path.field)?.title ?? end.fields[path.field]?.title ?? path.field)
  }
  return parts.join(' › ')
}

/** One column's value for one entity: a column every entity has, a field, or the titles a relation points at. */
function valueOf(e: Entity, id: string, bp: Blueprint): unknown {
  switch (metaIn(bp, id)?.id) {
    case '$type':
      return bp.title
    case 'title':
      return e.title
    case '$key':
      return e.key
    case '$status':
      return e.status.level
    case '$state':
      return e.state
    case '$owner':
      return e.owner
    case '$lastSeenAt':
      return e.lastSeenAt
    case '$updatedAt':
      return e.updatedAt
  }
  if (id.startsWith('r:')) {
    const refs = e.relations[id.slice(2)]
    return refs?.length ? refs.map((r) => r.title ?? r.key) : null
  }
  return e.fields[id] ?? null
}

/** One column's value for one run: the columns every row has, read as a run's, and the run's own. */
/** A condition on runs with the report's period and the asker filled in, as a condition on the catalog has them. */
function runClause(c: GridClause, at: QueryMoment, who: Asker | null): GridClause {
  const dated = at.period ? withPeriod(c, at.period) : c
  return who ? { ...dated, value: String(askerValue(dated.value, who)) } : dated
}

/** What a run changes in one sentence, from its action's plan input, or null for an action that takes none. A list of runs already holds the plan as its sentence. */
function planOf(r: ActionRun, actions: Actions): string | null {
  const name = plannedInput(actions.get(r.action)?.inputs)
  const value = name ? r.inputs[name] : undefined
  if (typeof value === 'string') return value
  const read = readPlanned(value)
  return read.ok ? plannedText(read.planned) : null
}

function runValue(r: ActionRun, id: string, actions: Actions): unknown {
  const seconds = r.startedAt && r.finishedAt ? Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000) : null
  const action = actions.get(r.action)?.title ?? r.action
  switch (metaIn({ fields: {} }, id)?.id ?? id) {
    case '$type':
      return 'Action run'
    case 'title':
      return `${action}${r.entityTitle ? ` on ${r.entityTitle}` : r.entity ? ` on ${r.entity.key}` : ''}`
    case '$key':
      return r.id
    case '$status':
    case '$state':
    case 'run:state':
      return r.state
    case '$owner':
    case 'run:by':
      return r.by
    case '$updatedAt':
    case 'run:finishedAt':
      return r.finishedAt
    case 'run:action':
      return action
    case 'run:entity':
      return r.entityTitle ?? r.entity?.key ?? null
    case 'run:createdAt':
      return r.createdAt
    case 'run:startedAt':
      return r.startedAt
    case 'run:seconds':
      return seconds
    case 'run:attempt':
      return r.attempt
    case 'run:batch':
      return r.batch ?? null
    case 'run:schedule':
      return r.schedule ?? null
    case 'run:decidedBy':
      return r.decidedBy
    case 'run:summary':
      return r.summary
    case 'run:plan':
      return planOf(r, actions)
    case 'run:route':
      return r.routed?.route ? (ROUTE_WORDS[r.routed.route.to] ?? r.routed.route.to) : null
    case 'run:why':
      return r.routed?.reasons?.length ? r.routed.reasons.map((x) => x.says ?? x.rule).filter(Boolean).join('; ') : null
    case 'run:waited':
      return r.startedAt ? Math.round((Date.parse(r.startedAt) - Date.parse(r.createdAt)) / 1000) : null
    case 'run:decidedAt':
      return r.decidedAt
    case 'run:approvedBy':
      return r.approvedBy?.length ? [...new Set(r.approvedBy.map((a) => a.by))].join(', ') : null
  }
  return null
}

/** The relation of every relation leaf of a filter that reads what it reaches through a `where`, outermost only. */
function relationLeaves(f: Filter): string[] {
  if ('and' in f) return f.and.flatMap(relationLeaves)
  if ('or' in f) return f.or.flatMap(relationLeaves)
  if ('not' in f) return relationLeaves(f.not)
  return 'relation' in f && f.where ? [f.relation] : []
}
