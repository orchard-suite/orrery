// A fold: every entity of one blueprint becomes an entity of another, and the
// first blueprint goes. It moves entities and what names them, and never the
// model: `into` already holds every field and relation of `from`, made by the
// ordinary saves, so who sees a value is decided where every rule is.
//
// `plan` works out what a fold does and why it cannot be done, and `apply`
// does it in one transaction, from the plan read inside it. A key that changes
// is kept as a former key of the entity it became (`refOf` in
// `blueprints.ts`), and the blueprint's id as a former id of `into`.
//
// A merge is the same move for two entities of one blueprint that are one
// thing: one goes, the other keeps its key and takes what it lacked, and the
// key that went answers for it. `carry` is the one place an entity's values,
// links, history, and everything kept by entity go from one key to another,
// for a fold and a merge alike.

import type { ActionsLayout, FoldPlan, FoldRequest, GridClause, MergePlan, MergeRequest, QuerySpec, ScheduleTarget } from '../shared/api.ts'
import { type AccessGrant, type Action, type BlueprintInput, type BlueprintOrigin, type EntityRef, type Filter, type FoldMark, isDerived } from '../shared/model.ts'
import { type AccessPolicy, actionGrantLists, blueprintGrants, EMPTY_POLICY, normalizePolicy, type PolicyState, policyGrants } from '../shared/policy.ts'
import { record } from './activity.ts'
import { type Blueprints, renamedIds, retargeted } from './blueprints.ts'
import type { Db, Queryable } from './db.ts'
import type { Queue } from './derive.ts'
import type { Logger } from './log.ts'
import type { Reader } from './read.ts'
import { equal } from './values.ts'

/** A fold or a merge that cannot be done as asked: every reason, each saying what to change. */
export class FoldRefused extends Error {
  readonly plan: FoldPlan | MergePlan
  constructor(plan: FoldPlan | MergePlan) {
    super(plan.problems.join('\n'))
    this.plan = plan
  }
}

interface FoldDeps {
  db: Db
  blueprints: Blueprints
  reader: Pick<Reader, 'matching'>
  /** A merge moves no model, so nothing derives its entities again but what it queues itself. */
  queue: Pick<Queue, 'enqueue' | 'enqueueReaders'>
  log: Logger
}

/** What a key may be, as an entity write holds it. */
const KEY = /^[^:\s][^\n\r\t\0]*$/

/** The most of a list a plan names. */
const NAMED = 50

interface Stored {
  blueprints: { id: string; spec: BlueprintInput; origin: BlueprintOrigin }[]
  actions: { id: string; spec: Action }[]
  scorecards: { id: string; spec: { blueprint?: string; blueprints?: Record<string, { where?: Filter }>; where?: Filter } }[]
  queries: { id: string; spec: QuerySpec; home: string | null }[]
  schedules: { id: string; target: ScheduleTarget; hits: EntityRef[] }[]
  rules: { id: string; blueprint: string; target: string }[]
  alertRules: { id: string; blueprint: string }[]
}

/** One entity that goes from a key to another: `merged` where the key it goes to names an entity already there. */
interface Carried {
  old: string
  now: string
  merged: boolean
}

/** What the fold moves, read inside the transaction that moves it. */
interface Worked {
  plan: FoldPlan
  keys: Carried[]
  stored: Stored
  /** The relations of `from` that hold one target. */
  toOne: string[]
}

export class Folds {
  private readonly deps: FoldDeps
  constructor(deps: FoldDeps) {
    this.deps = deps
  }

  /** What the fold would do, and every reason it cannot be done. Nothing moves. */
  async plan(req: FoldRequest): Promise<FoldPlan> {
    const marked = await this.marked(req)
    return (await this.deps.db.tx((client) => this.work(client, req, marked))).plan
  }

  /**
   * Does the fold, whole or not at all. The caller reads again whatever it
   * keeps of rules, scorecards, alert rules, sources, and actions, and says
   * the model moved.
   */
  async apply(req: FoldRequest, actor: string): Promise<FoldPlan> {
    const marked = await this.marked(req)
    const { db, blueprints, log } = this.deps
    const done = await db.tx(async (client) => {
      // Two folds, or a fold and a save of either blueprint, never run side by side.
      await client.query('SELECT id FROM blueprints WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE', [[req.from, req.into]])
      const worked = await this.work(client, req, marked)
      if (worked.plan.problems.length) throw new FoldRefused(worked.plan)
      await this.move(client, req, worked)
      const { plan } = worked
      await record(client, 'blueprint.changed', { blueprint: req.into }, null, actor, {
        foldedFrom: req.from,
        moved: plan.moved,
        merged: plan.merged.slice(0, NAMED),
        rekeyed: plan.rekeyed,
        ...(req.mark ? { mark: req.mark } : {}),
        narrowed: plan.narrowed,
      })
      return worked
    })
    await blueprints.load()
    const touched = [req.into, ...new Set(done.plan.retargeted.map((r) => r.slice(0, r.indexOf('.'))))]
    await blueprints.onChanged(touched)
    log.info('blueprint folded', { from: req.from, into: req.into, actor, moved: done.plan.moved, merged: done.plan.merged.length, rekeyed: done.plan.rekeyed, narrowed: done.plan.narrowed.length, opens: done.plan.opens })
    return done.plan
  }

  /** What the merge would do, and every reason it cannot be done. Nothing moves. */
  async mergePlan(req: MergeRequest): Promise<MergePlan> {
    return this.deps.db.tx((client) => this.mergeWork(client, req))
  }

  /**
   * Does the merge, whole or not at all. Nothing of the model moves, so it
   * queues what is derived again itself: the entity kept, and every row that
   * read either of the two. A stored row that names the entity that went is
   * worked out again before it is shown, so no list answers with an id that
   * is gone. The caller says which entities moved.
   */
  async merge(req: MergeRequest, actor: string): Promise<MergePlan> {
    const { db, blueprints, queue, log } = this.deps
    const plan = await db.tx(async (client) => {
      // A merge never runs beside a fold or a save of its blueprint, or beside another merge of it.
      await client.query('SELECT id FROM blueprints WHERE id = $1 FOR UPDATE', [req.blueprint])
      const plan = await this.mergeWork(client, req)
      if (plan.problems.length) throw new FoldRefused(plan)
      const id = req.blueprint
      const bp = blueprints.get(id)!
      const gone = plan.merged.map((m) => ({ blueprint: id, key: m.from }))
      const kept = plan.merged.map((m) => ({ blueprint: id, key: m.into }))
      // What the entity that goes pointed at is pointed at by another from then on.
      const ends = await client.query<{ blueprint: string; key: string }>(
        `SELECT DISTINCT target_blueprint AS blueprint, target_key AS key FROM relations WHERE blueprint = $1 AND key = ANY($2::text[])`,
        [id, gone.map((r) => r.key)],
      )
      await queue.enqueueReaders(client, [...gone, ...kept])
      await client.query(`UPDATE derived d SET derived_at = to_timestamp(0), fingerprint = NULL FROM unnest($1::text[]) AS g(id) WHERE d.reads @> ARRAY[g.id]`, [gone.map((r) => `${r.blueprint}:${r.key}`)])
      await this.keyed(client, plan.merged.map((m) => ({ old: m.from, now: m.into, merged: true })))
      const toOne = Object.entries(bp.relations).filter(([, def]) => !def.many).map(([name]) => name)
      await this.carry(client, id, id, toOne, undefined, false)
      await this.renamed(client, id, new Map(plan.merged.map((m) => [m.from, m.into])))
      await queue.enqueue(client, [...kept, ...ends.rows.filter((r) => !(r.blueprint === id && gone.some((g) => g.key === r.key)))])
      const stands = new Map(plan.stands.map((s) => [s.key, s]))
      for (const m of plan.merged) {
        const stood = stands.get(m.into)
        await record(client, 'entity.merged', { blueprint: id, key: m.into }, 'ui', actor, { from: m.from, ...(stood ? { stands: { fields: stood.fields, relations: stood.relations } } : {}) })
      }
      return plan
    })
    // The keys that went answer for the entities kept from here on.
    await blueprints.load()
    log.info('entities merged', { blueprint: req.blueprint, actor, merged: plan.merged.length, pointed: plan.pointed, dropped: plan.dropped })
    return plan
  }

