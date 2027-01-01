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
import { askedView, cellMeets, cellOrder, cells, columnBudget, columnColors, columnFormat, columnKind, columnLight, columnLink, gather, groupId, groupsOf, hopsOf, keptRows, keyOf, labelOf, META_COLUMNS, metaIn, pathColumn, shape, sortRows, tallyOf, textOf, titleOf, viewProblem, type AnswerGroup, type ColumnKind, type Part, type Tally } from '../shared/answer.ts'
import { sheetMoney } from '../shared/currency.ts'
import { askerValue, FilterError, forAsker, matches, namesAsker, neighbourWheres, parsePath, stable, whereSets, type Asker } from '../shared/filter.ts'
import { datasetOf, SOURCE_STANDING, ENTITY_STATES, entityId, isDerived, parseEntityId, TITLE_FIELD, type ActionRun, type Blueprint, type Entity, type EntityRef, type EntityState, type Filter, type Identity, type RelatedRef } from '../shared/model.ts'
import { audienceGrants } from '../shared/policy.ts'
import { namesPeriod, PERIOD_COLUMNS, PERIOD_EXAMPLES, periodColumnValue, withPeriod, type Period } from '../shared/period.ts'
import type { Actions } from './actions.ts'
import type { Askers } from './askers.ts'
import type { Blueprints } from './blueprints.ts'
import { DatasetError, type DatasetRead, type Datasets } from './datasets.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { keysNamed, PastTooLarge, type Carried, type Past, type PastBuilt, type PastMoment } from './past.ts'
import { ALL, leafOf, type AnswerCell, type AnswerPart, type CellTally, type CellTest, type ListParams, type PartsAsk } from './query.ts'
import { winningLayer, type Reader } from './read.ts'
import { inOrder, linkChanges, valueChanges, type Change } from './changes.ts'
import { BadRange, changeSpan, periodRange } from '../shared/range.ts'
import { SpanTooLarge, type ValueHistory } from './value-history.ts'
import type { View, Visibility } from './visibility.ts'
import { cellValue, workbook, type Sheet } from './xlsx.ts'
import { clauseValue, conditionsFilter, typesIn } from '../shared/clauses.ts'

/** The most blueprints one query reads. */
export const QUERY_SOURCES_MAX = 20
/** The most rows one answer holds, over every source. */
export const QUERY_ROWS_MAX = 50_000
/** The most different sets of cells the database adds an answer's rows up into: past it the rows themselves are read, up to `QUERY_ROWS_MAX`. */
export const QUERY_PARTS_MAX = 100_000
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

/** A query to answer as a view shows it: `check` refuses a view the answer's columns cannot be judged by (`viewProblem`). */
export interface AnswerAsk {
  sources: readonly ReadSource[]
  columns: QuerySpec['columns']
  view: View
  identity?: Identity
  at?: QueryMoment
  shown: QueryView | undefined
  /** The most rows the answer carries. */
  limit: number
  check?: boolean
}

/** What fills one column of an answer on the rows of one source: the same value on every row; a cell the database reads; or what its links reach, which the hub reads once for each different list of links. */
type Fill = { always: unknown } | { cell: AnswerCell } | { links: string; read: { far: { rest: string | null; field: string | null } } | 'titles' }

/** One source of an answer the database adds up. */
interface AddedSource {
  bp: Blueprint
  params: ListParams
  /** What fills each column, by its place. */
  fills: Fill[]
  ask: PartsAsk
  /** Where each column's cell is among those asked, by the column's place; none for one that is the same on every row. */
  cellOf: Map<number, number>
  /** Where each column's cell is among the key cells, for a column every row of a part holds the same cell in. */
  keyOf: Map<number, number>
  /** Where each column's tally is among those asked, by the column's place. */
  tallyAt: Map<number, number>
  /** Whether a condition on a column that reads the same on every row leaves the source out. */
  out: boolean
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
    const { who, asked } = await this.readFor(view, identity, at)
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

  /** Who a query is read for, now: what `@me` and the day names in its conditions stand for, and in its view's, which the answer carries. */
  private async readFor(view: View, identity: Identity | undefined, at: QueryMoment): Promise<{ who: Asker | null; asked: Pick<QueryResult, 'asked'> }> {
    const who = identity ? await this.deps.askers.of(identity, { ...(at.zone ? { zone: at.zone } : {}), sees: (r) => view.seesEntity(r) }) : null
    return { who, asked: who ? { asked: { address: who.address, times: who.times } } : {} }
  }

