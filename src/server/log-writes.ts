// The writes an estate's activity logs recorded, as each log's reader posts
// them (ORC-6006): every write to a live thing, from any tool or person. Each
// is resolved to the catalog entity it touched, by the provider's own id that
// a field the source names holds, and matched to the gated run that made it.
// A write matches a run when the run's applier made it, the thing is in the
// run's statement (a thing or an effect's subject), and it falls between the
// run's start and its end, give or take the source's slack. Every other write
// is a change nobody stated, including one by a gated path's own identity
// outside its runs.
//
// Each is kept once for each source and the log's own reference, as a
// `change.written` activity row on the thing it touched, carrying the
// platform kit's event, so the Annals forwarder and the change event
// forwarder carry it as they carry a run's events. Nothing is ever blocked or
// asked about: this only sees. The post also says when the reader last read,
// which is its source's last run: a reader that stops reading goes grey, and
// what only it covers shows as unwatched for writes.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { CHANGE_SENDER, readWritten, type ChangeActor, type ChangeRef, type ChangeStated, type ChangeWritten } from '../shared/change.ts'
import { parseDuration, type LogReading, type Source } from '../shared/model.ts'
import { record } from './activity.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { resolve, type Layers } from './values.ts'

/** The most writes one post carries. */
export const WRITES_MAX = 500
/** The longest key the contract holds; a longer one is hashed. */
const KEY_MAX = 256

export const writesBodySchema = z
  .object({
    /** The newest moment the reader has read the log up to. */
    read: z.object({ through: z.string().datetime({ offset: true }) }).strict(),
    writes: z
      .array(
        z
          .object({
            /** The log's own reference for the row. */
            ref: z.string().min(1).max(KEY_MAX),
            at: z.string().datetime({ offset: true }),
            operation: z.string().min(1).max(KEY_MAX),
            resource: z.string().min(1).max(KEY_MAX),
            type: z.string().min(1).max(KEY_MAX).optional(),
            actor: z.object({ kind: z.enum(['person', 'agent', 'system']), id: z.string().min(1).max(KEY_MAX), on_behalf_of: z.string().min(1).max(KEY_MAX).optional() }).strict(),
          })
          .strict(),
      )
      .max(WRITES_MAX),
  })
  .strict()
export type WritesBody = z.infer<typeof writesBodySchema>
type Write = WritesBody['writes'][number]

/** What the hub made of a post. `refused` names each write it could not keep, by its index, and why. */
export interface WritesTaken {
  kept: number
  duplicate: number
  matched: number
  unstated: number
  unresolved: number
  refused: { index: number; reason: string }[]
}

/** A gated run a write may belong to: its id, its action, its window, and its statement. */
interface Candidate {
  id: string
  action: string
  started_at: Date
  finished_at: Date | null
  statement_digest: string
  stated: ChangeStated
}

export interface LogWritesDeps {
  db: Db
  log: Logger
  now?: () => Date
}

export class LogWrites {
  private readonly deps: LogWritesDeps

  constructor(deps: LogWritesDeps) {
    this.deps = deps
  }