  private async mergeWork(q: Queryable, req: MergeRequest): Promise<MergePlan> {
    const { blueprints } = this.deps
    const problems: string[] = []
    const plan: MergePlan = { blueprint: req.blueprint, problems, merged: [], stands: [], pointed: 0, dropped: 0, between: [], rules: [] }
    const bp = blueprints.get(req.blueprint)
    if (!bp || bp.id !== req.blueprint) {
      problems.push(`There is no blueprint "${req.blueprint}"`)
      return plan
    }
    if (bp.origin.kind === 'hub') problems.push("The hub's own entities are never merged")
    // What decides access never follows a merge by itself, as it never follows a fold.
    const person = (await q.query<{ blueprint: string | null }>(`SELECT value->>'blueprint' AS blueprint FROM settings WHERE key = 'access.person'`)).rows[0]?.blueprint
    if (person && blueprints.resolve(person) === bp.id) problems.push(`"${bp.id}" is the blueprint a signed-in person is: two of its entities are never merged`)
    const policy = await this.policy(q)
    for (const hold of policy.holds) if (blueprints.resolve(hold.blueprint) === bp.id) problems.push(`"${bp.id}" is held for vetting in the access policy: take the hold off first`)
    const open = await q.query<{ run_id: string }>('SELECT DISTINCT run_id FROM run_seen WHERE $1 = ANY(blueprints) LIMIT 5', [bp.id])
    if (open.rows.length) problems.push(`A run that writes "${bp.id}" is under way (${open.rows.map((r) => r.run_id).join(', ')}): merge once it has committed`)

    const pairs = Object.entries(req.keys).map(([from, into]) => ({ from, into }))
    if (!pairs.length) problems.push('Name at least one entity that goes, and the entity it is one thing with')
    const named = [...new Set(pairs.flatMap((p) => [p.from, p.into]))]
    const held = (await q.query<{ key: string; state: string; title: string | null }>('SELECT key, state, title FROM entities WHERE blueprint = $1 AND key = ANY($2::text[]) ORDER BY key FOR UPDATE', [bp.id, named])).rows
    const states = new Map(held.map((r) => [r.key, r.state]))
    const goes = new Set(pairs.map((p) => p.from))
    const taken = new Map<string, string>()
    for (const p of pairs) {
      if (p.from === p.into) problems.push(`"${p.from}" is named as one thing with itself`)
      for (const key of new Set([p.from, p.into])) {
        if (!states.has(key)) problems.push(`"${bp.id}" has no entity "${key}"`)
        else if (states.get(key) === 'deleted') problems.push(`"${key}" is deleted: restore it, or let it be purged, first`)
      }
      if (goes.has(p.into)) problems.push(`"${p.into}" both goes and is kept: merge one pair, then the next`)
      const other = taken.get(p.into)
      if (other !== undefined) problems.push(`"${other}" and "${p.from}" would both become "${p.into}": merge one, then the other`)
      taken.set(p.into, p.from)
    }
    plan.merged = pairs
    if (problems.length) return plan
    plan.rules = await this.rulesNaming(q, policy, person ? blueprints.resolve(person) : undefined, bp.id, held.flatMap((r) => [r.key, r.title ?? '', ...blueprints.keysBeforeOf({ blueprint: bp.id, key: r.key })]))

    const from = pairs.map((p) => p.from)
    const into = pairs.map((p) => p.into)
    const fields = await q.query<{ key: string; fields: string[] }>(
      `SELECT i.key, array_agg(DISTINCT f.name ORDER BY f.name) AS fields
       FROM unnest($2::text[], $3::text[]) AS m(old_key, new_key)
       JOIN entities o ON o.blueprint = $1 AND o.key = m.old_key
       JOIN entities i ON i.blueprint = $1 AND i.key = m.new_key
       CROSS JOIN LATERAL (
         SELECT jsonb_object_keys(o.ui) AS name UNION SELECT jsonb_object_keys(o.pushed) UNION SELECT jsonb_object_keys(o.override) UNION SELECT jsonb_object_keys(o.git)
       ) f
       WHERE i.ui ? f.name OR i.pushed ? f.name OR i.override ? f.name OR i.git ? f.name
       GROUP BY i.key`,
      [bp.id, from, into],
    )
    const toOne = Object.entries(bp.relations).filter(([, def]) => !def.many).map(([name]) => name)
    const links = await q.query<{ key: string; relations: string[] }>(
      `SELECT m.new_key AS key, array_agg(DISTINCT r.relation ORDER BY r.relation) AS relations
       FROM unnest($2::text[], $3::text[]) AS m(old_key, new_key)
       JOIN relations r ON r.blueprint = $1 AND r.key = m.old_key AND r.relation = ANY($4::text[]) AND NOT (r.target_blueprint = $1 AND r.target_key = m.new_key)
       WHERE EXISTS (SELECT 1 FROM relations d WHERE d.blueprint = $1 AND d.key = m.new_key AND d.relation = r.relation AND NOT (d.target_blueprint = $1 AND d.target_key = m.old_key))
       GROUP BY m.new_key`,
      [bp.id, from, into, toOne],
    )
    const stands = new Map<string, { key: string; fields: string[]; relations: string[] }>()
    const stood = (key: string) => stands.get(key) ?? stands.set(key, { key, fields: [], relations: [] }).get(key)!
    for (const row of fields.rows) stood(row.key).fields = row.fields
    for (const row of links.rows) stood(row.key).relations = row.relations
    plan.stands = [...stands.values()].sort((a, b) => a.key.localeCompare(b.key))
    const counted = await q.query<{ pointed: string; dropped: string; between: string[] | null }>(
      `WITH m AS (SELECT * FROM unnest($2::text[], $3::text[]) AS m(old_key, new_key)),
            between AS (SELECT r.relation FROM m JOIN relations r ON r.blueprint = $1 AND r.target_blueprint = $1
                          AND ((r.key = m.old_key AND r.target_key = m.new_key) OR (r.key = m.new_key AND r.target_key = m.old_key)))
       SELECT (SELECT count(*) FROM m JOIN relations r ON r.target_blueprint = $1 AND r.target_key = m.old_key
               WHERE NOT (r.blueprint = $1 AND r.key = m.new_key)) AS pointed,
              (SELECT count(*) FROM between) AS dropped,
              (SELECT array_agg(DISTINCT relation ORDER BY relation) FROM between) AS between`,
      [bp.id, from, into],
    )
    plan.pointed = Number(counted.rows[0]!.pointed)
    plan.dropped = Number(counted.rows[0]!.dropped)
    plan.between = counted.rows[0]!.between ?? []
    return plan
  }