  /**
   * A query answered as its view shows it. Where the view groups or adds up,
   * the database adds every matching row up and the hub reads only the rows
   * the answer carries (`added`), so the groups and the totals are whole
   * however many rows match. Any other answer, and one the database cannot
   * add up, is shaped from the rows read, up to `QUERY_ROWS_MAX`, and says
   * so when more matched.
   */
  async answer(ask: AnswerAsk): Promise<QueryAnswer> {
    const added = await this.added(ask)
    if (added) return added
    const result = await this.run(ask.sources, ask.columns, ask.view, ask.identity, ask.at)
    const problem = ask.check ? this.problem(result, ask.shown) : null
    if (problem) throw new QueryError(problem, 400)
    return this.shown(result, ask.shown, ask.limit)
  }

  /**
   * An answer whose groups and totals the database adds up, or null where it
   * cannot: a view that neither groups nor adds up, a moment of the past, a
   * source that is not the catalog as it stands, a column the view reads
   * that is worked out only as an entity is shown, or rows that fall into
   * more than `QUERY_PARTS_MAX` parts. The database groups rows by the cells
   * as they are stored; what a cell stands for (what its links reach, as the
   * reader sees it), which cells are one group, and how groups are ordered
   * are worked out here, once for each part, by the code that shapes rows.
   */
  private async added(ask: AnswerAsk): Promise<QueryAnswer | null> {
    const { view, at = {} } = ask
    const started = Date.now()
    if (at.asOf || (!ask.shown?.group?.length && !Object.keys(ask.shown?.totals ?? {}).length)) return null
    if (!at.period && (namesPeriod(ask.sources) || namesPeriod(ask.columns))) return null
    if (!ask.sources.length || this.catalogOf(ask.sources).length < ask.sources.length) return null
    if (ask.sources.some((s) => s.states?.includes('deleted') || SOURCE_STANDING.includes(this.deps.blueprints.resolve(s.blueprint)))) return null
    const { who, asked } = await this.readFor(view, ask.identity, at)
    const sources = this.filled(ask.sources, at, who)
    const cols = this.columns(ask.columns, sources.map((s) => this.blueprint(s.blueprint)), view, false, at.period)
    const all = this.kinds()
    const kinds = cols.map((c) => columnKind(c, all))
    const shown = askedView(ask.shown, asked.asked)
    const problem = ask.check ? viewProblem(shown, cols, kinds) : null
    if (problem) throw new QueryError(problem, 400)

    const reads: AddedSource[] = []
    for (const s of sources) {
      const read = this.addedSource(s, cols, kinds, shown, view, at)
      if (!read) return null
      reads.push(read)
    }
    const { reader } = this.deps
    const sight = view.all ? ALL : view
    let current = true
    for (const id of new Set(reads.map((r) => r.bp.id))) if (!(await reader.ensureDerived(id, reader.staleBefore(id)))) current = false
    // The database adds up what is stored. While more waits to be derived than a request derives, rows few enough to read whole are read, each derived as it is read.
    if (!current && (await Promise.all(reads.map((r) => reader.sql.count(r.params, sight)))).reduce((s, n) => s + n, 0) <= QUERY_ROWS_MAX) {
      this.deps.log.info('query not added up by the database: its rows wait to be derived', { sources: reads.map((r) => r.bp.id) })
      return null
    }

    // The rows the answer carries do not wait for the parts, unless what links reach orders or keeps them.
    const place = (id: string) => cols.findIndex((c) => c.id === id)
    const linked = [...(shown?.where ?? []).map((c) => c.field), ...(shown?.sort ?? []).map((c) => c.column)].some((id) => reads.some((r) => { const f = r.fills[place(id)]; return !!f && 'links' in f }))
    const early = linked ? null : this.leadingRows(reads, null, cols, kinds, shown, view, at, ask.limit)
    // Awaited below; a failure before then must not go unhandled.
    early?.catch(() => undefined)
    const [found, counted] = await Promise.all([
      Promise.all(reads.map((r) => (r.out ? [] : reader.sql.parts(r.params, sight, r.ask, QUERY_PARTS_MAX)))),
      // The parts hold only the rows the view's own conditions keep; what a source matched is counted before them.
      Promise.all(reads.map((r) => (r.out || r.ask.where.length ? reader.sql.count(r.params, sight) : null))),
    ])
    if (found.some((f) => f === null)) {
      this.deps.log.info('query not added up by the database: too many different cells', { sources: reads.map((r) => r.bp.id), most: QUERY_PARTS_MAX })
      await early?.catch(() => undefined)
      return null
    }
    const counts: Record<string, number> = {}
    const parts: { source: number; part: AnswerPart; read: Part }[] = []
    const reached: Map<string, unknown>[][] = []
    for (const [i, r] of reads.entries()) {
      const mine = found[i]!
      counts[r.bp.id] = (counts[r.bp.id] ?? 0) + (counted[i] ?? mine.reduce((n, p) => n + p.rows, 0))
      const cellsOf = await this.keyCells(r, mine, view)
      reached.push(cellsOf)
      parts.push(...this.readParts(r, mine, cellsOf, cols, kinds, shown).map((p) => ({ source: i, ...p })))
    }
    const gathered = gather(parts.map((p) => p.read), shown, cols)
    const distinct = await this.distinctIn(reads, reached, parts, gathered, cols, shown, view)
    const { groups, totals } = groupsOf(gathered, shown, cols, distinct)

    const rows = await (early ?? this.leadingRows(reads, reached, cols, kinds, shown, view, at, ask.limit))
    if (groups) {
      const by = shown!.group!.map(place).filter((i) => i >= 0)
      const leaves = new Map<string, AnswerGroup>()
      const walk = (list: AnswerGroup[]) => { for (const g of list) if (g.groups) walk(g.groups); else leaves.set(groupId(g.path), g) }
      walk(groups)
      for (const row of rows) leaves.get(groupId(by.map((i) => keyOf(row.values[i]))))?.rows.push(row)
    }
    const at_ = new Map(rows.map((r, i) => [r, i]))
    this.deps.log.info('query added up', { sources: reads.map((r) => r.bp.id), columns: cols.length, matched: gathered.root.rows, parts: parts.length, rows: rows.length, ms: Date.now() - started })
    return { counts, columns: this.shownColumns(cols, kinds), kept: gathered.root.rows, rows, shown: rows.length, truncated: false, ...(groups ? { groups: groups.map((g) => groupSummary(g, at_)) } : {}), ...(Object.keys(totals).length ? { totals } : {}) }
  }

