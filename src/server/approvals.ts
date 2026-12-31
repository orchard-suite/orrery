// The hub's own approvals as records in the estate's approvals blueprint. An
// estate keeps one inbox of every approval its systems hold, as a blueprint a
// person picks (`approvals` under Access): each system pushes its own, and
// approving one runs an action that asks the system that owns it. The hub's
// share is the runs and schedules that wait for someone to decide them; this
// writes each as a record, as the hub, and keeps it as the run or schedule
// stands, from the activity log, so nothing that decides one writes it here.
//
// A record carries the fields its blueprint declares and no other, so an
// estate names only what it wants: `source`, `kind`, `title`, `decision`
// (pending, approved, declined, or expired), `reason` (and `reason_parts`,
// the same part by part), `requested_by`,
// `requested_at`, `decided_by`, `decided_at`, `decision_note`, `approvals_needed`
// (how many people must approve; one unless the action asks for more),
// `approved_by` (who has, while it waits for the rest), `round` (which round
// of its ask the record shows), and `url`;
// and the relations `requester` and `approvers` to the person blueprint,
// which an ownership path can open each record to. A person is linked only
// when their record exists, so a run a machine asked for links no one. The
// entity a run or schedule acts on is linked through the one other relation
// whose target is that entity's blueprint, so an estate links what it wants
// by declaring a relation to it: `service` to its services, say.
//
// A held entity that waits to be vetted (ORY-2005) is an approval too: its
// record waits on whoever may release it, an approval releases it, and
// nothing declines it. It is approved once released, and expires when the
// entity goes or its blueprint is no longer held.
//
// A run that `revises` another is the next round of the same ask, so an ask
// is one record however many rounds it takes: keyed by its first round, and
// showing its newest, whose page `url` names. The rounds before stay on the
// hub as runs.

import type { MyApprovals, WaitingApproval } from '../shared/api.ts'
import { approverInputs } from '../shared/asked.ts'
import { askedVia, askWords, type Ask } from '../shared/asker.ts'
import { inputEmpty, kindOf } from '../shared/input-kinds.ts'
import { changeLines, runChanges } from '../shared/list-change.ts'
import { actionTargets, entityId, parseEntityId, type Action, type ActionInputDef, type ActionRun, type ActionRunState, type Blueprint, type Entity, type EntityRef, type Identity } from '../shared/model.ts'
import { aboutOfSet, workTitle, type RunAbout } from '../shared/run-work.ts'
import { madeAsPerson, type Actions } from './actions.ts'
import { askingFor } from './behalf.ts'
import type { Blueprints } from './blueprints.ts'
import type { ChangeSets } from './change-sets.ts'
import type { Works } from './work.ts'
import { isDuplicate, type Db } from './db.ts'
import type { Entities } from './entities.ts'
import type { Holds } from './holds.ts'
import type { Logger } from './log.ts'
import { isPlanned, type Planned } from '../shared/planned.ts'
import { ALL } from './query.ts'
import type { Reader } from './read.ts'
import type { Schedules } from './schedules.ts'
import type { HeldBlueprint } from '../shared/policy.ts'
import { mayRelease } from './vetting.ts'
import type { Sources } from './sources.ts'
import type { View } from './visibility.ts'

/** The setting naming the blueprint the hub writes its approvals into. */
export interface ApprovalsSetting {
  blueprint: string
}

const SETTING_KEY = 'approvals'
const MARK_KEY = 'approvals.mirrored'
/** What moves whether an entity waits to be vetted: held (new, or again), released, or gone. A deletion is read only on held blueprints. */
const HOLD_KINDS = ['entity.held', 'access.released']
const KINDS = [...HOLD_KINDS, 'action.set_requested', 'action.set_approved', 'action.set_rejected', 'action.set_withdrawn', 'action.requested', 'action.voted', 'action.approved', 'action.declined', 'action.returned', 'action.cancelled', 'action.finished', 'schedule.requested', 'schedule.changed', 'schedule.approved', 'schedule.declined', 'schedule.removed']
/**
 * What moves who may decide a run or schedule already waiting, without
 * naming one: an action's definition, a role, a person coming, changing, or
 * going, and the access policy and the approvals setting. Each sends every
 * pending record back to be judged again.
 */
const MOVES_DECIDERS = ['action.changed', 'role.changed', 'user.enrolled', 'user.changed', 'user.removed', 'access.changed']
const BATCH = 200
/** How many times a record is written again when another hub wrote it new first. */
const CLASH_TRIES = 3
/** The source every record of the hub's own approvals is written as. */
export const APPROVALS_SOURCE = 'hub'

export type Decision = 'pending' | 'approved' | 'declined' | 'expired'