  /** The access policy as the hub stores it: what it says, without the source that declares it. */
  private async policy(q: Queryable): Promise<AccessPolicy> {
    const held = (await q.query<{ value: PolicyState }>(`SELECT value FROM settings WHERE key = 'access.policy'`)).rows[0]?.value
    return held?.policy ? normalizePolicy(held.policy) : EMPTY_POLICY
  }

  /**
   * The access rules that read an entity at the end of a path and name one of
   * these: a key, a title, or a key one had before. A rule reads the values
   * as `valuesFor` in `visibility.ts` does, so what is found here is what a
   * merge moves the reach of. A path known to end on another blueprint names
   * something else by the same word, and is left out.
   */
  private async rulesNaming(q: Queryable, policy: AccessPolicy, person: string | undefined, blueprint: string, names: string[]): Promise<{ path: string; value: string }[]> {
    const wanted = new Set(names.map((n) => n.toLowerCase()).filter(Boolean))
    const actions = (await q.query<{ spec: Action }>('SELECT spec FROM actions')).rows
    const grants: AccessGrant[] = [...this.deps.blueprints.list().flatMap((b) => blueprintGrants(b)), ...actions.flatMap((a) => actionGrantLists(a.spec.access)), ...policyGrants(policy)]
    const found = new Map<string, { path: string; value: string }>()
    for (const g of grants) {
      if (!g.path || g.field) continue
      const end = person ? this.deps.blueprints.grantPathEnd(person, g.path) : undefined
      if (end !== undefined && end !== blueprint) continue
      for (const value of g.values) if (wanted.has(value.toLowerCase())) found.set(`${g.path}\u0000${value.toLowerCase()}`, { path: g.path, value })
    }
    return [...found.values()].sort((a, b) => a.path.localeCompare(b.path) || a.value.localeCompare(b.value))
  }

  /**
   * What names one entity by its id outside the tables kept by entity: an
   * action's home, a saved query's, a section of the shared layout that is
   * a home, and what a schedule runs on. A key that went answers for the
   * entity kept wherever it is read, so these are moved only to keep what is
   * stored saying what is shown.
   */
  private async renamed(c: Queryable, blueprint: string, now: Map<string, string>): Promise<void> {
    const { blueprints } = this.deps
    const ref = (r: EntityRef): EntityRef => (blueprints.resolve(r.blueprint) === blueprint && now.has(r.key) ? { blueprint, key: now.get(r.key)! } : r)
    const id = (text: string): string => {
      const at = text.indexOf(':')
      if (at <= 0 || blueprints.resolve(text.slice(0, at)) !== blueprint) return text
      const to = now.get(text.slice(at + 1))
      return to === undefined ? text : `${blueprint}:${to}`
    }
    for (const a of (await c.query<{ id: string; spec: Action }>('SELECT id, spec FROM actions ORDER BY id')).rows) {
      if (!a.spec.home || id(a.spec.home) === a.spec.home) continue
      await c.query('UPDATE actions SET spec = $2, updated_at = now() WHERE id = $1', [a.id, JSON.stringify({ ...a.spec, home: id(a.spec.home) })])
    }
    for (const query of (await c.query<{ id: string; home: string }>('SELECT id, home FROM saved_queries WHERE home IS NOT NULL ORDER BY id')).rows) {
      if (id(query.home) !== query.home) await c.query('UPDATE saved_queries SET home = $2 WHERE id = $1', [query.id, id(query.home)])
    }
    for (const s of (await c.query<Stored['schedules'][number]>('SELECT id, target, hits FROM action_schedules ORDER BY id')).rows) {
      const target: ScheduleTarget = { ...s.target }
      if (target.entity) target.entity = ref(target.entity)
      if (target.entities) target.entities = target.entities.map(ref)
      if (target.matching?.except) target.matching = { ...target.matching, except: target.matching.except.map(ref) }
      const hits = (s.hits ?? []).map(ref)
      if (!equal(target, s.target) || !equal(hits, s.hits ?? [])) await c.query('UPDATE action_schedules SET target = $2, hits = $3 WHERE id = $1', [s.id, JSON.stringify(target), JSON.stringify(hits)])
    }
    const laid = (await c.query<{ value: ActionsLayout }>(`SELECT value FROM settings WHERE key = 'actions.layout'`)).rows[0]?.value
    if (laid) {
      const next: ActionsLayout = { order: [...new Set((laid.order ?? []).map(id))], closed: [...new Set((laid.closed ?? []).map(id))] }
      if (!equal(next, laid)) await c.query(`UPDATE settings SET value = $1 WHERE key = 'actions.layout'`, [JSON.stringify(next)])
    }
  }

  /**
   * Which entities hold the mark, read as every list reads a filter: the
   * keys of `from` that do, and the keys of `into` that do. Null with no
   * mark, or where a blueprint or the field is not there to read.
   */
  private async marked(req: FoldRequest): Promise<{ from: Set<string>; into: Set<string> } | null> {
    const { blueprints, reader } = this.deps
    if (!req.mark) return null
    const from = blueprints.get(req.from)
    const into = blueprints.get(req.into)
    if (!from || !into || from.id !== req.from || into.id !== req.into || from.id === into.id) return null
    if (!from.fields[req.mark.field] || !into.fields[req.mark.field]) return null
    const leaf: Filter = { field: req.mark.field, op: 'eq', value: req.mark.value }
    const [a, b] = await Promise.all([reader.matching(from.id, leaf), reader.matching(into.id, leaf)])
    return { from: new Set(a.map((r) => r.key)), into: new Set(b.map((r) => r.key)) }
  }