  /** What one source of an answer asks the database to add up, or null where a column the view reads is one it cannot. */
  private addedSource(source: ReadSource, cols: readonly QueryColumn[], kinds: readonly ColumnKind[], shown: QueryView | undefined, view: View, at: QueryMoment): AddedSource | null {
    const bp = this.blueprint(source.blueprint)
    const place = (id: string) => cols.findIndex((c) => c.id === id)
    const grouped = new Set((shown?.group ?? []).map(place))
    const totals = Object.entries(shown?.totals ?? {}).map(([id, total]) => ({ at: place(id), total })).filter((t) => t.at >= 0)
    const sorts = (shown?.sort ?? []).map((s) => ({ at: place(s.column), desc: !!s.desc })).filter((s) => s.at >= 0)
    const where = (shown?.where ?? []).map((c) => ({ at: place(c.field), clause: c })).filter((c) => c.at >= 0)
    const used = [...new Set([...grouped, ...totals.map((t) => t.at), ...sorts.map((s) => s.at), ...where.map((w) => w.at)])].filter((i) => i >= 0)
    const fills: Fill[] = []
    for (const i of used) {
      const fill = this.fillOf(cols[i]!.from[bp.id], bp, view, at)
      if (!fill) return null
      fills[i] = fill
    }
    const ask: PartsAsk = { cells: [], keys: [], tallies: [], where: [] }
    const cellOf = new Map<number, number>()
    const keys = new Map<number, number>()
    const tallyAt = new Map<number, number>()
    const places = new Map<string, number>()
    for (const i of used) {
      const fill = fills[i]!
      if ('always' in fill) continue
      const cell: AnswerCell = 'links' in fill ? { links: fill.links } : fill.cell
      const name = JSON.stringify(cell)
      let c = places.get(name)
      if (c === undefined) {
        places.set(name, (c = ask.cells.length))
        ask.cells.push(cell)
      }
      cellOf.set(i, c)
      if (!grouped.has(i) && !('links' in fill)) continue
      if (!ask.keys.includes(c)) ask.keys.push(c)
      keys.set(i, ask.keys.indexOf(c))
    }
    for (const i of used) {
      const cell = cellOf.get(i)
      if (cell === undefined || keys.has(i)) continue
      const mine = totals.filter((t) => t.at === i).map((t) => t.total)
      const lead = sorts.find((s) => s.at === i)
      const tally: CellTally = { cell, filled: mine.includes('filled'), sum: mine.includes('sum') || mine.includes('avg'), low: mine.includes('min'), high: mine.includes('max'), ...(lead ? { lead: lead.desc ? 'max' : 'min' } : {}) }
      if (tally.filled || tally.sum || tally.low || tally.high || tally.lead) tallyAt.set(i, ask.tallies.push(tally) - 1)
    }
    let out = false
    for (const { at: i, clause } of where) {
      const fill = fills[i]!
      if ('always' in fill) out ||= !cellMeets(fill.always, clause, kinds[i])
      else if ('cell' in fill) ask.where.push({ cell: cellOf.get(i)!, op: clause.op, value: clauseValue(clause, () => (kinds[i] === 'relation' ? 'string' : kinds[i])), ...(clause.not ? { not: true } : {}) } satisfies CellTest)
    }
    const params: ListParams = { blueprint: bp.id, states: source.states ?? ['active', 'missing'], includeHidden: !!source.hidden, ...(source.filter ? { filter: source.filter } : {}) }
    return { bp, params, fills, ask, cellOf, keyOf: keys, tallyAt, out }
  }

