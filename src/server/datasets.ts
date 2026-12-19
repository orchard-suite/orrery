// Published datasets: a read tool marked `dataset` answers a table that a
// saved query reads beside the catalog. The tool runs on a runner, under the
// runner's own identity, so the hub holds no key to the store behind it; who
// may read a dataset is the action's own access, or its tier, judged in
// `actions.ts`. An answer is kept in `dataset_answers` until it is older than
// the dataset's `fresh`, so a query costs a runner's job only when its rows
// are stale. Each read that calls the tool is a run of whoever read it. A
// dataset may answer for a time range (ORY-3012): its tool is called with the
// range rounded to whole steps (`readRange`), and each range keeps its own
// answer, so every reader of a dashboard shares one call a period. One that
// is read one step at a time (`each: step`) is called once for each whole
// step (`eachStep`), each step's answer kept as a range of its own, and the
// answers joined in order.

import { tableOf, numberOf, type DataSet } from '../shared/report.ts'
import { DATASET_FRESH, datasetBlueprint, isFinished, parseDuration, parseEntityId, type Action, type Blueprint, type DatasetColumn, type Identity } from '../shared/model.ts'
import type { DatasetSummary, QueryRange, ReadRange } from '../shared/api.ts'
import { BadRange, eachStep, RANGE_LAST, rangeKey, readRange } from '../shared/range.ts'
import type { Actions } from './actions.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import type { Reader } from './read.ts'
import type { View } from './visibility.ts'

/** How long a read waits for the dataset's tool to answer. */
const READ_WAIT_MS = 2 * 60_000
/** How many of a step-at-a-time read's calls are asked at once. */
const STEPS_AT_ONCE = 4

export class DatasetError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 502
  constructor(message: string, status: 400 | 403 | 404 | 409 | 502 = 502) {
    super(message)
    this.status = status
  }
}

/** The rows of a dataset as they were last read, and when. */
export interface DatasetRead {
  columns: DatasetColumn[]
  rows: unknown[][]
  total: number
  truncated: boolean
  fetchedAt: string
  /** The range it was read over, for a dataset that takes one. */
  range?: ReadRange
}

export interface DatasetsDeps {
  db: Db
  actions: Actions
  reader: Reader
  log: Logger
}

export class Datasets {
  private readonly deps: DatasetsDeps
  /** The reads of this hub under way, by dataset and range: readers that ask together share one call. */
  private readonly reading = new Map<string, Promise<DatasetRead>>()

  constructor(deps: DatasetsDeps) {
    this.deps = deps
  }

  /** Every dataset as the query code reads a blueprint, whoever asks: its columns typed, so a column sorts and adds up as its type. */
  blueprints(): Blueprint[] {
    return this.deps.actions.datasets().map((a) => datasetBlueprint({ id: a.id, title: a.title, description: a.description, icon: a.icon, columns: a.dataset!.columns }))
  }

  /** A dataset by its action id, or null. */
  get(id: string): Action | null {
    const a = this.deps.actions.get(id)
    return a?.dataset && a.tool ? a : null
  }

  /** Whether the reader may read this dataset. */
  async open(id: string, identity: Identity, view: View): Promise<boolean> {
    const a = this.get(id)
    return !!a && (await this.deps.actions.mayReadDataset(a, identity, view))
  }

  /** The datasets one reader may read, each with the record it reads, as they see it, and when it was last read. */
  async list(identity: Identity, view: View): Promise<DatasetSummary[]> {
    const out: DatasetSummary[] = []
    const fetched = new Map((await this.deps.db.query<{ action: string; fetched_at: Date }>('SELECT action, max(fetched_at) AS fetched_at FROM dataset_answers GROUP BY action')).rows.map((r) => [r.action, r.fetched_at.toISOString()]))
    for (const a of this.deps.actions.datasets()) {
      if (!(await this.deps.actions.mayReadDataset(a, identity, view))) continue
      const ref = a.dataset!.entity ? parseEntityId(a.dataset!.entity) : null
      const entity = ref ? await this.deps.reader.get(ref) : null
      const seen = entity ? view.entity(entity) : null
      out.push({ id: a.id, title: a.title, description: a.description ?? null, icon: a.icon ?? null, columns: a.dataset!.columns, fresh: a.dataset!.fresh ?? DATASET_FRESH, entity: seen ? { blueprint: seen.blueprint, key: seen.key, title: seen.title } : null, fetchedAt: fetched.get(a.id) ?? null, range: a.dataset!.range ? { last: a.dataset!.range.last ?? RANGE_LAST, step: a.dataset!.range.step ?? null } : null })
    }
    return out.sort((x, y) => x.title.localeCompare(y.title))
  }

