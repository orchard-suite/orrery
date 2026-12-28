// Relations the hub computes. A relation rule says "link every <blueprint>
// to the <target> whose <path> equals my <path>"; its matches land in the
// `rule` layer, below anything a pusher sets directly. A relation that names
// a path to inherit from is filled from that path while nothing else sets
// it; that lands in the `inherited` layer, below everything.
//
// A pass reads the link journal (`journal.ts`) from where the last one
// stopped, and nothing else tells it what moved: the database itself writes
// there every link and entity that comes or goes, and every value a link is
// worked out from. Which values those are is `relink_watch`, which the pass
// keeps in step with the model. A pass that finds nothing there reads
// nothing more. What a rule matches on is held in memory (`rule-side.ts`),
// so a value that moves names the sources to look at again; an inherited
// relation is filled again for the entities a move reaches.
// A model change re-links what it changed the meaning of: each rule and each
// inherited relation has a print of what it says and what it reads of the
// model, and only one whose print moved is worked out again in full. Under
// those passes is a net, on a slow clock: `link-net.ts` compares every link
// with what it would be now, inside the database, and what differs is worked
// out again here. Where the last pass stopped reading is kept in the database
// (`relink_state`), with the prints it ran on: a hub that starts or takes the
// lead re-links only what moved or changed since, and casts the net when the
// link journal no longer reaches back to it.
// A pass derives nothing: both ends of a link it changes wait on the derive
// queue, where one drain takes them for every rule at once.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { META_FIELDS, matches, parsePath, type Hop } from '../shared/filter.ts'
import { RESERVED_PREFIX, entityId, inheritCases, type DefinitionOrigin, type Entity, type FieldDef, type Filter, type RelationDef, type RelationRule } from '../shared/model.ts'
import { record } from './activity.ts'
import { fieldShape, type Blueprints } from './blueprints.ts'
import type { Db, Queryable } from './db.ts'
import type { Events } from './events.ts'
import { NO_QUEUE, type Queue } from './derive.ts'
import type { EntityRef } from '../shared/model.ts'
import type { Logger } from './log.ts'
import type { Matchable, Reader } from './read.ts'
import { stable } from './values.ts'
import { timed } from './metrics.ts'
import { NO_LOAD, relinkName, type Load } from './load.ts'
import { reachAlong } from './links.ts'
import { wrongLinks, type NetInherited, type NetRule } from './link-net.ts'
import { STALE_MS, horizonOf, journalAfter, journalSnapshot, snapshotAt, type Moved } from './journal.ts'
import { RuleSide } from './rule-side.ts'
import { DefinitionError } from './definition-error.ts'

export const ruleSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/).optional(),
  blueprint: z.string().min(1),
  relation: z.string().min(1),
  match: z.object({ target: z.string().min(1), where: z.string().min(1) }),
  optional: z.boolean().optional(),
})

interface Side {
  side: string
  path: string[]
}

/** Parses `target.key == source.tags['app-name']` into its two sides. */
export function parseWhere(expr: string): { source: string[]; target: string[] } {
  const sides = parseSides(expr, ['source', 'target'])
  return { source: sides.source!, target: sides.target! }
}

/** Parses `<a>.<path> == <b>.<path>` where a and b are the two given side names, in either order. */
export function parseSides(expr: string, names: [string, string]): Record<string, string[]> {
  const parts = expr.split('==')
  if (parts.length !== 2) throw new DefinitionError(`where must be "<a> == <b>", got "${expr}"`)
  const sides = parts.map((p) => parseSide(p.trim(), names))
  const out: Record<string, string[]> = {}
  for (const s of sides) out[s.side] = s.path
  if (!out[names[0]] || !out[names[1]]) throw new DefinitionError(`where must compare one ${names[0]}.<path> with one ${names[1]}.<path>, got "${expr}"`)
  return out
}

function parseSide(text: string, names: [string, string]): Side {
  const m = new RegExp(`^(${names[0]}|${names[1]})((?:\\.[A-Za-z_][A-Za-z0-9_-]*|\\[(?:'[^']*'|"[^"]*")\\])+)$`).exec(text)
  if (!m) throw new DefinitionError(`bad path "${text}": use ${names[0]}.tags['app-name'] or ${names[1]}.key`)
  const path: string[] = []
  for (const seg of m[2]!.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)|\[(?:'([^']*)'|"([^"]*)")\]/g)) path.push(seg[1] ?? seg[2] ?? seg[3] ?? '')
  return { side: m[1]!, path }
}

export function valueAt(e: Matchable, path: string[]): unknown {
  const [head, ...rest] = path
  let cur: unknown
  if (head === 'key' || head === 'title' || head === 'state' || head === 'owner') cur = e[head]
  else if (head === 'fields') cur = rest.length ? e.fields[rest.shift()!] : e.fields
  else cur = e.fields[head!]
  for (const seg of rest) {
    if (cur && typeof cur === 'object') cur = (cur as Record<string, unknown>)[seg]
    else return undefined
  }
  return cur
}

/** A relation that names a path to inherit from. */
interface Inherited {
  blueprint: string
  relation: string
  def: RelationDef
}

/** The source of a rule's links, and of an inherited relation's: whose links they are. */
const ruleSource = (rule: Pick<RelationRule, 'id'>): string => `rule:${rule.id}`
const inheritSource = (d: Pick<Inherited, 'blueprint' | 'relation'>): string => `inherit:${d.blueprint}.${d.relation}`

/** Whether a value of a field is worked out, and so stands in the derived row alone. */
const isWorked = (def: FieldDef): boolean => !!def.mirror || !!def.aggregation || !!def.calculation || !!def.light

/** What the journal calls the values that are no field: an entity's owner, its links as they are shown, and anything at all. */
const OWNER = '$owner'
const RELATIONS = '$relations'
const ANYTHING = '*'

/** One side of a rule: the blueprint it reads, the part every entity has or the field its path names, and whether it reads stored values alone. */
interface SideOf {
  blueprint: string
  path: string[]
  part: 'key' | 'title' | 'state' | 'owner' | null
  field: string | null
  own: boolean
  /** Two rules that match on the same path of the same blueprint hold one side between them. */
  name: string
}

/** The values a definition reads of one blueprint: by name on the entity, by name on its derived row, and whether it reads what a `shown` row says moved. */
interface Reading {
  stored: Set<string>
  worked: Set<string>
  shown: boolean
}

/** A value the database journals as it moves. */
interface Watch {
  blueprint: string
  field: string
  worked: boolean
}

/** What a pass goes by, worked out from the model alone. */
interface Prints {
  at: string
  model: string
  prints: Map<string, string>
  watches: Watch[]
  /** By source, what the conditions of an inherited relation read. None for a relation with no condition. */
  conditions: Map<string, Reading>
}

/** What a pass saw move on one side of a rule. */
interface SideMoved {
  /** The entities the journal named, whatever moved of them. */
  named: number
  /** Each entity whose members or state moved, with every member it held or holds. Null where the side was not held before, so nothing says what moved. */
  moved: Map<string, string[]> | null
}