  /** Keeps a post from `source`, a reader an admin gave its log. One write the hub cannot keep is refused alone. */
  async take(source: Source & { log: LogReading }, body: WritesBody): Promise<WritesTaken> {
    const taken: WritesTaken = { kept: 0, duplicate: 0, matched: 0, unstated: 0, unresolved: 0, refused: [] }
    const slack = parseDuration(source.log.slack)
    for (const [index, w] of body.writes.entries()) {
      const key = writeKey(source.id, w.ref)
      if (await this.held(source.id, key)) {
        taken.duplicate++
        continue
      }
      const thing = await this.resolveThing(source.log, w)
      const applier = isApplier(source.log, w.actor)
      const run = thing ? await this.matchRun(source.log, w, thing, slack) : null
      const event: ChangeWritten = {
        event: 'change.written',
        sender: CHANGE_SENDER,
        key,
        at: new Date(w.at).toISOString(),
        ...(run ? { of: { sender: CHANGE_SENDER, key: run.stated.key }, digest: run.statement_digest } : {}),
        log: { kind: source.log.kind, name: source.id, ref: w.ref },
        actor: actorOf(w.actor),
        ...(applier ? { applier: true } : {}),
        resource: w.resource,
        ...(w.type ? { type: w.type } : {}),
        ...(thing ? { thing } : {}),
        operation: w.operation,
      }
      const read = readWritten(event)
      if (!read.ok) {
        taken.refused.push({ index, reason: read.error })
        this.deps.log.warn('write refused: it breaks the contract', { source: source.id, ref: w.ref, reason: read.error })
        continue
      }
      if (!(await this.keep(source.id, event, run))) {
        taken.duplicate++
        continue
      }
      taken.kept++
      if (run) taken.matched++
      else taken.unstated++
      if (!thing) taken.unresolved++
      const fields = { source: source.id, ref: w.ref, operation: w.operation, thing: thing ? `${thing.blueprint}:${thing.key}` : null, applier }
      if (run) this.deps.log.info('write matched to a gated run', { ...fields, run: run.id, action: run.action })
      else if (applier) this.deps.log.warn('unstated change by a gated path outside its runs', fields)
      else this.deps.log.info('unstated change', fields)
    }
    return taken
  }

  private async held(source: string, key: string): Promise<boolean> {
    const found = await this.deps.db.query(`SELECT 1 FROM changes WHERE kind = 'change.written' AND source = $1 AND detail->'event'->>'key' = $2`, [source, key])
    return !!found.rowCount
  }

  /** Keeps the event on the thing it touched, with its run. False when another post kept the same one first. */
  private async keep(source: string, event: ChangeWritten, run: Candidate | null): Promise<boolean> {
    try {
      await record(this.deps.db, 'change.written', event.thing ?? null, source, null, { event, ...(run ? { run: run.id, action: run.action } : { unstated: true }) }, new Date(event.at))
      return true
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') return false
      throw error
    }
  }

  /**
   * The entity a write's resource resolves to: the first rule, in the order
   * the source names them, whose field holds the longest part of the resource
   * id, compared without case. A rule that names types holds only a resource
   * of one of them. `$key` is the entity's own key.
   */
  async resolveThing(spec: LogReading, w: Pick<Write, 'resource' | 'type'>): Promise<ChangeRef | null> {
    const parts = prefixes(w.resource)
    if (!parts.length) return null
    for (const rule of spec.things) {
      if (rule.types && !rule.types.some((t) => t.toLowerCase() === w.type?.toLowerCase())) continue
      const found = rule.field === '$key' ? await this.byKey(rule.blueprint, parts) : await this.byField(rule.blueprint, rule.field, parts)
      if (found) return { blueprint: rule.blueprint, key: found }
    }
    return null
  }

  private async byKey(blueprint: string, parts: string[]): Promise<string | null> {
    const res = await this.deps.db.query<{ key: string }>(`SELECT key FROM entities WHERE blueprint = $1 AND deleted_at IS NULL AND lower(key) = ANY($2)`, [blueprint, parts])
    return longest(res.rows.map((r) => ({ key: r.key, value: r.key })), parts)
  }

  private async byField(blueprint: string, field: string, parts: string[]): Promise<string | null> {
    const res = await this.deps.db.query<{ key: string } & Layers>(
      `SELECT key, ui, pushed, override, git FROM entities
        WHERE blueprint = $1 AND deleted_at IS NULL
          AND (lower(pushed->$2->>'value') = ANY($3) OR lower(ui->$2->>'value') = ANY($3) OR lower(override->$2->>'value') = ANY($3) OR lower(git->$2->>'value') = ANY($3))`,
      [blueprint, field, parts],
    )
    // A layer that held the id may have lost to another: only the value that wins counts.
    const won = res.rows.flatMap((r) => {
      const v = resolve(field, r, undefined)?.value
      return typeof v === 'string' ? [{ key: r.key, value: v }] : []
    })
    return longest(won, parts)
  }