  private async work(q: Queryable, req: FoldRequest, marked: { from: Set<string>; into: Set<string> } | null): Promise<Worked> {
    const { blueprints } = this.deps
    const problems: string[] = []
    const plan: FoldPlan = { from: req.from, into: req.into, problems, moved: 0, merged: [], rekeyed: 0, stands: [], retargeted: [], narrowed: [], rules: [], left: [], opens: false }
    const none: Worked = { plan, keys: [], stored: { blueprints: [], actions: [], scorecards: [], queries: [], schedules: [], rules: [], alertRules: [] }, toOne: [] }
    const from = blueprints.get(req.from)
    const into = blueprints.get(req.into)
    if (!from || from.id !== req.from) problems.push(`There is no blueprint "${req.from}"`)
    if (!into || into.id !== req.into) problems.push(`There is no blueprint "${req.into}"`)
    if (!from || !into || problems.length) return none
    if (from.id === into.id) {
      problems.push('A blueprint cannot be folded into itself')
      return none
    }
    if (from.origin.kind === 'hub' || into.origin.kind === 'hub') problems.push("The hub's own blueprints are never folded")
    if (from.origin.kind === 'git') problems.push(`"${from.id}" is defined in git (${from.origin.file}): take it out there first, so the next pull does not make it again`)

    // The model: `into` holds every field and relation of `from`, the same kind of thing.
    for (const [name, def] of Object.entries(from.fields)) {
      const there = into.fields[name]
      if (!there) problems.push(into.relations[name] ? `"${from.id}" has a field "${name}" and "${into.id}" has a relation of that name: rename one, or take the field off "${from.id}"` : `"${into.id}" has no field "${name}": add it there, or take it off "${from.id}"`)
      else if (there.type !== def.type) problems.push(`The field "${name}" is ${def.type} on "${from.id}" and ${there.type} on "${into.id}": make them the same`)
      else if (isDerived(there) !== isDerived(def)) problems.push(`The field "${name}" is worked out by the hub on one of the two blueprints and stored on the other: make them the same`)
    }
    for (const [name, def] of Object.entries(from.relations)) {
      const there = into.relations[name]
      const target = def.target === from.id ? into.id : def.target
      if (!there) problems.push(into.fields[name] ? `"${from.id}" has a relation "${name}" and "${into.id}" has a field of that name: rename one, or take the relation off "${from.id}"` : `"${into.id}" has no relation "${name}": add it there, or take it off "${from.id}"`)
      else if (there.target !== target) problems.push(`The relation "${name}" points at "${def.target}" on "${from.id}" and at "${there.target}" on "${into.id}": make them the same`)
      else if (!!there.many !== !!def.many) problems.push(`The relation "${name}" holds many on one of the two blueprints and one on the other: make them the same`)
    }

    // What decides access never follows a fold by itself: an admin moves it by hand, where its reach is shown.
    const person = (await q.query<{ blueprint: string | null }>(`SELECT value->>'blueprint' AS blueprint FROM settings WHERE key = 'access.person'`)).rows[0]?.blueprint
    if (person && blueprints.resolve(person) === from.id) problems.push(`"${from.id}" is the blueprint a signed-in person is: it is never folded`)
    const policy = await this.policy(q)
    for (const rule of policy.edits) if (rule.blueprints.some((b) => !b.includes('*') && blueprints.resolve(b) === from.id)) problems.push(`An edit rule of the access policy names "${from.id}": it would open every entity of "${into.id}". Take "${from.id}" out of it first`)
    for (const hold of policy.holds) if (blueprints.resolve(hold.blueprint) === from.id) problems.push(`"${from.id}" is held for vetting in the access policy: take the hold off first`)
    const open = await q.query<{ run_id: string }>('SELECT DISTINCT run_id FROM run_seen WHERE $1 = ANY(blueprints) LIMIT 5', [from.id])
    if (open.rows.length) problems.push(`A run that writes "${from.id}" is under way (${open.rows.map((r) => r.run_id).join(', ')}): fold once it has committed`)

    // The entities, and the key each has from then on.
    const mine = (await q.query<{ key: string; state: string }>('SELECT key, state FROM entities WHERE blueprint = $1 ORDER BY key', [from.id])).rows
    const asked = req.keys ?? {}
    const held = new Set(mine.map((e) => e.key))
    for (const key of Object.keys(asked)) if (!held.has(key)) problems.push(`"${from.id}" has no entity "${key}" to give another key`)
    const wanted = mine.map((e) => ({ old: e.key, now: asked[e.key] ?? e.key, state: e.state }))
    const theirs = new Map((await q.query<{ key: string; state: string }>('SELECT key, state FROM entities WHERE blueprint = $1 AND key = ANY($2::text[])', [into.id, [...new Set(wanted.flatMap((w) => [w.old, w.now]))]])).rows.map((r) => [r.key, r.state]))
    const taken = new Map<string, string>()
    const keys: Worked['keys'] = []
    for (const w of wanted) {
      if (!KEY.test(w.now)) {
        problems.push(`"${w.now}" is no key: a key is not empty, holds no line break, and starts with neither a colon nor a space`)
        continue
      }
      const other = taken.get(w.now)
      if (other !== undefined) {
        problems.push(`"${other}" and "${w.old}" would both become "${w.now}"`)
        continue
      }
      taken.set(w.now, w.old)
      const merged = theirs.has(w.now)
      if (merged && !(w.old in asked)) problems.push(`"${into.id}" already holds an entity "${w.now}": name it in keys to say the two are one thing, or give "${w.old}" another key`)
      if (merged && (w.state === 'deleted' || theirs.get(w.now) === 'deleted')) problems.push(`"${w.old}" or the "${w.now}" it would be one thing with is deleted: restore it, or let it be purged, first`)
      keys.push({ old: w.old, now: w.now, merged })
    }
    // A key that changed answers for the entity it became, so it may name no other entity from then on.
    const becomes = new Set(keys.map((k) => k.now))
    for (const k of keys) {
      if (k.old === k.now) continue
      if (theirs.has(k.old)) problems.push(`"${k.old}" changes its key, and "${into.id}" holds another entity "${k.old}": the old key could not answer for both`)
      else if (becomes.has(k.old)) problems.push(`"${k.old}" changes its key, and another entity would take "${k.old}": the old key could not answer for both`)
    }
    const former = (await q.query<{ blueprint: string; key: string; became: string }>('SELECT blueprint, key, became FROM entity_formerly WHERE blueprint = ANY($1::text[])', [[from.id, into.id]])).rows
    const formerOfInto = new Map(former.filter((f) => f.blueprint === into.id).map((f) => [f.key, f.became]))
    for (const k of keys) if (!k.merged && formerOfInto.has(k.now)) problems.push(`"${k.now}" is a key "${into.id}" knew "${formerOfInto.get(k.now)}" by before: give "${k.old}" another key`)
    for (const f of former.filter((x) => x.blueprint === from.id)) {
      if (formerOfInto.has(f.key) || theirs.has(f.key) || becomes.has(f.key)) problems.push(`"${f.key}" is a former key of "${from.id}", and "${into.id}" has that key in use: the old key could not answer for both`)
    }
    plan.merged = keys.filter((k) => k.merged).map((k) => ({ from: k.old, into: k.now }))
    plan.moved = keys.length - plan.merged.length
    plan.rekeyed = keys.filter((k) => k.old !== k.now).length

    // What stands on a merged entity where both held a value.
    if (plan.merged.length) {
      const both = await q.query<{ key: string; fields: string[] }>(
        `SELECT i.key, array_agg(DISTINCT f.name ORDER BY f.name) AS fields
         FROM unnest($3::text[], $4::text[]) AS m(old_key, new_key)
         JOIN entities o ON o.blueprint = $1 AND o.key = m.old_key
         JOIN entities i ON i.blueprint = $2 AND i.key = m.new_key
         CROSS JOIN LATERAL (
           SELECT jsonb_object_keys(o.ui) AS name UNION SELECT jsonb_object_keys(o.pushed) UNION SELECT jsonb_object_keys(o.override) UNION SELECT jsonb_object_keys(o.git)
         ) f
         WHERE (i.ui ? f.name OR i.pushed ? f.name OR i.override ? f.name OR i.git ? f.name) AND f.name <> $5
         GROUP BY i.key ORDER BY i.key LIMIT ${NAMED}`,
        [from.id, into.id, plan.merged.map((m) => m.from), plan.merged.map((m) => m.into), req.mark?.field ?? ''],
      )
      plan.stands = both.rows
    }

    // What named `from`.
    const stored: Stored = {
      blueprints: (await q.query<{ id: string; spec: BlueprintInput; origin: BlueprintOrigin }>('SELECT id, spec, origin FROM blueprints ORDER BY id')).rows,
      actions: (await q.query<{ id: string; spec: Action }>('SELECT id, spec FROM actions ORDER BY id')).rows,
      scorecards: (await q.query<Stored['scorecards'][number]>('SELECT id, spec FROM scorecards ORDER BY id')).rows,
      queries: (await q.query<Stored['queries'][number]>('SELECT id, spec, home FROM saved_queries ORDER BY id')).rows,
      schedules: (await q.query<Stored['schedules'][number]>('SELECT id, target, hits FROM action_schedules ORDER BY id')).rows,
      rules: (await q.query<Stored['rules'][number]>('SELECT id, blueprint, target FROM relation_rules ORDER BY id')).rows,
      alertRules: (await q.query<Stored['alertRules'][number]>('SELECT id, blueprint FROM alert_rules ORDER BY id')).rows,
    }
    const is = (id: string | undefined): boolean => id !== undefined && blueprints.resolve(id) === from.id
    const list = (b: string | string[] | undefined): string[] => (b === undefined ? [] : Array.isArray(b) ? b : [b])
    for (const row of stored.blueprints) {
      if (row.id === from.id) continue
      for (const [name, rel] of Object.entries(row.spec.relations ?? {})) if (rel.target === from.id) plan.retargeted.push(`${row.id}.${name}`)
    }
    for (const a of stored.actions) {
      const on = list(a.spec.blueprint)
      if (on.some(is)) {
        if (on.some((b) => blueprints.resolve(b) === into.id)) problems.push(`The action "${a.id}" runs on both "${from.id}" and "${into.id}": take one of them off it first`)
        else plan.narrowed.push(`action ${a.id}`)
      }
      for (const [name, input] of Object.entries(a.spec.inputs ?? {})) {
        const picks = list(input.blueprint)
        if (!picks.some(is)) continue
        if (picks.some((b) => blueprints.resolve(b) === into.id)) problems.push(`The input "${name}" of the action "${a.id}" picks from both "${from.id}" and "${into.id}": take one of them off it first`)
        else plan.narrowed.push(`input ${a.id}.${name}`)
      }
    }
    for (const s of stored.scorecards) {
      if (is(s.spec.blueprint)) plan.narrowed.push(`scorecard ${s.id}`)
      const parts = Object.keys(s.spec.blueprints ?? {})
      if (parts.some(is)) {
        if (parts.some((b) => blueprints.resolve(b) === into.id)) problems.push(`The scorecard "${s.id}" scores both "${from.id}" and "${into.id}": take one of them off it first`)
        else plan.narrowed.push(`scorecard ${s.id}`)
      }
    }
    for (const query of stored.queries) if (query.spec.sources?.some((s) => is(s.blueprint))) plan.narrowed.push(`query ${query.id}`)
    for (const s of stored.schedules) if (is(s.target.matching?.blueprint)) plan.narrowed.push(`schedule ${s.id}`)
    // Whoever reads the kind by its id from outside the hub asks for every entity of it too, and nothing here can see them.
    for (const id of [from.id, ...(from.formerly ?? [])]) plan.narrowed.push(`reads of ${id}`)
    plan.rules = [...stored.rules.filter((r) => is(r.blueprint) || is(r.target)).map((r) => r.id), ...stored.alertRules.filter((r) => is(r.blueprint)).map((r) => r.id)]

    // The mark keeps each of those reading exactly what it read.
    const others = Number((await q.query<{ n: string }>('SELECT count(*) AS n FROM entities WHERE blueprint = $1', [into.id])).rows[0]!.n) - plan.merged.length
    if (req.mark) {
      const def = into.fields[req.mark.field]
      if (!def || !from.fields[req.mark.field]) problems.push(`The mark's field "${req.mark.field}" is a field of both blueprints: add it, and set it on every entity of "${from.id}"`)
      else if (isDerived(def) || isDerived(from.fields[req.mark.field]!)) problems.push(`The mark's field "${req.mark.field}" is worked out by the hub: a mark is a stored value`)
      else if (marked) {
        const unmarked = mine.filter((e) => !marked.from.has(e.key)).map((e) => e.key)
        if (unmarked.length) problems.push(`${unmarked.length} of "${from.id}" do not hold "${req.mark.value}" in "${req.mark.field}" (${unmarked.slice(0, 5).join(', ')}): set it on every one`)
        // A value a field's default gives is the blueprint's, and goes with it.
        const lent = (await q.query<{ key: string }>('SELECT key FROM entities WHERE blueprint = $1 AND NOT (ui ? $2 OR pushed ? $2 OR override ? $2 OR git ? $2) ORDER BY key', [from.id, req.mark.field])).rows.map((r) => r.key).filter((key) => marked.from.has(key))
        if (lent.length) problems.push(`${lent.length} of "${from.id}" hold "${req.mark.value}" in "${req.mark.field}" only as the field's default (${lent.slice(0, 5).join(', ')}): set it on each`)
        const destinations = new Set(plan.merged.map((m) => m.into))
        const strays = [...marked.into].filter((key) => !destinations.has(key))
        if (strays.length) problems.push(`${strays.length} of "${into.id}" already hold "${req.mark.value}" in "${req.mark.field}" (${strays.slice(0, 5).join(', ')}): the mark must tell the folded entities from the rest`)
      }
    } else if (plan.narrowed.length && others > 0) {
      problems.push(`${plan.narrowed.length} things ask for every entity of "${from.id}" (${plan.narrowed.slice(0, 8).join(', ')}), and "${into.id}" holds ${others} other entities: give the fold a mark, a field and the value only the folded entities hold, so each still reads what it read`)
    }

    if (from.access && !equal(from.access, into.access)) plan.left.push('its access rule')
    plan.opens = !!from.access && !equal(from.access, into.access)
    if (from.timeline) plan.left.push('its timeline rule')
    if (from.status) plan.left.push('its status')
    if (from.ground) plan.left.push('its ground')
    if (from.map) plan.left.push('its map')
    if (from.lifecycle) plan.left.push('its lifecycle')
    if (from.description) plan.left.push('its description')
    plan.left.push('its grid layout, its place in the catalog, and its icon')
    const toOne = Object.entries(from.relations).filter(([, def]) => !def.many).map(([name]) => name)
    return { plan, keys, stored, toOne }
  }