/** Two sides to match, and the sources alone to match. */
interface At {
  sides: [RuleSide, RuleSide]
  only: ReadonlySet<string> | null
}

/** An inherited relation that more entities than this may have moved under is read whole: one read of the blueprint costs less than asking for so many by key. */
const WHOLE = 2000
/** The most rounds a pass fills the inherited relations in: one that flips every round stops here. */
const ROUNDS = 8
/** A pass that finds nothing writes where it stopped reading no more often than this. */
const KEEP_EVERY_MS = 60_000

export class Rules {
  private cache: RelationRule[] = []
  /** Told whenever the rules are read again, so what reads them follows. */
  private readonly listeners: (() => void)[] = []
  /** The deriver's queue: a link added or dropped moves both its ends. The hub wires it. */
  queue: Queue = NO_QUEUE
  /** When every link was last compared with what it should be. */
  private allAt = 0
  /** Whether the next pass compares every link with what it should be: asked for, or its time came. */
  private netDue = false
  /** Whether this hub does not know where the last pass stopped, as one that just started does not: the next pass reads it from the database. */
  private behind = true
  /** What each rule and inherited relation said when its links were last worked out, by their source. Null until a pass has worked every one of them out. */
  private kept: Map<string, string> | null = null
  /** The fingerprint of the prints the database holds, so they are written only when one moved. */
  private keptModel: string | null = null
  /** Passes run one after another, so two commits never re-link the same rule at once. */
  private pass: Promise<void> = Promise.resolve()
  /** The pass waiting behind the running one, which every new commit joins. */
  private queued: Promise<void> | null = null
  /** What the database showed when the link journal was last read: a pass reads what it did not. Null until a pass has worked every link out. */
  private seen: string | null = null
  private lookedAt = 0
  private keptAt = 0
  /** Entities a look inside a pass named after its rules had run: the next pass's rules begin with them. */
  private pending: Moved[] = []
  /** The sides of the rules, by name, each as the journal had it at the last look. */
  private readonly sides = new Map<string, RuleSide>()
  /** The sides read whole since the last look: one may hold what the next look names, so what moved of it cannot be told then. */
  private readonly readSince = new Set<string>()
  /** The rules a pass failed on: what moved of them is lost, so each is evaluated whole the next time anything of its sides moves. */
  private readonly broken = new Set<string>()
  /** Sources of links that are worked out whole at the next pass, whatever their prints say. */
  private readonly again = new Set<string>()
  /** The watches the database is known to hold, as text. */
  private watching: string | null = null
  /** What was newly watched while a transaction older than the watch was open: its values may land with nothing said, so these are worked out once more after it. */
  private unheard: { xid: bigint; sources: string[] } | null = null
  /** How many times the rules were read: the prints hold while it and the blueprints' revision stand. */
  private loads = 0
  private printed: Prints | null = null

  private readonly db: Db
  private readonly blueprints: Blueprints
  private readonly reader: Reader
  private readonly events: Events
  private readonly ledger: Pick<Load, 'note'>
  private readonly log: Logger

  constructor(db: Db, blueprints: Blueprints, reader: Reader, events: Events, log: Logger, ledger: Pick<Load, 'note'> = NO_LOAD) {
    this.db = db
    this.blueprints = blueprints
    this.reader = reader
    this.events = events
    this.ledger = ledger
    this.log = log
  }

  /** Says another hub may have linked since this one last did: the next pass takes up where the last pass on the database stopped. */
  missed(): void {
    this.behind = true
  }

  async load(): Promise<void> {
    const rows = await this.db.query<{ id: string; blueprint: string; relation: string; target: string; where_expr: string; optional: boolean; origin: DefinitionOrigin }>('SELECT * FROM relation_rules ORDER BY id')
    this.loads++
    this.cache = rows.rows.map((r) => ({ id: r.id, blueprint: r.blueprint, relation: r.relation, match: { target: r.target, where: r.where_expr }, ...(r.optional ? { optional: true } : {}), origin: r.origin }))
    for (const listener of this.listeners) listener()
  }

  /** Calls `listener` each time the rules are read again. */
  onLoad(listener: () => void): void {
    this.listeners.push(listener)
  }

  list(): RelationRule[] {
    return [...this.cache]
  }