/** What one record of the hub's says, before it is cut to what its blueprint declares. */
interface Record_ {
  key: string
  title: string
  fields: Record<string, unknown>
  /** Why it was asked, written as the blueprint's `reason` field reads it; absent leaves the record's as it is. */
  reason?: ReasonPart[]
  requester: string
  approvers: string[]
  /** The one entity the run or schedule acts on, or null. */
  on: EntityRef | null
}

export interface ApprovalsDeps {
  db: Db
  blueprints: Blueprints
  entities: Entities
  reader: Reader
  sources: Sources
  actions: Actions
  schedules: Schedules
  sets: ChangeSets
  works: Works
  holds: Holds
  /** How a blueprint is held, or null when it is not. */
  held: (blueprint: string) => HeldBlueprint | null
  /** Everyone enrolled, as the hub judges each now. */
  people: () => Identity[]
  /** What a person sees, to judge whether they may decide a run. */
  viewOf: (identity: Identity) => Promise<View>
  /** The person blueprint, and the field a sign-in address is kept in when it is not the key. */
  person: () => { blueprint: string; field?: string } | null
  /** The person entity of a sign-in address, found as access finds it: by key, or a field that holds it alone or in a list. */
  personOf: (address: string) => Promise<EntityRef | null>
  publicUrl: string
  log: Logger
}

/**
 * One part of a reason: a line of its own (what a run does to a list), an
 * input of one line, an input of several lines kept exactly as it was given,
 * or what the run plans to change, thing by thing.
 */
export type ReasonPart = string | { title: string; value: string } | { title: string; text: string } | { title: string; planned: Planned }


/**
 * What a run asks, a part an input, in the order its action declares them: each
 * value as given, and for an input that changes a list the entity holds, what it
 * adds and what it removes against the list kept as it was asked, so whoever
 * approves reads the change itself. A value of several lines, such as a plan, is
 * a part of its own; a plan thing by thing stays whole; any other value that is
 * not text reads as its kind says it.
 */
export function reasonOf(defs: Record<string, ActionInputDef> | undefined, run: Pick<ActionRun, 'inputs' | 'current'> & { state?: ActionRunState }): ReasonPart[] {
  const changed = runChanges(defs, run.inputs, run.current)
  const declared = Object.keys(defs ?? {}).filter((k) => k in run.inputs)
  const order = [...declared, ...Object.keys(run.inputs).filter((k) => !declared.includes(k))]
  // While it waits, what its approver must still give is a line of its own, so whoever decides knows to give it with the yes.
  const owed = run.state === 'awaiting' ? approverInputs(defs).filter((k) => inputEmpty(defs![k]!, run.inputs[k])) : []
  const toGive: ReasonPart[] = owed.length ? [`Whoever approves gives: ${owed.map((k) => `${defs![k]!.title ?? k}${defs![k]!.required ? ' (required)' : ''}`).join(', ')}`] : []
  return [...order
    .map((k): [string, unknown] => [k, run.inputs[k]])
    .filter(([, v]) => v !== null && v !== '')
    .flatMap(([k, v]): ReasonPart[] => {
      const def = defs?.[k]
      const title = def?.title ?? k
      const c = changed[k]
      if (c) return changeLines(title, c)
      if (def && kindOf(def.type).shows === 'planned' && isPlanned(v)) return [{ title, planned: v }]
      const text = typeof v !== 'object' ? String(v) : def ? kindOf(def.type).text(v) : JSON.stringify(v)
      return text.includes('\n') ? [{ title, text: text.replace(/^\n+/, '').replace(/\s+$/, '') }] : [{ title, value: text }]
    }), ...toGive]
}

/** A part as one line or a block: the words it says. */
function partText(p: ReasonPart): { line: string } | { title: string; text: string } {
  if (typeof p === 'string') return { line: p }
  if ('planned' in p) return { line: `${p.title}: ${kindOf('planned').text(p.planned)}` }
  if ('value' in p) return { line: `${p.title}: ${p.value}` }
  return p
}

/**
 * A reason as the field it is written to reads it, or null when it says nothing. Markdown keeps each line a
 * paragraph of its own and a value of several lines a block of code, each shown as written, whatever its input's type
 * says (a plan may be typed Markdown); plain text is a line a part.
 */