  /** What fills a column on every row of a blueprint, by the id it reads there, or null for one worked out only as an entity is shown: a summary, whose links are left out, and a path that starts at what points here. */
  private fillOf(id: string | undefined, bp: Blueprint, view: View, at: QueryMoment): Fill | null {
    if (!id) return { always: null }
    const path = pathColumn(id)
    if (path) {
      const [first, ...rest] = parsePath(path.path)
      if (!first || first.incoming || !bp.relations[first.relation]) return null
      if (!walked(id)) return { links: first.relation, read: 'titles' }
      return { links: first.relation, read: { far: { rest: rest.length ? path.path.slice(path.path.indexOf('.') + 1) : null, field: path.field } } }
    }
    const period = at.period ? periodColumnValue(id, at.period) : undefined
    if (period !== undefined) return { always: period }
    const meta = metaIn(bp, id)?.id
    if (meta === '$type') return { always: bp.title }
    if (meta) return { cell: { own: meta.replace('$', '') } }
    if (!bp.fields[id]) return { always: null }
    return view.summaries(bp.id).has(id) ? null : { cell: { field: id } }
  }

  /** What each part's key cells stand for in each column that reads one, by the column's place and then by the cell as stored: what links reach is read once for each different target, as the reader sees it. */
  private async keyCells(read: AddedSource, parts: readonly AnswerPart[], view: View): Promise<Map<string, unknown>[]> {
    const { reader } = this.deps
    const out: Map<string, unknown>[] = []
    const linked = [...read.keyOf].filter(([i]) => 'links' in read.fills[i]!)
    for (const [i, key] of read.keyOf) {
      const cellsOf = new Map<string, unknown>()
      for (const p of parts) cellsOf.set(p.keys[key] ?? '', p.keys[key] === null ? null : (JSON.parse(p.keys[key]!) as unknown))
      out[i] = cellsOf
    }
    if (!linked.length) return out
    const targets = new Map<string, EntityRef>()
    for (const [i] of linked) for (const list of out[i]!.values()) for (const t of (list as RelatedRef[] | null) ?? []) targets.set(entityId(t), { blueprint: t.blueprint, key: t.key })
    const refs = [...targets.values()]
    // Each path past the first hop is walked from what the first hop reaches; a path of one hop ends there.
    const rests = new Set<string>()
    for (const [i] of linked) { const f = read.fills[i]!; if ('links' in f && f.read !== 'titles' && f.read.far.rest) rests.add(f.read.far.rest) }
    const walkedOn = new Map<string, Map<string, string[]>>()
    for (let n = 0; rests.size && n < refs.length; n += READ_PAGE) {
      for (const [path, byStart] of await reader.reachAll(refs.slice(n, n + READ_PAGE), [...rests])) walkedOn.set(path, new Map([...(walkedOn.get(path) ?? []), ...byStart]))
    }
    const wanted = new Set<string>()
    if (linked.some(([i]) => { const f = read.fills[i]!; return 'links' in f && f.read !== 'titles' && !f.read.far.rest })) for (const id of targets.keys()) wanted.add(id)
    for (const byStart of walkedOn.values()) for (const ends of byStart.values()) for (const id of ends) wanted.add(id)
    const ends = new Map<string, Entity>()
    const ids = [...wanted]
    for (let n = 0; n < ids.length; n += READ_PAGE) for (const e of await reader.picked(ids.slice(n, n + READ_PAGE).map(refOf), view)) ends.set(e.id, e)
    for (const [i] of linked) {
      const fill = read.fills[i]!
      if (!('links' in fill)) continue
      const how = fill.read
      const cellsOf = out[i]!
      for (const [text, list] of cellsOf) {
        const links = (list as RelatedRef[] | null) ?? []
        if (how === 'titles') {
          const titles = links.filter((t) => view.seesEntity(t)).map((t) => t.title ?? t.key)
          cellsOf.set(text, titles.length ? titles : null)
          continue
        }
        const { rest, field } = how.far
        const reached = new Set(links.flatMap((t) => (rest ? (walkedOn.get(rest)?.get(entityId(t)) ?? []) : [entityId(t)])))
        cellsOf.set(text, this.endValues([...reached].flatMap((id) => ends.get(id) ?? []), field))
      }
    }
    return out
  }