  async save(input: unknown, origin: DefinitionOrigin): Promise<RelationRule> {
    const parsed = ruleSchema.safeParse(input)
    if (!parsed.success) throw new DefinitionError(`Invalid rule: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    const r = parsed.data
    const bp = this.blueprints.require(r.blueprint)
    const def = bp.relations[r.relation]
    if (!def) throw new DefinitionError(`Blueprint "${r.blueprint}" has no relation "${r.relation}"`)
    if (def.target !== r.match.target) throw new DefinitionError(`Relation "${r.relation}" targets ${def.target}, not ${r.match.target}`)
    parseWhere(r.match.where)
    const id = r.id ?? `${r.blueprint}.${r.relation}`
    const existing = this.cache.find((x) => x.id === id)
    if (existing && existing.origin.kind === 'git' && origin.kind !== 'git') throw new DefinitionError(`Rule "${id}" is defined in git (${existing.origin.file}); edit it there`)
    await this.db.query(
      `INSERT INTO relation_rules (id, blueprint, relation, target, where_expr, optional, origin) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET blueprint = EXCLUDED.blueprint, relation = EXCLUDED.relation, target = EXCLUDED.target, where_expr = EXCLUDED.where_expr, optional = EXCLUDED.optional, origin = EXCLUDED.origin`,
      [id, r.blueprint, r.relation, r.match.target, r.match.where, !!r.optional, JSON.stringify(origin)],
    )
    await this.load()
    // Git saves what it holds on every pass; only a save that changed something is activity.
    const same = existing && existing.blueprint === r.blueprint && existing.relation === r.relation && stable(existing.match) === stable(r.match) && !!existing.optional === !!r.optional && stable(existing.origin) === stable(origin)
    if (!same) {
      await record(this.db, 'rule.changed', { blueprint: r.blueprint }, 'source' in origin ? origin.source : null, null, { rule: id, created: !existing, origin })
      // What the estate says of the rule, such as whether it found a target, moves with it.
      this.events.emit({ type: 'estate', blueprints: [r.blueprint] })
    }
    this.log.info('relation rule saved', { rule: id, origin: origin.kind })
    return this.cache.find((x) => x.id === id)!
  }

  async remove(id: string, origin?: DefinitionOrigin['kind']): Promise<void> {
    const existing = this.cache.find((x) => x.id === id)
    if (!existing) throw new DefinitionError(`Unknown rule "${id}"`, 404)
    if (existing.origin.kind === 'git' && origin !== 'git') throw new DefinitionError(`Rule "${id}" is defined in git; remove it there`)
    await this.db.tx(async (client) => {
      await client.query('DELETE FROM relation_rules WHERE id = $1', [id])
      const gone = await client.query<{ blueprint: string; key: string; target_blueprint: string; target_key: string }>('DELETE FROM relations WHERE layer = $1 AND source = $2 RETURNING blueprint, key, target_blueprint, target_key', ['rule', `rule:${id}`])
      await this.queue.enqueue(client, gone.rows.flatMap((r) => [r, { blueprint: r.target_blueprint, key: r.target_key }]))
    })
    // One saved again under the same words before the next pass has its links to make anew.
    this.again.add(ruleSource(existing))
    await this.load()
    await record(this.db, 'rule.changed', { blueprint: existing.blueprint }, 'source' in existing.origin && origin === 'git' ? existing.origin.source : null, null, { rule: id, removed: true })
    this.events.emit({ type: 'estate', blueprints: [existing.blueprint] })
    this.log.info('relation rule removed', { rule: id })
  }

  /** Re-links what moved, then compares every link the hub computes with what it should be and mends what differs. */
  evaluateAll(): Promise<void> {
    this.netDue = true
    return this.evaluateMoved()
  }

  /**
   * The periodic pass. Re-links what moved since the last pass, and casts
   * the net once `everyMs` has gone by since it last was: what a pass should
   * have re-linked and did not is found there, and nowhere else.
   */
  evaluateDue(everyMs: number): Promise<void> {
    if (Date.now() - this.allAt >= everyMs) this.netDue = true
    return this.evaluateMoved()
  }

  /** Resolves when every pass already asked for has finished. */
  settled(): Promise<void> {
    return this.pass
  }

  /**
   * Re-links what reads something that moved since the last pass. Runs after
   * every commit. Commits that land while a pass runs share the one queued
   * after it, so a burst of pushes costs two passes, not one each.
   */
  evaluateMoved(): Promise<void> {
    if (this.queued) {
      this.log.debug('re-link pass joined the one already queued')
      return this.queued
    }
    const next = this.pass.then(() => {
      this.queued = null
      return this.relink()
    })
    this.queued = next
    this.pass = next.catch((error) => this.log.error('re-link pass failed', { error }))
    return next
  }

  /** A blueprint's entities, every one hidden or not, with their derived values, read afresh. */
  private entities(blueprint: string): Promise<Entity[]> {
    return this.reader.list({ blueprint, includeHidden: true, limit: Infinity }).then((r) => r.entities)
  }

  private side(blueprint: string, path: string[]): SideOf {
    const [head, next] = path
    const part = head === 'key' || head === 'title' || head === 'state' || head === 'owner' ? head : null
    const field = part ? null : ((head === 'fields' ? next : head) ?? null)
    const def = field === null ? undefined : this.blueprints.get(blueprint)?.fields[field]
    return { blueprint, path, part, field, own: !!part || (!!def && !isWorked(def)), name: JSON.stringify([blueprint, path]) }
  }

  private sidesOf(rule: RelationRule): [SideOf, SideOf] {
    const where = parseWhere(rule.match.where)
    return [this.side(rule.blueprint, where.source), this.side(rule.match.target, where.target)]
  }

  /**
   * What one side of a rule reads, afresh: stored values alone when the side
   * names a stored value, the one worked-out field it names otherwise, and
   * its entities whole for a hub blueprint, whose live facts are laid over
   * as it is read. With `keys`, only the entities of those keys.
   */
  private read(side: SideOf, keys?: readonly string[]): Promise<Matchable[]> {
    if (side.blueprint.startsWith(RESERVED_PREFIX)) return this.entities(side.blueprint)
    if (side.own || side.field === null) return this.reader.stored(side.blueprint, keys)
    return this.reader.withField(side.blueprint, side.field, keys)
  }

  private async wholeSide(side: SideOf): Promise<RuleSide> {
    return new RuleSide(await this.read(side), (e) => valueAt(e, side.path))
  }

  /** A side as this hub holds it, read whole where it holds none. What a hub blueprint says live is stored nowhere, so it is never held. */
  private async heldSide(side: SideOf): Promise<RuleSide> {
    const held = this.sides.get(side.name)
    if (held) return held
    const made = await this.wholeSide(side)
    if (!side.blueprint.startsWith(RESERVED_PREFIX)) {
      this.sides.set(side.name, made)
      this.readSince.add(side.name)
    }
    return made
  }

  /** Whether a journal row may have moved what a side matches on. */
  private names(side: SideOf, m: Moved): boolean {
    if (m.relation !== null || m.blueprint !== side.blueprint) return false
    if (!m.fields || side.blueprint.startsWith(RESERVED_PREFIX)) return true
    return m.fields.includes(side.part === 'owner' ? OWNER : (side.field ?? ''))
  }

  /**
   * What moved on every side of these rules, by the side's name. A held side
   * reads again only the entities the journal names, and says what each held
   * before; of one that is not held only that something moved is known. The
   * side then stands as the journal has it.
   */
  private async sidesMoved(rules: readonly RelationRule[], moves: readonly Moved[]): Promise<Map<string, SideMoved>> {
    const out = new Map<string, SideMoved>()
    const all = new Map(rules.flatMap((r) => this.sidesOf(r)).map((side) => [side.name, side]))
    for (const name of this.sides.keys()) if (!all.has(name)) this.sides.delete(name)
    const fresh = new Set(this.readSince)
    this.readSince.clear()
    for (const side of all.values()) {
      const keys = [...new Set(moves.filter((m) => this.names(side, m)).map((m) => m.key))]
      if (!keys.length) continue
      const held = this.sides.get(side.name)
      let moved: Map<string, string[]> | null = null
      if (held)
        try {
          moved = held.take(keys, await this.read(side, keys), (e) => valueAt(e, side.path))
          if (fresh.has(side.name)) moved = null
        } catch (error) {
          // What it holds is behind now: the next rule that needs it reads it whole.
          this.sides.delete(side.name)
          this.log.warn('a side of the rules could not be read again: it is read whole', { side: side.name, error })
        }
      out.set(side.name, { named: keys.length, moved })
    }
    return out
  }

  /** The sources a rule must look at again for what moved on its sides: null is every one, and none leaves its links as they are. */
  private asked(rule: RelationRule, moved: ReadonlyMap<string, SideMoved>): Set<string> | null {
    const [from, to] = this.sidesOf(rule)
    const [source, target] = [moved.get(from.name), moved.get(to.name)]
    if (!source && !target) return new Set()
    const sources = this.sides.get(from.name)
    if (!sources || !this.sides.has(to.name) || this.broken.has(rule.id) || source?.moved === null || target?.moved === null) return null
    const keys = new Set(source?.moved.keys())
    for (const members of target?.moved.values() ?? []) for (const m of members) for (const key of sources.with(m)) keys.add(key)
    return keys
  }

  private relink(): Promise<void> {
    const again = [...this.again]
    return timed('rules.relink', () => this.relinkOnce()).catch((error: unknown) => {
      for (const source of again) this.again.add(source)
      // What this pass read of the journal may not have been followed: the next one reads it again from where the last whole pass stopped.
      this.behind = true
      throw error
    })
  }

  /** Reads the journal on from the last look. */
  private async look(): Promise<Moved[]> {
    const { snapshot, moved } = await journalAfter(this.db, [this.seen!], { shown: true, values: true })
    this.seen = snapshot
    this.lookedAt = Date.now()
    return moved
  }

  /** `look` after the pass's rules have run: what it names, the next pass's rules begin with. */
  private async lookAgain(): Promise<Moved[]> {
    const moves = await this.look()
    this.pending.push(...moves.filter((m) => m.relation === null))
    return moves
  }

  private async relinkOnce(): Promise<void> {
    const began = Date.now()
    if (this.behind) {
      await this.takeUp()
      this.behind = false
    }
    const { model, prints, watches, conditions } = this.prints()
    let net = this.netDue
    this.netDue = false
    // With no pass to go by, every rule and inherited relation is worked out in full, which leaves nothing for the net.
    const whole = this.kept === null
    if (!whole && this.seen !== null && began - this.lookedAt > STALE_MS) {
      this.log.info('every link is compared: the last look at what moved is older than the journal keeps')
      net = true
      this.seen = null
    }
    /** What is worked out whole: what says something else than when its links were last worked out, and what was asked for. */
    const changed = new Set([...prints].filter(([source, print]) => this.kept?.get(source) !== print || this.again.has(source)).map(([source]) => source))
    this.again.clear()
    // Watched before anything is read: a value that moves from here on says so.
    const since = await this.watch(watches)
    let moves: Moved[] = []
    if (this.seen === null) {
      // Taken before anything is read: what moves from here on is read at the next pass.
      this.seen = await journalSnapshot(this.db)
      this.lookedAt = Date.now()
      this.pending = []
      this.sides.clear()
    } else moves = await this.look()
    /** Where a hub that takes up after this pass reads from: a later look in it names what only the next pass's rules follow. */
    const from = this.seen
    if (since !== null) {
      // A database that lost its watches says nothing of what it missed.
      if (!changed.size) for (const source of prints.keys()) changed.add(source)
      this.unheard = { xid: since, sources: [...changed] }
    }
    if (this.unheard && BigInt(horizonOf(from)) > this.unheard.xid) {
      for (const source of this.unheard.sources) if (prints.has(source)) changed.add(source)
      this.unheard = null
    }
    if (net || whole || changed.size || this.kept!.size !== prints.size) await this.sweep()
    const named = [...this.pending, ...moves]
    this.pending = []
    let evaluated = 0
    let relinked = false
    // What a side holds was read under what its definition said then.
    for (const rule of this.cache) if (changed.has(ruleSource(rule))) for (const side of this.sidesOf(rule)) this.sides.delete(side.name)
    // With nothing named since, what was read whole at the last pass is what stands now.
    if (!named.length && !changed.size) this.readSince.clear()
    const moved = named.length || changed.size ? await this.sidesMoved(this.cache, named) : new Map<string, SideMoved>()
    if (moved.size || changed.size) {
      for (const rule of this.cache) {
        const only = changed.has(ruleSource(rule)) ? null : this.asked(rule, moved)
        if (only && !only.size) continue
        evaluated++
        try {
          // Each rule yields first, so the requests waiting behind a long pass are answered between rules.
          await new Promise((resolveYield) => setImmediate(resolveYield))
          const [source, target] = this.sidesOf(rule)
          relinked = (await this.evaluate(rule, { sides: [await this.heldSide(source), await this.heldSide(target)], only })).changed || relinked
          this.broken.delete(rule.id)
        } catch (error) {
          this.broken.add(rule.id)
          this.log.error('rule evaluation failed', { rule: rule.id, error })
        }
      }
    }
    // What the rules linked feeds what inherits through it.
    if (relinked) moves.push(...(await this.lookAgain()))
    const filled = await this.inheritMoved(moves, conditions, changed)
    // One that failed is not tried again on every pass: it is worked out when what it reads moves, and the net finds what it left.
    this.kept = prints
    if (net && !whole) await this.castNet(conditions)
    if (net || whole) this.allAt = Date.now()
    const busy = evaluated > 0 || filled > 0 || changed.size > 0 || net || whole
    if (busy || this.keptModel !== model || began - this.keptAt >= KEEP_EVERY_MS) await this.keep(model, from, began)
    if (busy) this.log.info('re-link pass', { moved: named.length, changed: whole ? 'everything' : [...changed], net: net && !whole, rules: evaluated, rulesAsTheyWere: this.cache.length - evaluated, inherited: filled, ms: Date.now() - began })
    else this.log.debug('nothing moved that a link reads: none re-linked', { moved: named.length })
  }

  /**
   * Keeps what the database journals of values in step with what the model's
   * links are worked out from. Gives back the transaction that added a watch,
   * and null where none was added: a write that began before it may land
   * after it and say nothing.
   */
  private async watch(watches: Watch[]): Promise<bigint | null> {
    const text = JSON.stringify(watches)
    if (this.watching === text) return null
    const cols = [watches.map((w) => w.blueprint), watches.map((w) => w.field), watches.map((w) => w.worked)]
    const added = await this.db.tx(async (client) => {
      await client.query(`DELETE FROM relink_watch w WHERE NOT EXISTS (SELECT 1 FROM unnest($1::text[], $2::text[], $3::boolean[]) AS v(blueprint, field, worked) WHERE v.blueprint = w.blueprint AND v.field = w.field AND v.worked = w.worked)`, cols)
      const res = await client.query<{ xid: string }>(`INSERT INTO relink_watch (blueprint, field, worked) SELECT * FROM unnest($1::text[], $2::text[], $3::boolean[]) ON CONFLICT DO NOTHING RETURNING pg_current_xact_id()::text AS xid`, cols)
      return res.rows
    })
    this.watching = text
    if (!added.length) return null
    this.log.info('values watched for the links worked out from them', { watched: watches.length, added: added.length })
    return BigInt(added[0]!.xid)
  }

  /**
   * Compares every link the hub computes with what it would work out now,
   * inside the database, and works out again only what differs. The passes
   * re-link what moved, so what this finds is a link nothing said was wrong.
   */
  private castNet(conditions: ReadonlyMap<string, Reading>): Promise<void> {
    return timed('rules.net', async () => {
      const started = performance.now()
      const defs = new Map(this.inherited().map((d) => [inheritSource(d), d]))
      const inherited = [...defs].map(([source, d]): NetInherited => ({ ...d, source, targets: inheritCases(d.def).map((c) => (c.path ? null : this.fixedTarget(d.def.target, c.target!))) }))
      const rules = this.cache.map((rule): NetRule => {
        const where = parseWhere(rule.match.where)
        return { source: ruleSource(rule), many: !!this.blueprints.get(rule.blueprint)?.relations[rule.relation]?.many, from: { blueprint: rule.blueprint, path: where.source }, to: { blueprint: rule.match.target, path: where.target } }
      })
      const wrong = await wrongLinks(this.db, this.blueprints, this.reader.sql, inherited, rules)
      const compared = Math.round(performance.now() - started)
      const mended: string[] = []
      for (const rule of this.cache) {
        if (!wrong.rules.has(ruleSource(rule))) continue
        // What this hub held of it may be what was wrong: it is read again from here on.
        for (const side of this.sidesOf(rule)) this.sides.delete(side.name)
        try {
          const [source, target] = this.sidesOf(rule)
          if ((await this.evaluate(rule, { sides: [await this.heldSide(source), await this.heldSide(target)], only: null })).changed) mended.push(ruleSource(rule))
        } catch (error) {
          this.log.error('rule evaluation failed', { rule: rule.id, error })
        }
      }
      for (const [source, keys] of wrong.inherited) {
        const d = defs.get(source)!
        try {
          if (await timed('rules.inherit', () => this.inherit(d.blueprint, d.relation, d.def, keys && keys.length <= WHOLE ? keys : null))) mended.push(source)
        } catch (error) {
          this.log.error('relation inheritance failed', { blueprint: d.blueprint, relation: d.relation, error })
        }
      }
      // What was mended feeds what inherits through it, as any link that moved does.
      if (mended.length) {
        await this.inheritMoved(await this.lookAgain(), conditions)
        this.log.warn('links were wrong and nothing had said so: the net mended them', { mended })
      }
      this.log.info('every link compared', { rules: rules.length, inherited: inherited.length, workedOutAgain: wrong.rules.size + wrong.inherited.size, mended: mended.length, comparedMs: compared, ms: Math.round(performance.now() - started) })
    })
  }

  /**
   * What each rule and each inherited relation says, by the source of its
   * links: its own definition, and what it reads of the model to work its
   * links out. Links stand while it does, so a save that moves nothing here,
   * such as a description, re-links nothing.
   */
  private prints(): Prints {
    const at = `${this.blueprints.revision()}:${this.loads}`
    if (this.printed?.at !== at) {
      const list = this.blueprints.list()
      const watched = new Map<string, Watch>()
      const watch = (blueprint: string, field: string, worked: boolean) => watched.set(JSON.stringify([blueprint, field, worked]), { blueprint, field, worked })
      const conditions = new Map<string, Reading>()
      /** The definition of a stored value. A worked-out one is told by the values that land as it is derived again. */
      const fieldSays = (blueprint: string, field: string | null) => {
        const def = field === null ? undefined : this.blueprints.get(blueprint)?.fields[field]
        return !def ? null : isWorked(def) ? 'worked out' : fieldShape(def)
      }
      const sideSays = (blueprint: string, path: string[]) => {
        const side = this.side(blueprint, path)
        if (side.part === 'owner') watch(blueprint, OWNER, false)
        else if (side.field !== null && this.blueprints.get(blueprint)?.fields[side.field]) watch(blueprint, side.field, !side.own)
        return fieldSays(blueprint, side.field)
      }
      const prints = new Map<string, string>()
      const hash = (says: unknown) => createHash('sha256').update(stable(says)).digest('hex').slice(0, 16)
      for (const rule of this.cache) {
        const where = parseWhere(rule.match.where)
        const def = this.blueprints.get(rule.blueprint)?.relations[rule.relation]
        prints.set(ruleSource(rule), hash([rule.blueprint, rule.relation, rule.match, def?.target ?? null, !!def?.many, sideSays(rule.blueprint, where.source), sideSays(rule.match.target, where.target)]))
      }
      for (const d of this.inherited()) {
        const cases = inheritCases(d.def).map((c) => {
          let ways: unknown = null
          if (c.path) {
            try {
              const hops = parsePath(c.path)
              const holders = hops.map((hop) => list.filter((bp) => bp.relations[hop.relation] && (!hop.from || hop.from === bp.id)).map((bp) => bp.id).sort())
              ways = [holders, this.kindsAlong(d.blueprint, hops).map((kinds) => [...kinds].sort())]
            } catch {
              ways = 'does not parse'
            }
          }
          return [c, c.path ? ways : this.fixedTarget(d.def.target, c.target!)]
        })
        const reads = this.reading(d)
        if (reads) {
          conditions.set(inheritSource(d), reads)
          for (const field of reads.stored) watch(d.blueprint, field, false)
          for (const field of reads.worked) watch(d.blueprint, field, true)
        }
        prints.set(inheritSource(d), hash([d.def.target, !!d.def.many, cases, reads && [...reads.stored, ...reads.worked].sort().map((field) => [field, fieldSays(d.blueprint, field)])]))
      }
      const watches = [...watched].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, w]) => w)
      this.printed = { at, model: hash([...prints].sort(([a], [b]) => (a < b ? -1 : 1))), prints, watches, conditions }
    }
    return this.printed
  }

  /** What the conditions of an inherited relation read of the entity itself. Null where it has none. */
  private reading(d: Inherited): Reading | null {
    const cases = inheritCases(d.def).filter((c) => c.when)
    if (!cases.length) return null
    const out: Reading = { stored: new Set(), worked: new Set(), shown: false }
    const fields = this.blueprints.get(d.blueprint)?.fields ?? {}
    const anything = () => {
      out.stored.add(ANYTHING)
      out.worked.add(ANYTHING)
      out.shown = true
    }
    const value = (named: string) => {
      const name = named.startsWith('fields.') ? named.slice(7) : named
      const def = named.startsWith('$') ? undefined : fields[name]
      // A health check's answer is stored on no layer: it stands in the derived row, as a worked-out value does.
      if (def) return void (isWorked(def) || def.type === 'healthcheck' ? out.worked : out.stored).add(name)
      const meta = named.replace(/^\$/, '')
      if (named.startsWith('fields.') || meta === 'key' || meta === 'blueprint' || meta === 'createdAt') return
      if (meta === 'owner') out.stored.add(OWNER)
      else if (meta === 'title' || meta === 'state') out.shown = true
      else if (META_FIELDS.has(meta)) anything()
    }
    const walk = (f: Filter): void => {
      if ('and' in f) f.and.forEach(walk)
      else if ('or' in f) f.or.forEach(walk)
      else if ('not' in f) walk(f.not)
      else if ('field' in f) value(f.field)
      else if ('relation' in f) out.worked.add(RELATIONS)
      else anything()
    }
    for (const c of cases) walk(c.when!)
    return out
  }

  /**
   * Takes up where the last pass on this database stopped, whichever hub ran
   * it: what each definition said then, and where its look at the link
   * journal ended, which the pass then reads on from. With no pass to go by,
   * or one of a release that kept no prints, nothing is known and every link
   * is worked out.
   */
  private async takeUp(): Promise<void> {
    const state = (await this.db.query<{ model: string; horizon: string; looked_at: Date; all_at: Date; prints: Record<string, string> | null }>('SELECT model, horizon, looked_at, all_at, prints FROM relink_state')).rows[0]
    // What this hub holds of the rules' sides is as old as its own last look, not as the one it takes up from.
    this.sides.clear()
    this.readSince.clear()
    this.pending = []
    this.watching = null
    if (!state?.prints || state.prints.model !== state.model) {
      this.kept = null
      this.keptModel = null
      this.seen = null
      return
    }
    const { model, ...prints } = state.prints
    this.kept = new Map(Object.entries(prints))
    this.keptModel = model!
    this.seen = snapshotAt(state.horizon)
    this.lookedAt = state.looked_at.getTime()
    this.allAt = state.all_at.getTime()
    this.log.info('re-link taken up where the last pass stopped', { lookedAt: state.looked_at })
  }

  /** Keeps where a pass stopped reading, so a hub that starts next takes up from there. The prints name the model they are of: a release that knows none of them leaves them behind as it writes another. */
  private async keep(model: string, seen: string, began: number): Promise<void> {
    if (!this.kept) return
    const prints = this.keptModel === model ? null : JSON.stringify({ ...Object.fromEntries(this.kept), model })
    await this.db.query(
      `INSERT INTO relink_state (id, model, horizon, looked_at, all_at, prints) VALUES (true, $1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET model = EXCLUDED.model, horizon = EXCLUDED.horizon, looked_at = EXCLUDED.looked_at, all_at = EXCLUDED.all_at, prints = coalesce(EXCLUDED.prints, relink_state.prints)`,
      [model, horizonOf(seen), new Date(began), new Date(this.allAt), prints],
    )
    this.keptModel = model
    this.keptAt = began
  }

  /** Lets go of every link whose rule or inherited relation is gone, or now fills another relation. */
  private async sweep(): Promise<void> {
    const live = [...this.cache.map((r) => ['rule', ruleSource(r), r.blueprint, r.relation]), ...this.inherited().map((d) => ['inherited', inheritSource(d), d.blueprint, d.relation])]
    const col = (i: number) => live.map((l) => l[i])
    const gone = await this.db.tx(async (client) => {
      const rows = await client.query<{ blueprint: string; key: string; target_blueprint: string; target_key: string }>(
        `DELETE FROM relations r WHERE r.layer IN ('rule', 'inherited')
           AND NOT EXISTS (SELECT 1 FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS l(layer, source, blueprint, relation) WHERE l.layer = r.layer AND l.source = r.source AND l.blueprint = r.blueprint AND l.relation = r.relation)
         RETURNING r.blueprint, r.key, r.target_blueprint, r.target_key`,
        [col(0), col(1), col(2), col(3)],
      )
      await this.queue.enqueue(client, rows.rows.flatMap((r) => [r, { blueprint: r.target_blueprint, key: r.target_key }]))
      return new Set(rows.rows.flatMap((r) => [r.blueprint, r.target_blueprint]))
    })
    if (!gone.size) return
    this.events.emit({ type: 'estate', blueprints: [...gone] })
    this.log.info('links of a definition that is gone let go', { blueprints: [...gone] })
  }

  private inherited(): Inherited[] {
    return this.blueprints.list().flatMap((bp) =>
      Object.entries(bp.relations)
        .filter(([, def]) => def.inherit)
        .map(([relation, def]) => ({ blueprint: bp.id, relation, def })),
    )
  }

  /**
   * Fills the inherited relations these moves reach, each for the entities
   * they reach alone, and those of `afresh` for every entity. What one
   * relation fills is journalled as any link is, so the next round reads it,
   * until a round changes nothing. How many fills it made.
   */
  private async inheritMoved(moves: Moved[], conditions: ReadonlyMap<string, Reading>, afresh: ReadonlySet<string> = new Set()): Promise<number> {
    const defs = this.inherited()
    let filled = 0
    for (let round = 0; round < ROUNDS; round++) {
      if (!moves.length && !(round === 0 && afresh.size)) break
      let changed = false
      for (const d of defs) {
        const source = inheritSource(d)
        try {
          const only = round === 0 && afresh.has(source) ? null : await this.movedUnder(d, moves, conditions.get(source) ?? null)
          if (only && !only.length) continue
          filled++
          changed = (await timed('rules.inherit', () => this.inherit(d.blueprint, d.relation, d.def, only))) || changed
        } catch (error) {
          this.log.error('relation inheritance failed', { blueprint: d.blueprint, relation: d.relation, error })
        }
      }
      if (!changed) break
      moves = await this.lookAgain()
    }
    return filled
  }

  /** The key a case's fixed target names now: a definition is text, and the entity it names may have been folded or merged since it was written. */
  private fixedTarget(blueprint: string, key: string): string {
    return this.blueprints.refOf({ blueprint, key }).key
  }

  /**
   * The keys of the entities whose inherited relation these moves may have
   * changed: the entity itself came, went, or had the relation set or
   * cleared, or a link moved, or an entity came or went, somewhere along a
   * path it inherits by. Each is found by walking the path back, over the
   * links as they stand, from where the move is: the entity holding a link
   * that moved still reaches back to whoever read through it. A relation
   * with a case that reads the entity's values (`when`) also names each
   * entity one of those values moved on. It may name an entity nothing
   * changed for, never miss one. Null is every entity.
   */
  private async movedUnder(d: Inherited, looked: Moved[], reads: Reading | null): Promise<string[] | null> {
    const keys = new Set<string>()
    if (reads)
      for (const m of looked) {
        if (!m.shown || m.blueprint !== d.blueprint) continue
        if (m.fields ? m.fields.some((f) => reads.stored.has(f) || reads.worked.has(f)) : reads.shown) keys.add(m.key)
      }
    const moves = looked.filter((m) => !m.shown)
    if (!moves.length) return keys.size > WHOLE ? null : [...keys]
    for (const m of moves) if (m.blueprint === d.blueprint && (m.relation === null || m.relation === d.relation)) keys.add(m.key)
    for (const c of inheritCases(d.def)) {
      if (!c.path) {
        // A fixed target that came or went moves every entity that falls through to it.
        const fixed = this.fixedTarget(d.def.target, c.target!)
        if (moves.some((m) => m.relation === null && m.blueprint === d.def.target && (m.key === fixed || m.key === c.target))) return null
        continue
      }
      let hops: Hop[]
      try {
        hops = parsePath(c.path)
      } catch {
        return null
      }
      const kinds = this.kindsAlong(d.blueprint, hops)
      // By place on the path (0 is the entity itself), the entities a move stands at.
      const at: Map<string, EntityRef>[] = kinds.map(() => new Map())
      const stand = (place: number, blueprint: string, key: string): void => {
        if (kinds[place]!.has(blueprint)) at[place]!.set(`${blueprint}:${key}`, { blueprint, key })
      }
      for (const m of moves) {
        if (m.relation === null) {
          for (let place = 1; place < kinds.length; place++) stand(place, m.blueprint, m.key)
          continue
        }
        if (m.targetBlueprint === null || m.targetKey === null) continue
        // A link a hop steps along stands at the place the hop steps from: its holder going out, what it points at going in.
        for (const [i, hop] of hops.entries()) {
          if (hop.relation !== m.relation) continue
          if (hop.incoming) stand(i, m.targetBlueprint, m.targetKey)
          else stand(i, m.blueprint, m.key)
        }
      }
      let carried = new Map<string, EntityRef>()
      for (let place = hops.length; place >= 1; place--) {
        const from = new Map([...carried, ...at[place]!])
        carried = await this.back(hops[place - 1]!, [...from.values()], kinds[place - 1]!)
        if (carried.size > WHOLE) return null
      }
      for (const ref of [...carried.values(), ...at[0]!.values()]) keys.add(ref.key)
    }
    return keys.size > WHOLE ? null : [...keys]
  }

  /** The blueprints an entity at each place on a path from `from` may be of: place 0 is `from` itself. */
  private kindsAlong(from: string, hops: Hop[]): Set<string>[] {
    const kinds = [new Set([from])]
    for (const hop of hops) {
      const before = kinds.at(-1)!
      const next = new Set<string>()
      for (const bp of this.blueprints.list()) {
        const def = bp.relations[hop.relation]
        if (!def) continue
        if (hop.incoming) {
          if (before.has(def.target) && (!hop.from || hop.from === bp.id)) next.add(bp.id)
        } else if (before.has(bp.id)) next.add(def.target)
      }
      kinds.push(next)
    }
    return kinds
  }

  /** One hop walked backwards: the entities of `kinds` that step along `hop` to one of `refs`, over every link as it stands, whichever layer holds it and whatever state its ends are in. */
  private async back(hop: Hop, refs: EntityRef[], kinds: Set<string>): Promise<Map<string, EntityRef>> {
    const out = new Map<string, EntityRef>()
    if (!refs.length || !kinds.size) return out
    // Going out, a hop steps from the holder of a link to what it points at; going in, the other way.
    const [near, far] = hop.incoming ? ['target_', ''] : ['', 'target_']
    const rows = await this.db.query<{ blueprint: string; key: string }>(
      `SELECT DISTINCT r.${near}blueprint AS blueprint, r.${near}key AS key FROM relations r
       WHERE (r.${far}blueprint, r.${far}key) IN (SELECT * FROM unnest($1::text[], $2::text[])) AND r.relation = $3 AND r.${near}blueprint = ANY($4::text[])`,
      [refs.map((r) => r.blueprint), refs.map((r) => r.key), hop.relation, [...kinds]],
    )
    for (const r of rows.rows) out.set(`${r.blueprint}:${r.key}`, r)
    return out
  }

  /**
   * Fills one inherited relation: for every entity of the blueprint, or,
   * given `only`, for the entities of those keys alone. It reads the keys,
   * which of them have the relation set by something else, and the links
   * along each path; an entity's values only where a case asks of them.
   */
  private async inherit(blueprint: string, relation: string, def: RelationDef, only: string[] | null = null): Promise<boolean> {
    const started = performance.now()
    let read = 0
    const cases = inheritCases(def)
    const keys = (
      await this.db.query<{ key: string }>(`SELECT key FROM entities WHERE blueprint = $1 AND state IN ('active', 'missing')${only ? ' AND key = ANY($2::text[])' : ''}`, only ? [blueprint, only] : [blueprint])
    ).rows.map((r) => r.key)
    // An entity whose relation is set by a rule, a source, a person, or git keeps what it has.
    const direct = new Set(
      (
        await this.db.query<{ key: string }>(
          `SELECT DISTINCT key FROM relations WHERE blueprint = $1 AND relation = $2 AND layer <> 'inherited'${only ? ' AND key = ANY($3::text[])' : ''}`,
          only ? [blueprint, relation, only] : [blueprint, relation],
        )
      ).rows.map((r) => r.key),
    )
    const open = keys.filter((key) => !direct.has(key))
    // A case's condition reads the entity's values, derived ones too: they are read only for a relation that has one.
    const values = cases.some((c) => c.when) ? new Map((await this.valued({ blueprint, relation, def }, only && open)).map((e) => [e.key, e])) : null
    // Each entity takes the first case it matches that reaches a target; one that reaches nothing passes it to the next.
    const wanted = new Set<string>()
    const taken: number[] = []
    let rest = open
    for (const c of cases) {
      const fits = c.when ? rest.filter((key) => { const e = values?.get(key); return !!e && matches(e, c.when!) }) : rest
      const reached = new Set<string>()
      if (fits.length && c.path) {
        const ends = await reachAlong(this.db, this.blueprints, fits.map((key) => `${blueprint}:${key}`), parsePath(c.path))
        const prefix = `${def.target}:`
        for (const key of fits) {
          const targets = (ends.get(`${blueprint}:${key}`) ?? []).filter((id) => id.startsWith(prefix))
          read += targets.length
          if (!targets.length) continue
          reached.add(key)
          for (const t of def.many ? targets : targets.slice(0, 1)) wanted.add(`${key}\u0000${def.target}\u0000${t.slice(prefix.length)}`)
        }
      } else if (fits.length && c.target) {
        const target = this.fixedTarget(def.target, c.target)
        const there = (await this.reader.rowsFor([{ blueprint: def.target, key: target }], false)).length > 0
        if (!there) this.log.warn('inherited relation names a target that does not exist', { blueprint, relation, target: `${def.target}:${c.target}` })
        else
          for (const key of fits) {
            reached.add(key)
            wanted.add(`${key}\u0000${def.target}\u0000${target}`)
          }
      }
      taken.push(reached.size)
      rest = rest.filter((key) => !reached.has(key))
    }
    const source = inheritSource({ blueprint, relation })
    const current = await this.db.query<{ key: string; target_blueprint: string; target_key: string }>(`SELECT key, target_blueprint, target_key FROM relations WHERE layer = $1 AND source = $2${only ? ' AND blueprint = $3 AND key = ANY($4::text[])' : ''}`, ['inherited', source, ...(only ? [blueprint, only] : [])])
    const have = new Set(current.rows.map((r) => `${r.key}\u0000${r.target_blueprint}\u0000${r.target_key}`))
    const add = [...wanted].filter((k) => !have.has(k))
    const drop = [...have].filter((k) => !wanted.has(k))
    if (add.length || drop.length) {
      const links = [...drop, ...add].map((k) => [blueprint, ...k.split('\u0000')] as Link)
      await this.db.tx((client) => relink(client, this.queue, { blueprint, relation, layer: 'inherited', source }, links.slice(0, drop.length), links.slice(drop.length)))
      this.events.emit({ type: 'estate', blueprints: [blueprint] })
    }
    this.ledger.note('relink', relinkName(blueprint, relation, 'inherit'), { calls: 1, ms: performance.now() - started, rows: keys.length + read, extra: add.length + drop.length })
    this.log.info('relation inherited', { blueprint, relation, asked: only ? only.length : 'every entity', cases: taken, entities: keys.length, setDirectly: keys.length - open.length, unmatched: rest.length, inherited: wanted.size, added: add.length, dropped: drop.length })
    return add.length + drop.length > 0
  }

  /** The entities a relation's conditions are judged on, every one or those of `keys`: their stored values alone where the conditions read no other. */
  private valued(d: Inherited, keys: string[] | null): Promise<Entity[]> {
    if (!keys) return this.entities(d.blueprint)
    if (d.blueprint.startsWith(RESERVED_PREFIX) || this.reading(d)?.worked.size) return this.reader.hydrated(keys.map((key) => ({ blueprint: d.blueprint, key })))
    return this.reader.stored(d.blueprint, keys)
  }

  /**
   * Works a rule's links out. A person's save of one gives no `at`: every
   * link is worked out over its sides read afresh, and shows as the save
   * answers. A pass gives the sides it holds and the sources to look at, and
   * leaves what it linked to the derive queue.
   */
  evaluate(rule: RelationRule, at?: At): Promise<{ matched: number; unmatched: number; changed: boolean }> {
    return timed('rules.evaluate', () => this.evaluateRule(rule, at))
  }

  private async evaluateRule(rule: RelationRule, at?: At): Promise<{ matched: number; unmatched: number; changed: boolean }> {
    const started = performance.now()
    const [from, to] = this.sidesOf(rule)
    const [sources, targets] = at?.sides ?? [await this.wholeSide(from), await this.wholeSide(to)]
    const only = at?.only ?? null
    const many = !!this.blueprints.get(rule.blueprint)?.relations[rule.relation]?.many
    const wanted = new Set<string>()
    let looked = 0
    let matched = 0
    // A relation that holds one target and finds several has no evidence for any of them: it links none, rather than whichever
    // the read happened to list first, and says so.
    const ambiguous: { source: string; targets: string[] }[] = []
    for (const key of only ?? sources.keys()) {
      const s = sources.get(key)
      if (!s) continue
      looked++
      const seen = new Set<string>()
      // A list on either side matches on any one of its members: a person with several addresses is found by each. On the
      // source side it is also an order of preference: for a relation that holds one target, the first member that finds
      // anything decides, so a specific name ahead of a general one wins. A relation that holds several takes every hit.
      for (const m of s.members) {
        for (const t of targets.with(m)) seen.add(t)
        if (!many && seen.size) break
      }
      let hits = [...seen]
      if (!hits.length) continue
      if (!many && hits.length > 1) {
        // A target its source no longer sees is weaker evidence than one it does: one still seen among them is the one.
        const current = hits.filter((t) => targets.get(t)?.active)
        if (current.length !== 1) {
          ambiguous.push({ source: key, targets: hits.sort() })
          continue
        }
        hits = current
      }
      matched++
      for (const t of hits) wanted.add(`${rule.blueprint}\u0000${key}\u0000${rule.match.target}\u0000${t}`)
    }
    if (ambiguous.length) this.log.warn('rule matched several targets for one relation, linked none', { rule: rule.id, sources: ambiguous.length, first: ambiguous.slice(0, 5) })
    const source = ruleSource(rule)
    const current = await this.db.query<{ blueprint: string; key: string; target_blueprint: string; target_key: string }>(
      `SELECT blueprint, key, target_blueprint, target_key FROM relations WHERE layer = 'rule' AND source = $1${only ? ' AND blueprint = $2 AND relation = $3 AND key = ANY($4::text[])' : ''}`,
      only ? [source, rule.blueprint, rule.relation, [...only]] : [source],
    )
    const have = new Set(current.rows.map((r) => `${r.blueprint}\u0000${r.key}\u0000${r.target_blueprint}\u0000${r.target_key}`))
    const add = [...wanted].filter((k) => !have.has(k))
    const drop = [...have].filter((k) => !wanted.has(k))
    if (add.length || drop.length) {
      const ends = (list: string[]) => list.map((k) => k.split('\u0000') as Link)
      await this.db.tx((client) => relink(client, this.queue, { blueprint: rule.blueprint, relation: rule.relation, layer: 'rule', source }, ends(drop), ends(add)))
      if (!at) await this.queue.inline(endsOf([...ends(drop), ...ends(add)]))
      this.events.emit({ type: 'estate', blueprints: [rule.blueprint] })
    }
    const unmatched = looked - matched
    this.ledger.note('relink', relinkName(rule.blueprint, rule.relation, 'rule'), { calls: 1, ms: performance.now() - started, rows: only ? looked + current.rows.length : sources.size + targets.size, extra: add.length + drop.length })
    this.log.info('rule evaluated', { rule: rule.id, asked: only ? only.size : 'every source', sources: looked, matched, unmatched, ambiguous: ambiguous.length, added: add.length, dropped: drop.length })
    return { matched, unmatched, changed: add.length + drop.length > 0 }
  }
}

/** One relation as `[blueprint, key, target blueprint, target key]`. */
type Link = [string, string, string, string]

/** Both ends of each link, each once. */
function endsOf(links: Link[]): EntityRef[] {
  return [...new Map(links.flatMap(([blueprint, key, targetBlueprint, targetKey]) => [{ blueprint, key }, { blueprint: targetBlueprint, key: targetKey }]).map((r) => [entityId(r), r])).values()]
}

/**
 * Removes and adds one rule's or one inherited relation's links, each list in
 * one statement. What is removed was read with this source, and a link's
 * key names one row, so the source is not asked again here.
 */
async function relink(client: Queryable, queue: Queue, at: { blueprint: string; relation: string; layer: 'rule' | 'inherited'; source: string }, drop: Link[], add: Link[]): Promise<void> {
  const col = (list: Link[], i: number) => list.map((l) => l[i])
  // Both ends of every link that moved: the owner's relation and the target's incoming side.
  await queue.enqueue(client, [...drop, ...add].flatMap((l) => [{ blueprint: l[0], key: l[1] }, { blueprint: l[2], key: l[3] }]))
  if (drop.length) {
    await client.query(
      `DELETE FROM relations r USING unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS v(blueprint, key, target_blueprint, target_key)
       WHERE r.blueprint = v.blueprint AND r.key = v.key AND r.relation = $5 AND r.layer = $6 AND r.target_blueprint = v.target_blueprint AND r.target_key = v.target_key`,
      [col(drop, 0), col(drop, 1), col(drop, 2), col(drop, 3), at.relation, at.layer],
    )
  }
  if (add.length) {
    await client.query(
      `INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key)
       SELECT v.blueprint, v.key, $5, $6, $7, v.target_blueprint, v.target_key FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS v(blueprint, key, target_blueprint, target_key)
       ON CONFLICT DO NOTHING`,
      [col(add, 0), col(add, 1), col(add, 2), col(add, 3), at.relation, at.layer, at.source],
    )
  }
}