  /**
   * The gated run that made the write, or null. Runs that carry a statement
   * and whose window, widened by the slack, holds the write are read with
   * their stated event; one matches when the thing is in its statement and its
   * applier is the write's actor: for a run applied on the machine that asked,
   * whoever asked, as a person or an agent for one; for a job the hub
   * started, an identity the source names as applying that action. The run
   * that started last wins.
   */
  async matchRun(spec: LogReading, w: Pick<Write, 'at' | 'actor'>, thing: ChangeRef, slack: number): Promise<Candidate | null> {
    const at = new Date(w.at)
    const res = await this.deps.db.query<Omit<Candidate, 'stated'> & { stated: unknown }>(
      `SELECT r.id, r.action, r.started_at, r.finished_at, r.statement_digest, c.detail->'event' AS stated
         FROM action_runs r
         JOIN changes c ON c.kind = 'change.stated' AND c.detail->'event'->>'key' = r.id || '.stated'
        WHERE r.statement_digest IS NOT NULL AND r.started_at IS NOT NULL
          AND r.started_at <= $1::timestamptz + make_interval(secs => $2)
          AND COALESCE(r.finished_at, $3::timestamptz) >= $1::timestamptz - make_interval(secs => $2)
        ORDER BY r.started_at DESC`,
      [at, slack / 1000, this.now()],
    )
    for (const row of res.rows) {
      const stated = row.stated as ChangeStated
      const s = stated?.statement
      if (!s) continue
      const named = [...(s.things ?? []), ...(s.effects ?? []).map((e) => e.subject)].some((t) => t.blueprint === thing.blueprint && t.key.toLowerCase() === thing.key.toLowerCase())
      if (!named) continue
      const made = s.applier === 'asker' ? sameActor(s.actor, w.actor) : spec.appliers.some((a) => same(a.id, w.actor.id) && (!a.actions || a.actions.includes(row.action)))
      if (made) return { ...row, stated }
    }
    return null
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }
}

/** The key of a write: its source and the log's reference, hashed when that is longer than a key may be. */
export function writeKey(source: string, ref: string): string {
  const k = `write:${source}:${ref}`
  return k.length <= KEY_MAX ? k : `write:${createHash('sha256').update(k).digest('hex')}`
}

/** Every leading part of a resource id, at each slash, longest first, without case: what a catalog field may hold of it. */
export function prefixes(resource: string): string[] {
  const parts = resource.trim().replace(/\/+$/, '').toLowerCase().split('/')
  const out: string[] = []
  for (let n = parts.length; n > 0; n--) {
    const part = parts.slice(0, n).join('/')
    if (part.replace(/\//g, '') && !out.includes(part)) out.push(part)
  }
  return out
}

/** The entity whose value is the longest of the parts. */
function longest(found: { key: string; value: string }[], parts: string[]): string | null {
  let best: { key: string; at: number } | null = null
  for (const f of found) {
    const at = parts.indexOf(f.value.trim().replace(/\/+$/, '').toLowerCase())
    if (at >= 0 && (!best || at < best.at)) best = { key: f.key, at }
  }
  return best?.key ?? null
}

const same = (a: string | undefined, b: string | undefined): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase()

/** Whether the write's actor is who asked for a run applied where it was asked: the person, or an agent or a product acting for them. */
function sameActor(asked: ChangeActor, wrote: ChangeActor): boolean {
  const person = asked.kind === 'person' ? asked.id : asked.on_behalf_of
  return same(asked.id, wrote.id) || same(person, wrote.id) || same(person, wrote.on_behalf_of)
}

function isApplier(spec: LogReading, actor: ChangeActor): boolean {
  return spec.appliers.some((a) => same(a.id, actor.id))
}

function actorOf(a: Write['actor']): ChangeActor {
  return { kind: a.kind, id: a.id, ...(a.on_behalf_of && a.kind !== 'person' ? { on_behalf_of: a.on_behalf_of } : {}) }
}