export function reasonText(parts: ReasonPart[], markdown: boolean): string | null {
  if (!parts.length) return null
  const said = parts.map(partText)
  if (!markdown) return said.map((p) => ('line' in p ? p.line : `${p.title}:\n${p.text}`)).join('\n')
  return said
    .map((p) => {
      if ('line' in p) return mdLine(p.line)
      const fence = '`'.repeat(Math.max(3, ...[...p.text.matchAll(/`+/g)].map((m) => m[0].length + 1)))
      return `${mdLine(p.title)}:\n\n${fence}\n${p.text}\n${fence}`
    })
    .join('\n\n')
}

/** One line of plain text as Markdown that shows it as written. */
const mdLine = (line: string): string => line.replace(/[\\`*_[\]<>#|~]/g, '\\$&').replace(/^(\s*)(?:([-+])|(\d+)\.)(\s)/, (_, pad: string, mark: string | undefined, n: string | undefined, gap: string) => `${pad}${mark ? `\\${mark}` : `${n}\\.`}${gap}`)

/** What one of the hub's approval records stands for: a run, a schedule, a change set, or a held entity that waits to be vetted (ORY-2005). */
export type ApprovalKind = 'run' | 'schedule' | 'set' | 'hold'

/** The key of the record a run, schedule, change set, or held entity of the hub's is written under: for a run, the first round of its ask; for a hold, the entity's id. */
export function approvalKey(kind: ApprovalKind, id: string): string {
  return `orrery/${kind}/${kind === 'hold' ? encodeURIComponent(id) : id}`
}

/** What a record's key says it stands for: one of the hub's runs, schedules, change sets, or holds (by the entity's id), or null for anyone else's. */
/** Whether an action approves the record it runs on. */
const isApprove = (a: Pick<Action, 'backend'>): boolean => a.backend.type === 'decide' && a.backend.verdict === 'approve'

export function approvalOf(key: string): { kind: ApprovalKind; id: string } | null {
  const m = /^orrery\/(run|schedule|set|hold)\/([^/]+)$/.exec(key)
  if (!m) return null
  const kind = m[1] as ApprovalKind
  if (kind !== 'hold') return { kind, id: m[2]! }
  try {
    return { kind, id: decodeURIComponent(m[2]!) }
  } catch {
    return null
  }
}

export class Approvals {
  private readonly deps: ApprovalsDeps
  private current: ApprovalsSetting | null = null

  private running: Promise<number> | null = null
  private next: Promise<number> | null = null

  constructor(deps: ApprovalsDeps) {
    this.deps = deps
  }

  /** Writes them soon, from a change: what goes wrong is logged, and the next pass writes them again. */
  soon(): void {
    this.pass().catch((error: unknown) => this.deps.log.warn('approvals not written', { error }))
  }

  async load(): Promise<void> {
    const row = await this.deps.db.query<{ value: ApprovalsSetting }>('SELECT value FROM settings WHERE key = $1', [SETTING_KEY])
    this.current = row.rows[0]?.value ?? null
  }

  setting(): ApprovalsSetting | null {
    return this.current
  }

  /** Names the blueprint the hub writes its approvals into, or none. From then on the hub writes there, as the hub. */
  async set(next: ApprovalsSetting | null): Promise<void> {
    if (next) {
      const bp = this.deps.blueprints.get(next.blueprint)
      if (!bp) throw new Error(`Unknown blueprint "${next.blueprint}"`)
      if (!bp.fields.decision) throw new Error(`Blueprint "${next.blueprint}" has no "decision" field: an approval's record says how it was decided`)
      await this.deps.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [SETTING_KEY, JSON.stringify(next)])
    } else await this.deps.db.query('DELETE FROM settings WHERE key = $1', [SETTING_KEY])
    this.current = next
    await this.deps.sources.ensureBuiltins(next ? [next.blueprint] : [])
    this.deps.log.info('approvals blueprint set', { approvals: next })
  }

  /**
   * Writes the record of every run and schedule an approval row in the
   * activity log names since the last pass, as each stands now. Rows of a run
   * that never waited for anyone are passed over. How many it wrote. One pass
   * runs at a time on a hub: a pass asked while one runs runs once after it,
   * however many were asked. Another hub writing the same new record at once
   * is met by writing that record again (`write`).
   */
  pass(): Promise<number> {
    if (this.running) {
      this.next ??= this.running.catch(() => 0).then(() => {
        this.next = null
        return this.pass()
      })
      return this.next
    }
    this.running = this.since().finally(() => {
      this.running = null
    })
    return this.running
  }

  private async since(): Promise<number> {
    // The setting is read again each pass: an admin names the blueprint on whichever hub took the request, and the hub that leads the background work is often another.
    await this.load()
    const setting = this.current
    if (!setting) {
      this.deps.log.debug('approvals not written: no approvals blueprint is named')
      return 0
    }
    // So is who may write it: the hub source learns the blueprint where the setting was saved.
    if (!this.deps.sources.get(APPROVALS_SOURCE)?.blueprints.includes(setting.blueprint)) await this.deps.sources.load()
    const bp = this.deps.blueprints.get(setting.blueprint)
    if (!bp) {
      this.deps.log.warn('approvals not written: their blueprint is gone', { blueprint: setting.blueprint })
      return 0
    }
    const mark = (await this.deps.db.query<{ value: { id: string } }>('SELECT value FROM settings WHERE key = $1', [MARK_KEY])).rows[0]?.value.id ?? '0'
    const heldBlueprints = (await this.deps.db.query<{ blueprint: string }>('SELECT DISTINCT blueprint FROM entity_holds')).rows.map((r) => r.blueprint)
    let after = mark
    let written = 0
    let moved: string | null = null
    const seen = new Set<string>()
    for (;;) {
      const rows = await this.deps.db.query<{ id: string; kind: string; blueprint: string | null; key: string | null; detail: Record<string, unknown> }>(
        `SELECT id, kind, blueprint, key, detail FROM changes WHERE id > $1 AND (kind = ANY($2) OR (kind = 'entity.deleted' AND blueprint = ANY($4))) ORDER BY id LIMIT $3`,
        [after, [...KINDS, ...MOVES_DECIDERS], BATCH, heldBlueprints],
      )
      for (const row of rows.rows) {
        after = row.id
        if (MOVES_DECIDERS.includes(row.kind)) {
          moved ??= row.kind
          continue
        }
        if ((HOLD_KINDS.includes(row.kind) || row.kind === 'entity.deleted') && row.blueprint && row.key) {
          const at = { blueprint: row.blueprint, key: row.key }
          if (seen.has(`h:${entityId(at)}`)) continue
          seen.add(`h:${entityId(at)}`)
          const rec = await this.holdRecord(at)
          if (rec && (await this.write(bp, rec))) written++
          continue
        }
        const schedule = typeof row.detail.schedule === 'string' ? row.detail.schedule : null
        // A run of a change set is the set's: the set is one record, however many runs it holds.
        const set = typeof row.detail.set === 'string' ? row.detail.set : null
        const run = set ? null : typeof row.detail.run === 'string' ? row.detail.run : null
        const at = schedule ? `s:${schedule}` : set ? `c:${set}` : run ? `r:${run}` : null
        if (!at || seen.has(at)) continue
        seen.add(at)
        const rec = schedule ? await this.scheduleRecord(schedule, row.kind) : set ? await this.setRecord(set) : run ? await this.runRecord(run) : null
        // Rounds of one ask are one record: written once a pass.
        if (rec && run && seen.has(rec.key)) continue
        if (rec) seen.add(rec.key)
        if (rec && (await this.write(bp, rec))) written++
      }
      if (rows.rows.length < BATCH) break
    }
    // Who may decide moved: every record still pending is judged again, so the inbox follows the rules as they stand now.
    if (moved) {
      const runs = await this.deps.db.query<{ id: string }>(`SELECT id FROM action_runs WHERE state = 'awaiting' AND change_set IS NULL ORDER BY created_at, id`)
      const sets = await this.deps.db.query<{ id: string }>(`SELECT id FROM change_sets WHERE decision IS NULL AND ended_at IS NULL ORDER BY created_at, id`)
      const schedules = await this.deps.db.query<{ id: string }>(`SELECT id FROM action_schedules WHERE state = 'awaiting' ORDER BY created_at, id`)
      let again = 0
      for (const { id } of runs.rows) {
        if (seen.has(`r:${id}`)) continue
        seen.add(`r:${id}`)
        const rec = await this.runRecord(id)
        if (!rec || seen.has(rec.key)) continue
        seen.add(rec.key)
        if (await this.write(bp, rec)) again++
      }
      for (const { id } of sets.rows) {
        if (seen.has(`c:${id}`)) continue
        seen.add(`c:${id}`)
        const rec = await this.setRecord(id)
        if (rec && (await this.write(bp, rec))) again++
      }
      for (const { id } of schedules.rows) {
        if (seen.has(`s:${id}`)) continue
        seen.add(`s:${id}`)
        const rec = await this.scheduleRecord(id, 'schedule.changed')
        if (rec && (await this.write(bp, rec))) again++
      }
      // Every hold that waits, and every hold record still pending, which a change to the policy may have let go.
      const pendingHolds = await this.deps.reader.sql.refs({ blueprint: bp.id, states: ['active'], includeHidden: true, filter: { and: [{ field: 'decision', op: 'eq', value: 'pending' }, { field: '$key', op: 'prefix', value: 'orrery/hold/' }] } }, ALL)
      const holds = [...(await this.waitingHolds()), ...pendingHolds.flatMap((r) => { const of = approvalOf(r.key); const at = of?.kind === 'hold' ? parseEntityId(of.id) : null; return at ? [at] : [] })]
      for (const at of holds) {
        if (seen.has(`h:${entityId(at)}`)) continue
        seen.add(`h:${entityId(at)}`)
        const rec = await this.holdRecord(at)
        if (rec && (await this.write(bp, rec))) again++
      }
      written += again
      this.deps.log.info('pending approvals judged again: who may decide them moved', { blueprint: bp.id, because: moved, runs: runs.rowCount, sets: sets.rowCount, schedules: schedules.rowCount, holds: holds.length, written: again })
    } else this.deps.log.debug('who may decide pending approvals did not move this pass', { blueprint: bp.id })
    // A hold that waits with no record yet, such as one held before the hub wrote holds here, gets one.
    let caught = 0
    for (const at of await this.waitingHolds()) {
      if (seen.has(`h:${entityId(at)}`) || (await this.deps.reader.get({ blueprint: bp.id, key: approvalKey('hold', entityId(at)) }))) continue
      seen.add(`h:${entityId(at)}`)
      const rec = await this.holdRecord(at)
      if (rec && (await this.write(bp, rec))) caught++
    }
    if (caught) this.deps.log.info('held entities with no approval record written', { blueprint: bp.id, written: caught })
    written += caught
    if (after !== mark) await this.deps.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [MARK_KEY, JSON.stringify({ id: after })])
    if (written) this.deps.log.info('approvals written', { blueprint: bp.id, written })
    return written
  }

  /**
   * The record of the ask a run is a round of, as its newest round stands, or
   * null when no round of it ever waited for anyone to decide it.
   */
  private async runRecord(id: string): Promise<Record_ | null> {
    const rounds = await this.deps.actions.roundsOf(id)
    if (!rounds) return null
    const run = rounds.latest
    const asked = await this.deps.db.query(`SELECT 1 FROM changes WHERE kind = 'action.requested' AND detail->>'run' = ANY($1) AND detail->>'state' = 'awaiting' LIMIT 1`, [rounds.ids])
    if (!asked.rowCount) return null
    const round = rounds.ids.length
    const action = this.deps.actions.get(run.action)
    const doing = action?.title ?? run.action
    const on = run.entityTitle ?? run.entity?.key
    const decision: Decision = run.state === 'awaiting' ? 'pending' : run.state === 'declined' || run.state === 'returned' ? 'declined' : run.state === 'cancelled' && !run.decidedBy ? 'expired' : 'approved'
    // Everyone who may decide it, as its Approve button judges them: the people a rule names, whoever holds actions.approve, and admins.
    // Whoever has already approved is no longer asked, so the inbox of someone who said yes does not still wait for them.
    const approvers = run.state === 'awaiting' ? await this.mayDecide(run) : []
    const given = run.approvedBy ?? []
    const need = run.approvalsNeeded ?? 1
    return {
      key: approvalKey('run', rounds.first),
      title: `${doing}${on ? ` on ${on}` : ''}${round > 1 ? ` (round ${round})` : ''}`,
      reason: [...(await this.aboutParts(run, run.state === 'awaiting' ? approvers : run.decidedBy ? [run.decidedBy] : [])), ...reasonOf(action?.inputs, { ...run, inputs: await this.deps.actions.toldInputs(run) })],
      requester: run.requestedFor ?? run.by,
      approvers,
      on: run.entity ?? null,
      fields: {
        source: 'orrery',
        kind: 'action run',
        decision,
        requested_by: run.requestedFor ?? run.by,
        requested_at: run.createdAt,
        decided_by: run.decidedBy,
        decided_at: run.decidedAt,
        decision_note: run.note,
        approvals_needed: need,
        approved_by: given.map((g) => g.by),
        round,
        url: `${this.deps.publicUrl.replace(/\/+$/, '')}/actions/runs/${encodeURIComponent(run.id)}`,
      },
    }
  }

  /**
   * What a run is for, as the first lines of its reason: why it was asked
   * for, what asked it where it was not the person by hand, then the work it names
   * (ORC-1032). Work goes by its title where each person who decides the run
   * sees it in the catalog, and by the name its asker sent where one does not.
   */
  private async aboutParts(run: RunAbout & Ask, deciders: string[]): Promise<ReasonPart[]> {
    // Who it is for is a field of its own; that something else asked it for them is said here, so whoever decides reads it before they do.
    const via = askedVia(run)
    const parts: ReasonPart[] = [...(run.why ? [{ title: 'Why', value: run.why }] : []), ...(via && via !== 'hand' && via !== 'unknown' ? [{ title: 'Asked by', value: askWords(run) }] : [])]
    if (!run.work?.length) return parts
    const views = await Promise.all(this.deps.people().filter((p) => deciders.includes(p.name)).map((p) => this.deps.viewOf(p)))
    const found = views.length ? await this.deps.works.found(run.work, views[0]!) : null
    const all = !!found?.items.length && found.items.every((i) => views.every((v) => v.seesEntity(i)))
    return [...parts, { title: 'Work', value: all ? found.items.map((i) => workTitle(i.title)).join(', ') : run.work.join(', ') }]
  }

  /**
   * The record of a change set: one for the whole set, whoever decides it.
   * Its reason says why it was asked, then what it changes, an action a line
   * with how many runs of it. One withdrawn by whoever asked expires.
   */
  private async setRecord(id: string): Promise<Record_ | null> {
    const told = await this.deps.sets.told(id)
    if (!told) return null
    const { summary: set, runs, deciders } = told
    const decision: Decision = set.decision === 'pending' ? 'pending' : set.decision === 'rejected' ? 'declined' : set.decision === 'withdrawn' ? 'expired' : 'approved'
    const changes = set.actions.map((a) => `${a.title}: ${a.runs} ${a.runs === 1 ? 'change' : 'changes'}`)
    const on = new Set(runs.map((r) => (r.entity ? `${r.entity.blueprint}:${r.entity.key}` : '')))
    const one = on.size === 1 ? runs[0]!.entity : null
    return {
      key: approvalKey('set', id),
      title: `Change set: ${set.title}`,
      reason: [...(await this.aboutParts({ ...set, ...aboutOfSet(runs) }, set.decision === 'pending' ? deciders : set.decidedBy ? [set.decidedBy] : [])), ...[set.note, ...changes].filter((p): p is string => !!p)],
      requester: set.by,
      approvers: deciders,
      on: one,
      fields: {
        source: 'orrery',
        kind: 'change set',
        decision,
        requested_by: set.by,
        requested_at: set.createdAt,
        decided_by: set.decidedBy,
        decided_at: set.decidedAt,
        decision_note: set.decisionNote,
        approvals_needed: Math.max(1, ...runs.map((r) => r.approvalsNeeded ?? 1)),
        approved_by: [...new Set(runs.flatMap((r) => (r.state === 'awaiting' ? (r.approvedBy ?? []).map((g) => g.by) : [])))],
        url: set.url,
      },
    }
  }

  /** Every entity that waits to be vetted on a blueprint held now. */
  private async waitingHolds(): Promise<EntityRef[]> {
    const rows = await this.deps.db.query<{ blueprint: string }>('SELECT DISTINCT blueprint FROM entity_holds WHERE released_at IS NULL')
    const held = rows.rows.map((r) => r.blueprint).filter((b) => this.deps.held(b))
    return (await this.deps.holds.waiting(held)).map((e) => ({ blueprint: e.blueprint, key: e.key }))
  }

  /**
   * The record of a held entity: pending while it waits, on whoever may
   * release it; approved once released; expired when the entity went or its
   * blueprint is no longer held. Null when it was never held.
   */
  private async holdRecord(at: EntityRef): Promise<Record_ | null> {
    const row = (await this.deps.db.query<{ held_at: Date; released_at: Date | null; released_by: string | null; released_to: string[] | null }>('SELECT held_at, released_at, released_by, released_to FROM entity_holds WHERE blueprint = $1 AND key = $2', [at.blueprint, at.key])).rows[0]
    if (!row) return null
    const entity = await this.deps.reader.get(at, { includeDeleted: true })
    const there = !!entity && (entity.state === 'active' || entity.state === 'missing')
    const hold = this.deps.held(at.blueprint)
    const decision: Decision = row.released_at ? 'approved' : there && hold ? 'pending' : 'expired'
    const kind = this.deps.blueprints.get(at.blueprint)?.title ?? at.blueprint
    const from = entity?.owner ?? null
    return {
      key: approvalKey('hold', entityId(at)),
      title: `Vet ${kind}: ${entity?.title ?? at.key}`,
      reason: [`A new ${kind}${from ? ` from ${from}` : ''} is seen only by ${hold ? `the audience "${hold.audience}"` : 'its vetters'} until someone releases it.`, 'Approving releases it to everyone its kind is open to.'],
      requester: from ?? '',
      approvers: decision === 'pending' ? await this.mayVet(at.blueprint) : [],
      on: there ? at : null,
      fields: {
        source: 'orrery',
        kind: 'held entry',
        decision,
        requested_by: from,
        requested_at: row.held_at.toISOString(),
        decided_by: row.released_by,
        decided_at: row.released_at?.toISOString() ?? null,
        decision_note: row.released_at ? `released to ${row.released_to?.length ? row.released_to.join(', ') : 'everyone it is open to'}` : null,
        approvals_needed: 1,
        approved_by: [],
        url: `${this.deps.publicUrl.replace(/\/+$/, '')}/entities/${encodeURIComponent(at.blueprint)}/${encodeURIComponent(at.key)}`,
      },
    }
  }

  /** The sign-in addresses of everyone enrolled who may release what is held on a blueprint. */
  private async mayVet(blueprint: string): Promise<string[]> {
    const named: string[] = []
    for (const person of this.deps.people()) if (mayRelease(person, await this.deps.viewOf(person), blueprint)) named.push(person.name)
    return named
  }

  /** The sign-in addresses of everyone enrolled who may decide a run that waits. */
  private async mayDecide(run: ActionRun): Promise<string[]> {
    const named: string[] = []
    for (const person of this.deps.people()) if (await this.deps.actions.mayDecide(person, await this.deps.viewOf(person), run)) named.push(person.name)
    return named
  }

  /** The record of a schedule; one removed while it waited expires, and one removed after its decision keeps it. */
  private async scheduleRecord(id: string, kind: string): Promise<Record_ | null> {
    const s = await this.deps.schedules.find(id)
    if (!s) {
      if (kind !== 'schedule.removed') return null
      const held = await this.deps.reader.get({ blueprint: this.current!.blueprint, key: approvalKey('schedule', id) })
      if (!held || held.fields.decision !== 'pending') return null
      return { key: held.key, title: held.title, requester: String(held.fields.requested_by ?? ''), approvers: [], on: null, fields: { decision: 'expired' } }
    }
    const action = this.deps.actions.get(s.action)
    const decision: Decision = s.state === 'awaiting' ? 'pending' : s.state === 'declined' ? 'declined' : 'approved'
    const minutes = s.load?.runnerSeconds === null || s.load?.runnerSeconds === undefined ? null : Math.round((s.load.runnerSeconds * s.load.perDay) / 60)
    return {
      key: approvalKey('schedule', id),
      title: `Schedule: ${s.title}`,
      reason: [`${action?.title ?? s.action}${s.targetTitle ? ` on ${s.targetTitle}` : ''}, ${s.when}`, s.load ? `${s.load.runs} runs each time` : null, minutes !== null ? `about ${minutes} runner-minutes a day` : null].filter((p): p is string => !!p),
      requester: s.owner,
      approvers: s.state === 'awaiting' ? this.deps.schedules.deciders(this.deps.people()) : [],
      on: s.target.entity ?? null,
      fields: {
        source: 'orrery',
        kind: 'schedule',
        decision,
        requested_by: s.owner,
        requested_at: s.createdAt,
        decided_by: s.decidedBy,
        decided_at: s.decidedAt,
        decision_note: s.state === 'declined' ? s.note : null,
        url: `${this.deps.publicUrl.replace(/\/+$/, '')}/actions/schedules`,
      },
    }
  }

  /**
   * How many records of the approvals blueprint wait for this person: pending,
   * and naming them among the approvers, of every system that writes there.
   * Read through their view, so a record they may not see is not counted.
   */
  /**
   * What waits for a person: a count, and with `rows` the newest of those
   * records, each with the row actions they may run on it, so a portal shows
   * and decides them without knowing any system's rules.
   */
  async waitingFor(identity: Identity, view: View, rows = 0): Promise<MyApprovals> {
    await this.load()
    const bp = this.current ? this.deps.blueprints.get(this.current.blueprint) : undefined
    if (!bp || !view.seesBlueprint(bp.id)) return { blueprint: null, waiting: 0 }
    const person = this.deps.person()
    const key = identity.kind === 'user' && person && bp.relations.approvers?.target === person.blueprint ? await this.personKey(identity.name) : null
    if (!person || !key) return { blueprint: bp.id, waiting: 0 }
    const filter = { and: [{ field: 'decision', op: 'eq' as const, value: 'pending' }, { relation: 'approvers', target: `${person.blueprint}:${key}` }] }
    if (view.refusedQuery(bp.id, filter)) return { blueprint: bp.id, waiting: 0 }
    // A record its system no longer holds is missing until it is let go: it waits for nobody.
    const { entities, total } = await this.deps.reader.list({ blueprint: bp.id, states: ['active'], filter, limit: rows, sort: '-updatedAt', view })
    if (!rows) return { blueprint: bp.id, waiting: total }
    return { blueprint: bp.id, waiting: total, rows: await this.rowsOf(identity, view, bp.id, entities) }
  }

  /** Each record with the row actions its reader may run on it, judged on that record as a run of it would be. */
  private async rowsOf(identity: Identity, view: View, blueprint: string, entities: readonly Entity[]): Promise<WaitingApproval[]> {
    const refs = entities.map((e) => ({ blueprint: e.blueprint, key: e.key }))
    const offered = refs.length ? (await this.deps.actions.listFor(identity, view)).filter((a) => a.canRun && actionTargets(a).includes(blueprint)) : []
    const open = await Promise.all(offered.map((a) => this.deps.actions.targets(identity, view, a, refs)))
    // A request that carries the person's own sign-in runs anything as them; one that does not (a portal reading for them) cannot.
    const signedIn = askingFor()?.toLowerCase() === identity.name.toLowerCase()
    return Promise.all(entities.map(async (e) => {
      const asApprover = !signedIn && offered.some((a) => isApprove(a)) && (await this.madeAsApprover(e.key))
      const asks = offered.some((a) => isApprove(a)) ? await this.deps.actions.approverAsks(e.key) : {}
      return {
        key: e.key,
        title: e.title,
        fields: e.fields,
        requester: e.relations.requester?.[0]?.key ?? null,
        updatedAt: e.updatedAt,
        actions: offered.flatMap((a, i) => {
          const on = open[i]!.get(entityId(e))
          if (!on) return []
          // An approve also asks what the run it decides asks of whoever approves it, so one card holds the values and the yes.
          const ownInputs = Object.entries(a.inputs).filter(([, def]) => def.value === undefined)
          const inputs = Object.fromEntries([...(isApprove(a) ? Object.entries(asks).filter(([name]) => !(name in a.inputs)) : []), ...ownInputs])
          const ownSignIn = !signedIn && (!!madeAsPerson(a) || (asApprover && isApprove(a)))
          return [{ id: a.id, title: a.title, description: a.description ?? '', approval: on.approval, inputs, ...(ownSignIn ? { ownSignIn: true as const } : {}) }]
        }),
      }
    }))
  }

  /** Whether approving this record starts something made as whoever approves it: a run, or a run of a set, called as a person. */
  private async madeAsApprover(key: string): Promise<boolean> {
    const of = approvalOf(key)
    const asPerson = (r: ActionRun) => { const a = this.deps.actions.get(r.action); return !!a && !!madeAsPerson(a) }
    if (of?.kind === 'run') { const rounds = await this.deps.actions.roundsOf(of.id); return !!rounds && asPerson(rounds.latest) }
    if (of?.kind === 'set') { const told = await this.deps.sets.told(of.id); return !!told && told.runs.some((r) => r.state === 'awaiting' && asPerson(r)) }
    return false
  }

  /** Writes a record as the hub, with the fields and relations its blueprint declares. False when the hub refused it. */
  private async write(bp: Blueprint, rec: Record_): Promise<boolean> {
    const fields = Object.fromEntries(Object.entries(rec.fields).filter(([name]) => name in bp.fields))
    if (bp.fields.reason && rec.reason) fields.reason = reasonText(rec.reason, bp.fields.reason.type === 'markdown')
    // The same reason part by part, for a reader that draws each part as its own: a line, an input, a block, or a plan.
    if (bp.fields.reason_parts?.type === 'array' && rec.reason) fields.reason_parts = rec.reason
    const relations: Record<string, string | string[] | null> = {}
    const person = this.deps.person()
    const target = (name: string) => bp.relations[name] && person && bp.relations[name]!.target === person.blueprint
    if (target('requester') && rec.requester) relations.requester = await this.personKey(rec.requester)
    if (target('approvers')) relations.approvers = (await Promise.all(rec.approvers.map((a) => this.personKey(a)))).filter((k): k is string => !!k)
    const on = rec.on
    const reaching = on ? Object.entries(bp.relations).filter(([name, def]) => name !== 'requester' && name !== 'approvers' && def.target === on.blueprint) : []
    if (on && reaching.length === 1) relations[reaching[0]![0]] = bp.relations[reaching[0]![0]]!.many ? [on.key] : on.key
    const source = this.deps.sources.get(APPROVALS_SOURCE)
    if (!source) return false
    const result = await this.written(() => this.deps.entities.write({ blueprint: bp.id, key: rec.key, title: rec.title, fields, relations }, { source, layer: 'pushed', mode: 'upsert', replace: false }), CLASH_TRIES)
    if (result.outcome === 'rejected') {
      this.deps.log.warn('approval record refused', { key: rec.key, errors: result.errors })
      return false
    }
    return true
  }

  /**
   * A record written again when another hub wrote it new at the same moment:
   * a clash means the other hub's row is committed, so the next try finds it
   * and changes it. Two hubs walking the same records clash on each new one,
   * so the tries are counted by record, never by pass.
   */
  private async written<T>(write: () => Promise<T>, left: number): Promise<T> {
    try {
      return await write()
    } catch (error) {
      if (left > 0 && isDuplicate(error)) return this.written(write, left - 1)
      throw error
    }
  }

  /** The key of a person's record, by their sign-in address: the key itself, or the record whose address field holds it. */
  private async personKey(email: string): Promise<string | null> {
    // The same person access finds, so an address kept in a list of several names its person here too.
    return (await this.deps.personOf(email))?.key ?? null
  }

}