  /** The parts of one source an answer keeps, each with the cells and the tallies its groups are made of. */
  private readParts(read: AddedSource, parts: readonly AnswerPart[], cellsOf: readonly Map<string, unknown>[], cols: readonly QueryColumn[], kinds: readonly ColumnKind[], shown: QueryView | undefined): { part: AnswerPart; read: Part }[] {
    const place = (id: string) => cols.findIndex((c) => c.id === id)
    const descOf = new Map([...(shown?.sort ?? [])].reverse().map((s) => [place(s.column), !!s.desc]))
    const tallied = new Set([...Object.keys(shown?.totals ?? {}), ...(shown?.sort ?? []).map((s) => s.column)].map(place).filter((i) => i >= 0))
    const grouped = (shown?.group ?? []).map(place).filter((i) => i >= 0)
    const linkWhere = (shown?.where ?? []).map((c) => ({ i: place(c.field), clause: c })).filter(({ i }) => i >= 0 && 'links' in read.fills[i]!)
    return parts.flatMap((part) => {
      const cell = (i: number): unknown => {
        const fill = read.fills[i]!
        return 'always' in fill ? fill.always : cellsOf[i]!.get(part.keys[read.keyOf.get(i)!] ?? '')
      }
      if (!part.rows || !linkWhere.every(({ i, clause }) => cellMeets(cell(i), clause, kinds[i]))) return []
      const tallies = new Map<number, Tally>()
      for (const i of tallied) {
        if ('always' in read.fills[i]! || read.keyOf.has(i)) tallies.set(i, tallyOf(cell(i), part.rows, !!descOf.get(i)))
        else {
          const n = read.tallyAt.get(i)
          if (n === undefined) continue
          const t = part.tallies[n]!
          // A boolean comes back as its text: a total says it as a person reads it.
          const said = (v: number | string | null) => (kinds[i] === 'boolean' && typeof v === 'string' ? textOf(v === 'true') : v)
          tallies.set(i, { ...t, low: said(t.low), high: said(t.high) })
        }
      }
      return [{ part, read: { rows: part.rows, cells: new Map(grouped.map((i) => [i, cell(i)])), tallies } }]
    })
  }