  /**
   * A dataset's rows for one reader: the kept answer while it is fresh, else
   * a call of its tool as them, kept for the next. `fresh` calls the tool
   * whatever is kept. A dataset that takes a range reads the one `range`
   * names, its own `last` when it names none, and one that does not passes
   * it over. Refused for whoever may not read it.
   */
  async read(id: string, identity: Identity, view: View, fresh = false, range?: QueryRange): Promise<DatasetRead> {
    const action = this.get(id)
    if (!action) throw new DatasetError(`Unknown dataset "${id}"`, 404)
    if (!(await this.deps.actions.mayReadDataset(action, identity, view))) throw new DatasetError(`Dataset "${id}" is not open to you`, 403)
    if (action.dataset!.range?.each === 'step') return this.stepwise(action, identity, view, fresh, range)
    return this.readOver(action, identity, view, fresh, this.rangeOf(action, range))
  }

  /** One answer: the kept one while it is fresh, else a call, shared with any reader already waiting on the same. */
  private async readOver(action: Action, identity: Identity, view: View, fresh: boolean, over: ReadRange | null): Promise<DatasetRead> {
    const id = action.id
    const key = over ? rangeKey(over) : ''
    if (!fresh) {
      const kept = await this.kept(action, key)
      if (kept) return { ...kept, ...(over ? { range: over } : {}) }
    }
    const under = this.reading.get(`${id}\0${key}`)
    if (under) return under
    const read = this.call(action, identity, view, over).finally(() => this.reading.delete(`${id}\0${key}`))
    this.reading.set(`${id}\0${key}`, read)
    return read
  }

  /** A dataset read one step at a time: each whole step's answer, a few called at once, joined in order as one read over them all. */
  private async stepwise(action: Action, identity: Identity, view: View, fresh: boolean, asked: QueryRange | undefined): Promise<DatasetRead> {
    let steps: ReadRange[]
    try {
      steps = eachStep(asked, action.dataset!.range)
    } catch (error) {
      if (error instanceof BadRange) throw new DatasetError(`Dataset "${action.id}": ${error.message}`, 400)
      throw error
    }
    const reads: DatasetRead[] = new Array(steps.length)
    for (let i = 0; i < steps.length; i += STEPS_AT_ONCE) {
      const batch = steps.slice(i, i + STEPS_AT_ONCE)
      const done = await Promise.all(batch.map((s) => this.readOver(action, identity, view, fresh, s)))
      done.forEach((r, k) => (reads[i + k] = r))
    }
    const columns = reads[0]?.columns ?? action.dataset!.columns
    const range = steps.length ? { from: steps[0]!.from, to: steps.at(-1)!.to, step: steps[0]!.step } : undefined
    const oldest = reads.map((r) => r.fetchedAt).sort()[0] ?? new Date().toISOString()
    return { columns, rows: reads.flatMap((r) => r.rows), total: reads.reduce((n, r) => n + r.total, 0), truncated: reads.some((r) => r.truncated), fetchedAt: oldest, ...(range ? { range } : {}) }
  }

  /** The range a read of a dataset is over, rounded to whole steps: none for a dataset read whole. */
  private rangeOf(action: Action, asked: QueryRange | undefined): ReadRange | null {
    const declared = action.dataset!.range
    if (!declared) return null
    try {
      return readRange(asked, declared)
    } catch (error) {
      if (error instanceof BadRange) throw new DatasetError(`Dataset "${action.id}": ${error.message}`, 400)
      throw error
    }
  }

  /** The kept answer of a dataset for one range ('' for one read whole), when it is no older than its `fresh` and was read after its definition last changed. */
  private async kept(action: Action, key: string): Promise<DatasetRead | null> {
    const row = (await this.deps.db.query<{ answer: Omit<DatasetRead, 'fetchedAt'>; fetched_at: Date }>('SELECT answer, fetched_at FROM dataset_answers WHERE action = $1 AND range = $2', [action.id, key])).rows[0]
    if (!row) return null
    const age = Date.now() - row.fetched_at.getTime()
    if (age > parseDuration(action.dataset!.fresh ?? DATASET_FRESH) || row.fetched_at.getTime() < Date.parse(action.updatedAt)) return null
    return { ...row.answer, fetchedAt: row.fetched_at.toISOString() }
  }