  private async move(c: Queryable, req: FoldRequest, worked: Worked): Promise<void> {
    const { blueprints } = this.deps
    const { from, into, mark } = req
    const { keys, stored, toOne } = worked
    const is = (id: string | undefined): boolean => id !== undefined && blueprints.resolve(id) === from
    const now = new Map(keys.map((k) => [k.old, k.now]))
    const ref = (r: EntityRef): EntityRef => (is(r.blueprint) ? { blueprint: into, key: now.get(r.key) ?? r.key } : r)
    const id = (text: string): string => {
      const at = text.indexOf(':')
      if (at <= 0 || !is(text.slice(0, at))) return text
      const key = text.slice(at + 1)
      return `${into}:${now.get(key) ?? key}`
    }

    await this.keyed(c, keys)
    await this.carry(c, from, into, toOne, mark, true)

    // The model: `from` goes, `into` is known by its id, and whatever pointed at it points at `into`.
    const leaf: Filter | null = mark ? { field: mark.field, op: 'eq', value: mark.value } : null
    const narrow = (where: Filter | undefined): Filter | undefined => (leaf ? (where ? { and: [where, leaf] } : leaf) : where)
    for (const row of stored.blueprints) {
      if (row.id === from) continue
      const spec: BlueprintInput = JSON.parse(renamedIds(JSON.stringify(retargeted({ ...row.spec, id: row.id }, from, into)), from, into)) as BlueprintInput
      if (row.id === into) {
        const gone = blueprints.get(from)
        spec.formerly = [...new Set([...(spec.formerly ?? []), from, ...(gone?.formerly ?? [])])]
        // Each id the folded kind answered to names the entities that hold the mark, and what an earlier fold marked.
        const folded = Object.fromEntries([from, ...(gone?.formerly ?? [])].map((id) => [id, [...(gone?.folded?.[id] ?? []), ...(mark ? [mark] : [])]] as [string, FoldMark[]]).filter(([, marks]) => marks.length))
        if (Object.keys(folded).length) spec.folded = { ...spec.folded, ...folded }
      }
      if (row.origin.kind === 'hub') {
        // The hub's own blueprints link to each kind of thing through a relation named for it.
        for (const [name, rel] of Object.entries(spec.relations)) {
          if (rel.target !== into || !name.endsWith(`_${from}`)) continue
          const next = `${name.slice(0, -from.length)}${into}`
          for (const table of ['relations', 'relation_history']) {
            await c.query(
              `DELETE FROM ${table} r WHERE r.blueprint = $1 AND r.relation = $2 AND EXISTS (
                 SELECT 1 FROM ${table} d WHERE d.blueprint = r.blueprint AND d.key = r.key AND d.relation = $3 AND d.layer = r.layer AND d.target_blueprint = r.target_blueprint AND d.target_key = r.target_key${table === 'relation_history' ? ' AND d.source = r.source AND d.at = r.at' : ''})`,
              [row.id, name, next],
            )
            await c.query(`UPDATE ${table} SET relation = $3 WHERE blueprint = $1 AND relation = $2`, [row.id, name, next])
          }
          spec.relations = Object.fromEntries(Object.entries(spec.relations).flatMap(([n, def]) => (n !== name ? [[n, def]] : spec.relations[next] ? [] : [[next, def]])))
        }
      }
      if (!equal(spec, { ...row.spec, id: row.id })) await c.query('UPDATE blueprints SET spec = $2, updated_at = now() WHERE id = $1', [row.id, JSON.stringify(spec)])
    }
    await c.query('DELETE FROM blueprints WHERE id = $1', [from])
    await c.query('UPDATE relation_rules SET blueprint = $2 WHERE blueprint = $1', [from, into])
    await c.query('UPDATE relation_rules SET target = $2 WHERE target = $1', [from, into])
    await c.query('UPDATE alert_rules SET blueprint = $2 WHERE blueprint = $1', [from, into])

    // What asked for every entity of `from` asks for the entities of `into` that hold the mark.
    const swap = (b: string | string[]): string | string[] => (Array.isArray(b) ? b.map((x) => (is(x) ? into : x)) : is(b) ? into : b)
    for (const a of stored.actions) {
      const spec = { ...a.spec }
      const on = spec.blueprint === undefined ? [] : Array.isArray(spec.blueprint) ? spec.blueprint : [spec.blueprint]
      if (on.some(is)) {
        spec.blueprint = swap(spec.blueprint!)
        const where = narrow(spec.where)
        if (where) spec.where = where
      }
      if (spec.inputs) {
        spec.inputs = Object.fromEntries(
          Object.entries(spec.inputs).map(([name, input]) => {
            const picks = input.blueprint === undefined ? [] : Array.isArray(input.blueprint) ? input.blueprint : [input.blueprint]
            if (!picks.some(is)) return [name, input]
            const where = narrow(input.where)
            return [name, { ...input, blueprint: swap(input.blueprint!), ...(where ? { where } : {}) }]
          }),
        )
      }
      if (spec.home) spec.home = id(spec.home)
      const text = renamedIds(JSON.stringify(spec), from, into)
      if (text !== JSON.stringify(a.spec)) await c.query('UPDATE actions SET spec = $2, updated_at = now() WHERE id = $1', [a.id, text])
    }
    for (const s of stored.scorecards) {
      const spec = { ...s.spec }
      if (is(spec.blueprint)) {
        spec.blueprint = into
        const where = narrow(spec.where)
        if (where) spec.where = where
      }
      if (spec.blueprints) {
        spec.blueprints = Object.fromEntries(
          Object.entries(spec.blueprints).map(([bp, part]) => {
            if (!is(bp)) return [bp, part]
            const where = narrow(part.where)
            return [into, { ...part, ...(where ? { where } : {}) }]
          }),
        )
      }
      const text = renamedIds(JSON.stringify(spec), from, into)
      if (text !== JSON.stringify(s.spec)) await c.query('UPDATE scorecards SET spec = $2, updated_at = now() WHERE id = $1', [s.id, text])
    }
    const clause: GridClause | null = mark ? { field: mark.field, op: 'eq', value: mark.value } : null
    for (const query of stored.queries) {
      const sources = query.spec.sources?.map((s) => (is(s.blueprint) ? { ...s, blueprint: into, clauses: clause ? [...(s.clauses ?? []), clause] : s.clauses } : s))
      const spec = sources ? { ...query.spec, sources } : query.spec
      const home = query.home ? id(query.home) : null
      if (!equal(spec, query.spec) || home !== query.home) await c.query('UPDATE saved_queries SET spec = $2, home = $3 WHERE id = $1', [query.id, JSON.stringify(spec), home])
    }
    for (const s of stored.schedules) {
      const target: ScheduleTarget = { ...s.target }
      if (target.entity) target.entity = ref(target.entity)
      if (target.entities) target.entities = target.entities.map(ref)
      if (target.matching && is(target.matching.blueprint)) {
        const filter = narrow(target.matching.filter)
        target.matching = { ...target.matching, blueprint: into, ...(filter ? { filter } : {}), ...(target.matching.except ? { except: target.matching.except.map(ref) } : {}) }
      }
      const hits = (s.hits ?? []).map(ref)
      if (!equal(target, s.target) || !equal(hits, s.hits ?? [])) await c.query('UPDATE action_schedules SET target = $2, hits = $3 WHERE id = $1', [s.id, JSON.stringify(target), JSON.stringify(hits)])
    }

    // Who may write it, and where it sat.
    const one = (ids: string[] | undefined): string[] | undefined => (ids ? [...new Set(ids.map((x) => (x === from ? into : x)))] : ids)
    const sources = await c.query<{ id: string; spec: { blueprints?: string[]; deleteGrant?: string[] } }>('SELECT id, spec FROM sources')
    for (const s of sources.rows) {
      if (!s.spec.blueprints?.includes(from) && !s.spec.deleteGrant?.includes(from)) continue
      await c.query('UPDATE sources SET spec = $2 WHERE id = $1', [s.id, JSON.stringify({ ...s.spec, blueprints: one(s.spec.blueprints), deleteGrant: one(s.spec.deleteGrant) })])
    }
    const drawn = (await c.query<{ value: { positions: Record<string, unknown>; hidden: string[] } }>(`SELECT value FROM settings WHERE key = 'model.layout'`)).rows[0]?.value
    if (drawn && (from in (drawn.positions ?? {}) || drawn.hidden?.includes(from))) {
      const next = { ...drawn, positions: Object.fromEntries(Object.entries(drawn.positions ?? {}).filter(([bp]) => bp !== from)), hidden: (drawn.hidden ?? []).filter((bp) => bp !== from) }
      await c.query(`UPDATE settings SET value = $1 WHERE key = 'model.layout'`, [JSON.stringify(next)])
    }
    const laid = (await c.query<{ value: { blueprints?: Record<string, string[]>; hidden?: string[] } }>(`SELECT value FROM settings WHERE key = 'catalog.layout'`)).rows[0]?.value
    if (laid) {
      const next = { ...laid, blueprints: Object.fromEntries(Object.entries(laid.blueprints ?? {}).map(([group, ids]) => [group, ids.filter((bp) => bp !== from)])), ...(laid.hidden ? { hidden: laid.hidden.filter((bp) => bp !== from) } : {}) }
      if (!equal(next, laid)) await c.query(`UPDATE settings SET value = $1 WHERE key = 'catalog.layout'`, [JSON.stringify(next)])
    }
  }