  /** How many different values each column the view counts so holds, in every group and over the answer whole. */
  private async distinctIn(reads: readonly AddedSource[], reached: readonly Map<string, unknown>[][], parts: readonly { source: number; part: AnswerPart }[], gathered: ReturnType<typeof gather>, cols: readonly QueryColumn[], shown: QueryView | undefined, view: View): Promise<(column: string, depth: number, id: number) => number> {
    const byColumn = new Map<string, Map<number, number>[]>()
    for (const [id, total] of Object.entries(shown?.totals ?? {})) {
      const i = cols.findIndex((c) => c.id === id)
      if (total !== 'distinct' || i < 0) continue
      // What the parts hold is counted from them; what they do not is counted by the database, over the rows of every source at once.
      const held: { leaf: number; value: unknown }[] = []
      const leaves = reads.map((): Record<string, number> => ({}))
      const asks = new Set<number>()
      for (const [n, { source, part }] of parts.entries()) {
        const read = reads[source]!
        const leaf = gathered.leaves[n]!
        const fill = read.fills[i]!
        const key = read.keyOf.get(i)
        if (!('always' in fill) && key === undefined) {
          asks.add(source)
          leaves[source]![leafOf(part.keys)] = leaf
        } else for (const value of cells('always' in fill ? fill.always : reached[source]![i]!.get(part.keys[key!] ?? ''))) held.push({ leaf, value })
      }
      byColumn.set(id, asks.size ? await this.deps.reader.sql.distinct([...asks].map((s) => ({ p: reads[s]!.params, ask: reads[s]!.ask, cell: reads[s]!.cellOf.get(i)!, leaves: leaves[s]! })), view.all ? ALL : view, held, gathered.rounds) : distinctHeld(held, gathered.rounds))
    }
    return (column, depth, id) => byColumn.get(column)?.[depth]?.get(id) ?? 0
  }