  /** Calls the dataset's tool as the reader, over the range when it takes one, waits for its answer, reads it as the columns the dataset names, and keeps it. */
  private async call(action: Action, identity: Identity, view: View, range: ReadRange | null): Promise<DatasetRead> {
    const started = Date.now()
    const asked = await this.deps.actions.askDataset(action.id, identity, view, range ? { from: range.from, to: range.to, step: range.step } : {})
    const run = isFinished(asked.state) ? asked : await this.deps.actions.settled(asked.id, this.deps.actions.waitOf(action, READ_WAIT_MS))
    if (run.state !== 'succeeded') {
      this.deps.log.warn('dataset not read: its tool did not answer', { dataset: action.id, run: run.id, state: run.state, by: identity.name, ...(range ? { range: rangeKey(range) } : {}) })
      throw new DatasetError(`Dataset "${action.id}" was not read: its tool ${run.state === 'queued' || run.state === 'cancelled' ? 'was not taken by its runner in time' : run.state}${run.summary ? `: ${run.summary}` : ''}`)
    }
    const said = this.deps.actions.said(run)
    if (said.truncated) throw new DatasetError(`Dataset "${action.id}" answered more than one call carries: publish a smaller table`)
    const table = tableOf(said.text)
    if (table.error) throw new DatasetError(`Dataset "${action.id}" was not read: ${table.error}`)
    const read = typed(action.dataset!.columns, table)
    const key = range ? rangeKey(range) : ''
    const fetched = await this.deps.db.query<{ fetched_at: Date }>('INSERT INTO dataset_answers (action, range, answer, run, fetched_at) VALUES ($1, $2, $3, $4, now()) ON CONFLICT (action, range) DO UPDATE SET answer = EXCLUDED.answer, run = EXCLUDED.run, fetched_at = EXCLUDED.fetched_at RETURNING fetched_at', [action.id, key, JSON.stringify(read), run.id])
    this.deps.log.info('dataset read from its tool', { dataset: action.id, run: run.id, by: identity.name, rows: read.rows.length, ms: Date.now() - started, ...(range ? { range: key } : {}) })
    return { ...read, fetchedAt: fetched.rows[0]!.fetched_at.toISOString(), ...(range ? { range } : {}) }
  }

  /** Lets go of the kept answers of datasets that are gone. */
  async prune(): Promise<void> {
    const all = this.deps.actions.datasets()
    await this.deps.db.query('DELETE FROM dataset_answers WHERE NOT (action = ANY($1))', [all.map((a) => a.id)])
    // A range's answer is read again only while someone asks for that range: once it is stale nobody gets it, so it goes.
    const ranged = all.filter((a) => a.dataset!.range)
    if (ranged.length) await this.deps.db.query(`DELETE FROM dataset_answers d USING unnest($1::text[], $2::bigint[]) AS f(action, ms) WHERE d.action = f.action AND d.range <> '' AND d.fetched_at < now() - f.ms * interval '1 millisecond'`, [ranged.map((a) => a.id), ranged.map((a) => parseDuration(a.dataset!.fresh ?? DATASET_FRESH))])
  }
}

/** A tool's table as the dataset's own columns, in their order: each value read as its column's type, a column the tool left out empty, and one the dataset does not name dropped. */
export function typed(columns: readonly DatasetColumn[], table: DataSet): Omit<DatasetRead, 'fetchedAt'> {
  const at = columns.map((c) => table.columns.findIndex((t) => t.id.toLowerCase() === c.id.toLowerCase()))
  const read = (v: unknown, type: DatasetColumn['type']): unknown => {
    if (v === null || v === undefined || v === '') return null
    if (type === 'number') return numberOf(v)
    if (type === 'boolean') return typeof v === 'boolean' ? v : v === 'true' || v === 1 ? true : v === 'false' || v === 0 ? false : null
    if (type === 'datetime') return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : typeof v === 'number' ? new Date(v).toISOString() : null
    return typeof v === 'object' ? JSON.stringify(v) : String(v)
  }
  return { columns: [...columns], rows: table.rows.map((r) => columns.map((c, i) => (at[i]! < 0 ? null : read(r[at[i]!], c.type)))), total: table.total, truncated: table.truncated }
}