  /** Names the entities to carry, for the statements of `carry`: one row for each key that goes. */
  private async keyed(c: Queryable, keys: Carried[]): Promise<void> {
    await c.query('CREATE TEMP TABLE fold_keys (old_key text PRIMARY KEY, new_key text NOT NULL, merged boolean NOT NULL) ON COMMIT DROP')
    await c.query('INSERT INTO fold_keys SELECT * FROM unnest($1::text[], $2::text[], $3::boolean[])', [keys.map((k) => k.old), keys.map((k) => k.now), keys.map((k) => k.merged)])
  }

  /**
   * Carries every entity `fold_keys` names from its key of `from` to its key
   * of `into`, with everything kept by entity: values, links in both
   * directions, history, timeline, stars, and the stored row. `whole` says
   * the blueprint goes with them, a fold: then whatever of `from` names no
   * entity, or is the blueprint's alone, goes too. Without it `from` and
   * `into` are one blueprint, a merge, and nothing is touched but what the
   * keys name.
   */
  private async carry(c: Queryable, from: string, into: string, toOne: string[], mark: FoldMark | undefined, whole: boolean): Promise<void> {
    const columnsOf = async (table: string): Promise<string[]> =>
      (await c.query<{ name: string }>(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`, [table])).rows.map((r) => r.name)
    /** Whether the history is written by the database for what follows. A move is no change of a value or a link (ORY-3004); what a merged entity takes is one. */
    const history = (on: boolean) => c.query(`SET LOCAL orrery.history = '${on ? 'on' : 'off'}'`)
    await history(false)

    // A link between two that are one thing says nothing of one thing: it goes, with its history.
    for (const table of ['relation_history', 'relations']) {
      await c.query(`DELETE FROM ${table} r USING fold_keys m WHERE m.merged AND r.blueprint = $1 AND r.key = m.old_key AND r.target_blueprint = $2 AND r.target_key = m.new_key`, [from, into])
      await c.query(`DELETE FROM ${table} r USING fold_keys m WHERE m.merged AND r.blueprint = $2 AND r.key = m.new_key AND r.target_blueprint = $1 AND r.target_key = m.old_key`, [from, into])
    }

    // The history moves with what it is the history of. Who pointed at a folded entity, then what it pointed at. An
    // entity that is one thing with another keeps the history `into` held of a relation or a field, in any layer, and
    // takes the history of the ones it held none of: two histories of one value are never laid over each other.
    const samePoint = 'd.blueprint = r.blueprint AND d.key = r.key AND d.relation = r.relation AND d.layer = r.layer AND d.source = r.source AND d.at = r.at'
    await c.query(`DELETE FROM relation_history r USING fold_keys m WHERE r.target_blueprint = $1 AND r.target_key = m.old_key AND EXISTS (SELECT 1 FROM relation_history d WHERE ${samePoint} AND d.target_blueprint = $2 AND d.target_key = m.new_key)`, [from, into])
    await c.query('UPDATE relation_history r SET target_blueprint = $2, target_key = m.new_key FROM fold_keys m WHERE r.target_blueprint = $1 AND r.target_key = m.old_key', [from, into])
    if (whole) {
      await c.query(`DELETE FROM relation_history r WHERE r.target_blueprint = $1 AND EXISTS (SELECT 1 FROM relation_history d WHERE ${samePoint} AND d.target_blueprint = $2 AND d.target_key = r.target_key)`, [from, into])
      await c.query('UPDATE relation_history SET target_blueprint = $2 WHERE target_blueprint = $1', [from, into])
    }
    await c.query(
      `DELETE FROM relation_history r USING fold_keys m WHERE r.blueprint = $1 AND r.key = m.old_key AND m.merged AND EXISTS (
         SELECT 1 FROM relation_history d WHERE d.blueprint = $2 AND d.key = m.new_key AND d.relation = r.relation)`,
      [from, into],
    )
    await c.query('UPDATE relation_history r SET blueprint = $2, key = m.new_key FROM fold_keys m WHERE r.blueprint = $1 AND r.key = m.old_key', [from, into])
    if (whole) await c.query('DELETE FROM relation_history WHERE blueprint = $1', [from])
    for (const table of ['value_history', 'field_history']) {
      await c.query(
        `DELETE FROM ${table} v USING fold_keys m WHERE v.blueprint = $1 AND v.key = m.old_key AND m.merged AND EXISTS (
           SELECT 1 FROM ${table} d WHERE d.blueprint = $2 AND d.key = m.new_key AND d.field = v.field)`,
        [from, into],
      )
      await c.query(`UPDATE ${table} v SET blueprint = $2, key = m.new_key FROM fold_keys m WHERE v.blueprint = $1 AND v.key = m.old_key`, [from, into])
      if (whole) await c.query(`DELETE FROM ${table} WHERE blueprint = $1`, [from])
    }

    // An entity that is not one thing with another comes as it is, under the key it has from then on. It is added and
    // the old row removed, never renamed in place, so whatever follows entities as they come and go hears of both.
    const columns = await columnsOf('entities')
    const carried = columns.map((name) => (name === 'blueprint' ? '$2::text' : name === 'key' ? 'm.new_key' : `o.${name}`))
    await c.query(`INSERT INTO entities (${columns.join(', ')}) SELECT ${carried.join(', ')} FROM entities o JOIN fold_keys m ON m.old_key = o.key AND NOT m.merged WHERE o.blueprint = $1`, [from, into])

    // Links that point at a folded entity point at what it became.
    await c.query(
      `DELETE FROM relations r USING fold_keys m WHERE r.target_blueprint = $1 AND r.target_key = m.old_key AND EXISTS (
         SELECT 1 FROM relations d WHERE d.blueprint = r.blueprint AND d.key = r.key AND d.relation = r.relation AND d.layer = r.layer AND d.target_blueprint = $2 AND d.target_key = m.new_key)`,
      [from, into],
    )
    await c.query('UPDATE relations r SET target_blueprint = $2, target_key = m.new_key FROM fold_keys m WHERE r.target_blueprint = $1 AND r.target_key = m.old_key', [from, into])
    // A link to a key no entity holds stays a link to that key.
    if (whole) {
      await c.query(
        `DELETE FROM relations r WHERE r.target_blueprint = $1 AND EXISTS (
           SELECT 1 FROM relations d WHERE d.blueprint = r.blueprint AND d.key = r.key AND d.relation = r.relation AND d.layer = r.layer AND d.target_blueprint = $2 AND d.target_key = r.target_key)`,
        [from, into],
      )
      await c.query('UPDATE relations SET target_blueprint = $2 WHERE target_blueprint = $1', [from, into])
    }

    // An entity that is one thing with another: the other keeps every value and link it holds, in whichever layer,
    // and takes what it lacked. A relation that holds one target keeps the one `into` held; one that holds many holds
    // both. The mark alone comes from the folded one, so it reads on the entity as it read before. What the entity
    // takes is a change of it, at this moment, and its history says so.
    await c.query(
      `DELETE FROM relations r USING fold_keys m WHERE r.blueprint = $1 AND r.key = m.old_key AND m.merged AND r.relation = ANY($3::text[]) AND EXISTS (
         SELECT 1 FROM relations d WHERE d.blueprint = $2 AND d.key = m.new_key AND d.relation = r.relation)`,
      [from, into, toOne],
    )
    await history(true)
    const held = `ARRAY(SELECT k FROM jsonb_object_keys(i.ui || i.pushed || i.override || i.git) AS k${mark ? ' WHERE k <> $3::text' : ''})`
    const layer = (name: string): string => `${name} = (o.${name} - ${held}) || ${mark ? `(i.${name} - $3::text)` : `i.${name}`}`
    await c.query(
      `UPDATE entities i SET ${['ui', 'pushed', 'override', 'git'].map(layer).join(', ')}, updated_at = now()
       FROM entities o JOIN fold_keys m ON m.old_key = o.key AND m.merged
       WHERE o.blueprint = $1 AND i.blueprint = $2 AND i.key = m.new_key`,
      mark ? [from, into, mark.field] : [from, into],
    )
    const linkColumns = await columnsOf('relations')
    const taken = linkColumns.map((name) => (name === 'blueprint' ? '$2::text' : name === 'key' ? 'm.new_key' : `r.${name}`))
    await c.query(
      `INSERT INTO relations (${linkColumns.join(', ')}) SELECT ${taken.join(', ')} FROM relations r JOIN fold_keys m ON m.old_key = r.key AND m.merged WHERE r.blueprint = $1
       ON CONFLICT DO NOTHING`,
      [from, into],
    )
    await history(false)
    await c.query('DELETE FROM relations r USING fold_keys m WHERE r.blueprint = $1 AND r.key = m.old_key AND m.merged', [from])
    // Links every other folded entity holds come with it.
    await c.query('UPDATE relations r SET blueprint = $2, key = m.new_key FROM fold_keys m WHERE r.blueprint = $1 AND r.key = m.old_key', [from, into])
    if (whole) await c.query('DELETE FROM relations WHERE blueprint = $1', [from])

    // What is kept by entity. Where `into` holds a row already, its row stands.
    const byEntity: [table: string, also: string[]][] = [
      ['scorecard_history', ['scorecard', 'at']],
      ['check_results', ['field', 'runner']],
      ['stars', ['person']],
      ['entity_holds', []],
    ]
    for (const [table, also] of byEntity) {
      const same = also.map((col) => ` AND d.${col} = t.${col}`).join('')
      await c.query(`DELETE FROM ${table} t USING fold_keys m WHERE t.blueprint = $1 AND t.key = m.old_key AND EXISTS (SELECT 1 FROM ${table} d WHERE d.blueprint = $2 AND d.key = m.new_key${same})`, [from, into])
      await c.query(`UPDATE ${table} t SET blueprint = $2, key = m.new_key FROM fold_keys m WHERE t.blueprint = $1 AND t.key = m.old_key`, [from, into])
      if (whole) await c.query(`DELETE FROM ${table} WHERE blueprint = $1`, [from])
    }
    for (const table of ['changes', 'alerts', 'action_runs']) {
      await c.query(`UPDATE ${table} t SET blueprint = $2, key = m.new_key FROM fold_keys m WHERE t.blueprint = $1 AND t.key = m.old_key`, [from, into])
      if (whole) await c.query(`UPDATE ${table} SET blueprint = $2 WHERE blueprint = $1`, [from, into])
    }
    if (whole) await c.query('UPDATE action_batches SET blueprint = $2 WHERE blueprint = $1', [from, into])
    await c.query(
      `UPDATE walk_steps w SET holder_blueprint = $2, holder_key = m.new_key FROM fold_keys m WHERE w.holder_blueprint = $1 AND w.holder_key = m.old_key AND NOT EXISTS (
         SELECT 1 FROM walk_steps d WHERE d.person = w.person AND d.holder_blueprint = $2 AND d.holder_key = m.new_key)`,
      [from, into],
    )
    await c.query('DELETE FROM walk_steps w USING fold_keys m WHERE w.holder_blueprint = $1 AND w.holder_key = m.old_key', [from])
    if (whole) await c.query('DELETE FROM walk_steps WHERE holder_blueprint = $1', [from])
    // A list is answered from the stored rows, so the row worked out of an entity comes with it: whatever lists the
    // kind, by its old id and the mark too, finds every entity from the moment the fold commits. The row is stored as
    // derived at no time and with no fingerprint, so every reader works the entity out again before it shows it, and
    // the deriver stores it whole. An entity that is one thing with another keeps its own row and takes the mark.
    const rowColumns = await columnsOf('derived')
    const stale: Record<string, string> = { blueprint: '$2::text', key: 'm.new_key', derived_at: 'to_timestamp(0)', fingerprint: 'NULL' }
    await c.query(
      `INSERT INTO derived (${rowColumns.join(', ')}) SELECT ${rowColumns.map((name) => stale[name] ?? `d.${name}`).join(', ')}
       FROM derived d JOIN fold_keys m ON m.old_key = d.key AND NOT m.merged WHERE d.blueprint = $1
       ORDER BY m.new_key ON CONFLICT (blueprint, key) DO NOTHING`,
      [from, into],
    )
    if (mark) {
      await c.query(
        `UPDATE derived i SET fields = CASE WHEN o.fields ? $3::text THEN i.fields || jsonb_build_object($3::text, o.fields -> $3::text) ELSE i.fields - $3::text END,
                derived_at = to_timestamp(0), fingerprint = NULL
         FROM derived o JOIN fold_keys m ON m.old_key = o.key AND m.merged
         WHERE o.blueprint = $1 AND i.blueprint = $2 AND i.key = m.new_key`,
        [from, into, mark.field],
      )
    }
    // What else is worked out of an entity that went is worked out again under the key it has now, and what a source
    // last sent of it is sent again.
    for (const table of ['derived', 'derive_queue', 'owned_asks', 'ingest_digests']) await c.query(`DELETE FROM ${table} t USING fold_keys m WHERE t.blueprint = $1 AND t.key = m.old_key`, [from])
    if (whole) {
      // What was only of the blueprint goes with it.
      for (const table of ['derived', 'derive_queue', 'owned_asks', 'ingest_digests', 'aged_marks', 'column_profiles', 'grid_layouts']) await c.query(`DELETE FROM ${table} WHERE blueprint = $1`, [from])
      await c.query(`DELETE FROM pins p WHERE p.kind = 'blueprint' AND p.id = $1 AND EXISTS (SELECT 1 FROM pins d WHERE d.person = p.person AND d.kind = 'blueprint' AND d.id = $2)`, [from, into])
      await c.query(`UPDATE pins SET id = $2 WHERE kind = 'blueprint' AND id = $1`, [from, into])
    }
    // The old rows go last: what was kept by entity has moved off them.
    await c.query('DELETE FROM entities e USING fold_keys m WHERE e.blueprint = $1 AND e.key = m.old_key', [from])
    if (whole) {
      await c.query('DELETE FROM entities WHERE blueprint = $1', [from])
      // What people own is walked afresh, while the sets kept are still read: an entity that changed its blueprint is no
      // move the journal tells. A merge is told whole by the journal: an entity went, and links moved.
      await c.query('UPDATE owned_state SET seen = NULL')
    }

    // A key an entity was known by answers for it from then on, and so does every key `from` knew one by before.
    await c.query('UPDATE entity_formerly f SET became = m.new_key FROM fold_keys m WHERE f.blueprint = $1 AND f.became = m.old_key', [from])
    if (whole) await c.query('UPDATE entity_formerly SET blueprint = $2 WHERE blueprint = $1', [from, into])
    await c.query('INSERT INTO entity_formerly (blueprint, key, became) SELECT $1, old_key, new_key FROM fold_keys WHERE old_key <> new_key', [into])
  }
}