  /** The first rows an answer keeps, in the view's order: the first of each source, found by the database, then put in one order. */
  private async leadingRows(reads: readonly AddedSource[], reached: readonly Map<string, unknown>[][] | null, cols: QueryColumn[], kinds: readonly ColumnKind[], shown: QueryView | undefined, view: View, at: QueryMoment, limit: number): Promise<QueryRow[]> {
    const place = (id: string) => cols.findIndex((c) => c.id === id)
    const sorts = (shown?.sort ?? []).map((s) => ({ i: place(s.column), desc: !!s.desc })).filter((s) => s.i >= 0)
    const rows: QueryRow[] = []
    for (const [n, read] of reads.entries()) {
      if (read.out || (!sorts.length && rows.length >= limit)) continue
      const places: { cell: number; of: Record<string, number> }[] = []
      for (const c of shown?.where ?? []) {
        const i = place(c.field)
        const fill = i >= 0 ? read.fills[i]! : null
        if (fill && 'links' in fill) places.push({ cell: read.cellOf.get(i)!, of: Object.fromEntries([...reached![n]![i]!].filter(([, v]) => cellMeets(v, c, kinds[i])).map(([text]) => [text, 0])) })
      }
      const sort = sorts.flatMap(({ i, desc }): ({ cell: number; desc: boolean } | { place: number })[] => {
        const fill = read.fills[i]!
        if ('always' in fill) return []
        const cell = read.cellOf.get(i)!
        if (!('links' in fill)) return [{ cell, desc }]
        let before: unknown
        let rank = 0
        const ranked = [...reached![n]![i]!].sort(([, a], [, b]) => cellOrder(a, b, desc)).map(([text, v], k): [string, number] => {
          if (k && cellOrder(before, v, desc)) rank++
          before = v
          return [text, rank]
        })
        places.push({ cell, of: Object.fromEntries(ranked) })
        return [{ place: places.length - 1 }]
      })
      const keys = await this.deps.reader.sql.leading(read.params, view.all ? ALL : view, { cells: read.ask.cells, where: read.ask.where, sort, places }, limit)
      for (let k = 0; k < keys.length; k += READ_PAGE) rows.push(...(await this.rowsOf(this.deps.reader, await this.deps.reader.picked(keys.slice(k, k + READ_PAGE).map((key) => ({ blueprint: read.bp.id, key })), view), cols, read.bp, view, at)))
    }
    return sortRows(rows, shown?.sort ?? [], cols).slice(0, limit)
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
        const asked = { blueprint: bp.id, filter: source.filter, states: source.states, includeHidden: !!source.hidden, sort: 'title', view }
        const page = await reader.list({ ...asked, limit: Math.min(READ_PAGE, room), after })
        if (first) counts[bp.id] = (counts[bp.id] ?? 0) + page.total
        first = false
        rows.push(...(await this.rowsOf(reader, page.entities, cols, bp, view, at)))
        if (!page.next || page.entities.length === 0) break
        after = page.next
        // A deleted entity is read only by the list itself: `picked` gives none.
        if (source.states?.includes('deleted')) continue
        const rest = await reader.rest(asked, page.next, QUERY_ROWS_MAX - rows.length + 1)
        if (rows.length + rest.length > QUERY_ROWS_MAX) {
          truncated = true
          rest.pop()
        }
        for (let i = 0; i < rest.length; i += READ_PAGE) rows.push(...(await this.rowsOf(reader, await reader.picked(rest.slice(i, i + READ_PAGE), view), cols, bp, view, at)))
        break
      }
      if (truncated) break
    }
    const ms = Date.now() - started
    this.deps.log.info('query run', { sources: sources.map((s) => s.blueprint), columns: cols.length, rows: rows.length, truncated, ms })
    return { columns: cols, rows, counts, truncated, ms, ...(Object.keys(ranges).length ? { ranges } : {}), ...(Object.keys(spans).length ? { spans } : {}) }
  }

  /** Entities of one blueprint as rows of an answer. */
  private async rowsOf(reader: Reader, entities: readonly Entity[], cols: readonly QueryColumn[], bp: Blueprint, view: View, at: QueryMoment): Promise<QueryRow[]> {
    const far = await this.reached(reader, entities, cols.map((c) => c.from[bp.id]).filter((id): id is string => !!id && walked(id)), view)
    return entities.map((e) => ({ blueprint: e.blueprint, key: e.key, values: cols.map((c) => { const id = c.from[bp.id]; return id ? this.cell(e, id, bp, far, at) : null }) }))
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
    return this.endValues(ends, field)
  }

  /** What the ends of a path fill a column with: their titles, or a field of each, as a list; null for none. */
  private endValues(ends: readonly Entity[], field: string | null): unknown {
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
    const columns = this.shownColumns(result.columns, kinds)
    const rows = shaped.rows.slice(0, limit)
    const at = new Map(rows.map((r, i) => [r, i]))
    return { counts: result.counts, columns, kept: shaped.rows.length, rows, shown: rows.length, truncated: result.truncated, ...(shaped.groups ? { groups: shaped.groups.map((g) => groupSummary(g, at)) } : {}), ...(Object.keys(shaped.totals).length ? { totals: shaped.totals } : {}), ...(result.asOf ? { asOf: result.asOf } : {}), ...(result.ranges ? { ranges: result.ranges } : {}), ...(result.spans ? { spans: result.spans } : {}) }
  }

  /** An answer's columns, each with what its cells hold and how they are shown. */
  private shownColumns(columns: readonly QueryColumn[], kinds: readonly ColumnKind[]): QueryAnswer['columns'] {
    const bps = this.kinds()
    // A column shown as money says so, so its stored minor units are read as the amounts they are.
    // Each column says what its cells hold, so a caller shows a time as a time without reading the model.
    return columns.map((c, i) => {
      const format = columnFormat(c, bps)
      const link = columnLink(c, bps)
      const light = columnLight(c, columns, bps)
      const budget = columnBudget(c, columns, bps)
      const colors = columnColors(c, bps)
      const kind = kinds[i]
      return { ...c, ...(kind ? { kind } : {}), ...(format ? { format } : {}), ...(link ? { link } : {}), ...(light ? { light } : {}), ...(budget ? { budget } : {}), ...(colors ? { colors } : {}) }
    })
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

/** `Query.distinct` for a column whose values the hub holds: how many different ones each group holds, by depth and then by group. */
function distinctHeld(held: readonly { leaf: number; value: unknown }[], rounds: readonly (readonly number[])[]): Map<number, number>[] {
  return [null, ...rounds].map((ids) => {
    const seen = new Map<number, Set<string>>()
    for (const h of held) {
      const id = ids ? ids[h.leaf]! : 0
      const values = seen.get(id) ?? new Set()
      seen.set(id, values.add(stable(h.value)))
    }
    return new Map([...seen].map(([id, values]) => [id, values.size]))
  })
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
