// What each person owns, walked once and then moved in place. Every path of
// the person setting's `owns` is kept step by step: which entities each step
// reaches, which link from the step before reaches each, and by how many
// routes. The database writes every link that moves, and every entity that
// comes, goes, or is deleted or brought back, to `link_journal`; a look takes
// what no look or walk has read yet and works out again only the entities it
// names, against the database as it stands, a step at a time for every person
// at once. Working one out again twice is the same as once.
//
// A read never waits for a look. Once something moved a look starts behind
// it, one at a time and no sooner than `LOOK_EVERY_MS` after the last, and a
// read of people already walked is given what is known; when a look moves what
// someone owns, the hub says which kinds moved, so the pages showing them read
// again. The one read that waits is the caller's own after their own write: it
// waits for a look that read the write, `OWN_WRITE_MS` at most. A person never
// walked is walked at once, beside any look or other walk.

import { AsyncLocalStorage } from 'node:async_hooks'
import { entityId, type EntityRef, type OwnsPath } from '../shared/model.ts'
import { parsePath, type Hop } from '../shared/filter.ts'
import type { Blueprints } from './blueprints.ts'
import { spendingDb, type Db, type DbSpent } from './db.ts'
import { JOURNAL_MS, STALE_MS, journalAfter, journalHorizon, journalSnapshot } from './journal.ts'
import type { Logger } from './log.ts'
import { stepsAlongMany, type Step, type StepAsk } from './links.ts'
import { timed } from './metrics.ts'

/** How long a read after the caller's own write waits for a look that read it, before it is given what was known. */
export const OWN_WRITE_MS = 500
/** The least time between the starts of two looks: what moves meanwhile is read by the next one, together. */
export const LOOK_EVERY_MS = 100
/**
 * The connections the walks and looks of a hub have of their own: a page waits
 * for them, so they never queue behind a slow read. A walk or a look holds one
 * at a time, a depth a statement.
 */
export const WALK_CONNECTIONS = 3
/** How many first walks run at once: the rest of those connections is kept for the look, which a read after a write waits for. */
const WALK_AT_ONCE = WALK_CONNECTIONS - 1
/** A first walk this slow is logged at info, with where its time went depth by depth. */
const SLOW_WALK_MS = 250
/** A look this slow is logged at info, with where its time went. */
const SLOW_LOOK_MS = 1000
/** A person nobody asked about for this long is let go, so a look moves only what someone still reads; asked again, they are walked afresh. */
export const IDLE_MS = 10 * 60_000

/** What a request waited on for what people own: a look, a first walk of the caller, of someone else, or of many at once. */
export type WaitedOn = 'look' | 'self' | 'others' | 'batch'

/** What one request waited for what people own, summed over every read it made. */
export interface OwnershipWait {
  /** The whole time its reads of what people own took. */
  ms: number
  /** By what it waited on, the time it waited. */
  on: Record<WaitedOn, number>
  /** How many people its reads asked about, and how many of them were walked for the first time. */
  people: number
  walked: number
  /** How long the longest look it waited on took, or else the last look the hub finished. */
  lookMs: number
  /** Of the first walks it waited on, the time their reads waited for a database connection, the time their own statements ran, and how many they sent. */
  walk: DbSpent
}

interface Waiting extends OwnershipWait {
  /** The person the request is for, by lowercase sign-in address, when it is a person's. */
  asker: () => string | undefined
}
const waiting = new AsyncLocalStorage<Waiting>()

/**
 * Runs a request's work counting what it waits for on what people own, and
 * gives that beside its result. `asker` names the person the request is for:
 * a write they make is read by their next read before it answers.
 */
export async function countingOwnershipWait<T>(work: () => Promise<T>, asker: () => string | undefined = () => undefined): Promise<{ value: T; waited: OwnershipWait }> {
  const tally: Waiting = { ms: 0, on: { look: 0, self: 0, others: 0, batch: 0 }, people: 0, walked: 0, lookMs: 0, walk: { queuedMs: 0, runMs: 0, statements: 0 }, asker }
  const value = await waiting.run(tally, work)
  const { asker: _asker, ...waited } = tally
  return { value, waited }
}

/** The person the request under way is for, by lowercase sign-in address, if any. */
export function askingNow(): string | undefined {
  return waiting.getStore()?.asker()?.toLowerCase()
}

/**
 * A path walked from each person whose ends are not theirs: they open one
 * blueprint to them, as its rule's `owners.through` says. It is an owns path
 * with the way back from what it ends on to the blueprint's entities.
 */
export interface OpensPath {
  path: string
  /** The blueprint whose entities it ends on. */
  opens: string
}

/** A path as it is walked: an owns path, whose ends are the person's, or one that opens a blueprint to them. */
type Walked = (OwnsPath & { opens?: undefined }) | (OpensPath & { as?: undefined })

/** What one person owns, and what is opened to them through it. */
export interface Owning {
  /** Every entity an owns path ends at, with the roles of every path that does. */
  ids: ReadonlyMap<string, string[]>
  /** By blueprint, the entities a path that opens it ends at. */
  opened: ReadonlyMap<string, ReadonlySet<string>>
}

/**
 * One hop of the paths, shared by every path that starts alike: the paths are
 * a tree from the person, so what several paths share is walked and moved once.
 */
interface Node {
  /** Its place in the tree's nodes; 0 is the person. */
  at: number
  /** The hop that reaches it from its parent; null for the person. */
  hop: Hop | null
  parent: number
  children: number[]
}

/** Every path walked, as one tree from the person. */
interface Tree {
  nodes: Node[]
  /** By depth from 1, the nodes at it. */
  levels: number[][]
  /** Each path and the node it ends at. */
  ends: { path: Walked; node: number }[]
  /** The nodes an owns path ends at. */
  owning: Set<number>
  /** By blueprint, the nodes a path that opens it ends at. */
  opens: Map<string, number[]>
}

/** The paths as a tree: a hop two paths reach the same way is one node. */
function treeOf(paths: Walked[]): Tree {
  const nodes: Node[] = [{ at: 0, hop: null, parent: -1, children: [] }]
  const depth = [0]
  const known = new Map<string, number>()
  const ends = paths.map((path) => {
    let at = 0
    for (const hop of parsePath(path.path)) {
      const key = `${at}\n${hop.incoming ? '<-' : ''}${hop.from ?? ''}:${hop.relation}`
      let next = known.get(key)
      if (next === undefined) {
        next = nodes.length
        nodes.push({ at: next, hop, parent: at, children: [] })
        depth.push(depth[at]! + 1)
        nodes[at]!.children.push(next)
        known.set(key, next)
      }
      at = next
    }
    return { path, node: at }
  })
  const levels: number[][] = []
  for (const n of nodes) if (n.at) (levels[depth[n.at]! - 1] ??= []).push(n.at)
  const owning = new Set(ends.filter((e) => !e.path.opens).map((e) => e.node))
  const opens = new Map<string, number[]>()
  for (const e of ends) if (e.path.opens) opens.set(e.path.opens, [...(opens.get(e.path.opens) ?? []), e.node])
  return { nodes, levels, ends, owning, opens }
}

interface Fact {
  person: EntityRef
  /** When someone last asked what this person owns. */
  asked: number
  /** By node, each entity reached and by how many routes. Node 0 is the person. */
  steps: Map<string, number>[]
  /** By node, each entity reached and the entities at its parent it is reached from. */
  from: Map<string, Set<string>>[]
  /** By node, each entity at its parent and the entities it reaches here. */
  to: Map<string, Set<string>>[]
  /** Every entity a path ends at, with the roles of every path that does: replaced, never changed, when it moves. */
  ids: Map<string, string[]>
  /** By blueprint, what a path that opens it ends at: replaced, never changed, when it moves. */
  opened: Map<string, Set<string>>
}

/** By node, by person, the entities there whose routes are counted again. */
type Due = Map<number, Map<Fact, Set<string>>>

/** A look asked for and not yet started, which every later asker shares. */
interface Asked {
  done: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

export class Ownership {
  private readonly db: Db
  private readonly blueprints: Blueprints
  private readonly log: Logger
  /** Told the kinds whose entities a look moved into or out of what someone owns or is opened to. */
  private readonly onMoved: (blueprints: string[]) => void
  private paths: Walked[] = []
  /** The paths as one tree from the person: what several share is walked and moved once. */
  private tree: Tree = treeOf([])
  /** Everyone kept walked along the tree, and who reaches what. */
  private held = new Kept(this.tree)
  /** What the model says of every hop the paths take, as text: a walk stands while it reads the same. */
  private reads = ''
  /**
   * Snapshots every kept fact was brought past: what each of them showed is
   * read no more. A row is read again until every one of them shows it.
   */
  private seen: string[] = []
  private lookedAt = 0
  /** Counts up whenever what was walked is forgotten: a walk begun before then keeps nothing. */
  private generation = 0
  /** Whether the hub heard that links or entities moved since the last look began: only then is there anything to read. */
  private dirty = true
  /** Counts every time the hub heard that something moved. */
  private movedSeq = 0
  /** The count of what moved that the last look to end began reading after: what moved up to it is read. */
  private covered = 0
  /** By lowercase address, the count of what moved as the person's own write committed, until a look reads it. */
  private readonly writes = new Map<string, number>()
  /** The look under way, if any. Only one runs at a time. */
  private looking: Promise<void> | null = null
  private lookStarted = 0
  /** How long the last look to end took. */
  private lookMs = 0
  private next: Asked | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Snapshots of walks that finished while a look ran: the look's own reads do not cover what those walks did not see. */
  private floor: string[] = []
  /** By person, the first walk under way or waiting that walks them, which their next read shares, ending in what it spent on the database. */
  private readonly walking = new Map<string, Promise<DbSpent>>()
  /** The walk that waits to start, which everyone who asks meanwhile joins. */
  private forming: { members: Map<string, EntityRef>; start: () => void; done: Promise<DbSpent> } | null = null
  /** How many walks are under way. */
  private walks = 0

  constructor(db: Db, blueprints: Blueprints, log: Logger, onMoved: (blueprints: string[]) => void = () => {}) {
    this.db = db
    this.blueprints = blueprints
    this.log = log
    this.onMoved = onMoved
  }

  /**
   * The paths every person owns by, and those that open a blueprint to them,
   * given again whenever the model may have moved. Everything walked is
   * forgotten only when they change, or when the model moved what they read:
   * which blueprints hold each hop's relation, and what it points at. Any
   * other change of the model leaves every walk as it was.
   */
  setPaths(owns: OwnsPath[], opens: OpensPath[] = []): void {
    const paths: Walked[] = [...owns.map((p) => ({ path: p.path, ...(p.as ? { as: p.as } : {}) })), ...opens.map((p) => ({ path: p.path, opens: p.opens }))]
    const same = paths.length === this.paths.length && paths.every((p, i) => p.path === this.paths[i]!.path && p.as === this.paths[i]!.as && p.opens === this.paths[i]!.opens)
    const tree = same ? this.tree : treeOf(paths)
    const reads = this.readsOf(tree)
    if (same && reads === this.reads) return
    this.paths = paths
    this.tree = tree
    this.reads = reads
    this.forget()
  }

  /**
   * Told when a write that may move a link or an entity's state committed:
   * a look starts behind it. Every writer says so as it commits, and another
   * hub's writes are heard through the bridge. A person's own write, told in
   * their request, is read by their next read before it answers.
   */
  moved(): void {
    this.dirty = true
    this.movedSeq++
    const who = askingNow()
    if (who) this.writes.set(who, this.movedSeq)
    if (this.held.facts.size) void this.fresh()
  }

  /** Forgets everything walked: the next read walks afresh. For a change to the model, which every path reads. */
  forget(): void {
    if (this.held.facts.size) this.log.info('what people own is walked afresh', { people: this.held.facts.size })
    this.held = new Kept(this.tree)
    this.walking.clear()
    this.seen = []
    this.generation++
  }

  /** How many people are kept walked. */
  get kept(): number {
    return this.held.facts.size
  }

  /** Waits until a look has read everything heard to move before the call. */
  async settled(): Promise<void> {
    await this.readTo(this.movedSeq, Infinity)
  }

  /**
   * What each person owns, by the person's id: every entity a path ends at,
   * with the roles of the paths that do, and what is opened to them. People
   * already walked are given what is known, while a look reads what moved
   * behind it; the caller's own write is read first. People never walked are
   * walked at once. `self` is the caller's own entity, when they are among
   * `people`.
   */
  async of(people: EntityRef[], self?: string): Promise<Map<string, Owning>> {
    const began = performance.now()
    const tally = waiting.getStore()
    try {
      if (this.held.facts.size && Date.now() - this.lookedAt > STALE_MS) {
        this.log.info('what people own is walked afresh: the last look at what moved is older than the journal keeps', { people: this.held.facts.size })
        this.held.clear()
        this.seen = []
      }
      if (this.dirty && this.held.facts.size) void this.fresh()
      const missing = this.unwalked(people)
      const wrote = this.ownWrite()
      const [walked] = await Promise.all([missing.length ? this.counted(this.walkFirst(missing), missing.length > 1 ? 'batch' : entityId(missing[0]!) === self ? 'self' : 'others') : null, wrote ? this.counted(this.readTo(wrote, OWN_WRITE_MS), 'look') : null])
      // A look lets go of people nobody asked about lately, perhaps one asked about meanwhile.
      const dropped = this.unwalked(people)
      const again = dropped.length ? await this.counted(this.walkFirst(dropped), dropped.length > 1 ? 'batch' : 'others') : null
      if (tally) for (const spent of [walked, again]) if (spent) {
        tally.walk.queuedMs += spent.queuedMs
        tally.walk.runMs += spent.runMs
        tally.walk.statements += spent.statements
      }
      if (tally) {
        tally.people += people.length
        tally.walked += missing.length + dropped.length
      }
      const now = Date.now()
      return new Map(people.map((p) => {
        const fact = this.held.facts.get(entityId(p))
        if (fact) fact.asked = now
        return [entityId(p), { ids: fact?.ids ?? new Map(), opened: fact?.opened ?? new Map() }]
      }))
    } finally {
      if (tally) {
        tally.ms += performance.now() - began
        tally.lookMs = Math.max(tally.lookMs, this.lookMs)
      }
    }
  }

  /** Adds the time `work` takes to what the request under way waited on. */
  private async counted<T>(work: Promise<T>, on: WaitedOn): Promise<T> {
    const began = performance.now()
    try {
      return await work
    } finally {
      const tally = waiting.getStore()
      if (tally) tally.on[on] += performance.now() - began
    }
  }

  /** The count of what moved at the caller's own write that no look has read yet, if any. */
  private ownWrite(): number | null {
    const who = askingNow()
    const at = who ? this.writes.get(who) : undefined
    if (at === undefined) return null
    if (at > this.covered) return at
    this.writes.delete(who!)
    return null
  }

  /** Waits, `ms` at most, until a look that began after what moved at `seq` has ended. Whether one did. */
  private async readTo(seq: number, ms: number): Promise<boolean> {
    const until = performance.now() + ms
    while (this.covered < seq && this.held.facts.size) {
      const look = this.next?.done ?? this.looking ?? this.fresh(true)
      if (!look) return true
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = Number.isFinite(until) ? new Promise<'late'>((done) => (timer = setTimeout(() => done('late'), Math.max(0, until - performance.now())))) : null
      const won = await Promise.race([look.then(() => 'looked' as const, () => 'failed' as const), ...(late ? [late] : [])])
      clearTimeout(timer)
      if (won === 'late') {
        this.log.info('gave what people owned before the caller\'s own write: the look that reads it takes longer', { waitedMs: ms, lookMs: this.lookMs })
        return false
      }
      if (won === 'failed') return false
    }
    return true
  }

  /** The people of these never walked, or let go since, each once. */
  private unwalked(people: EntityRef[]): EntityRef[] {
    return [...new Map(people.filter((p) => !this.held.facts.has(entityId(p))).map((p) => [entityId(p), p])).values()]
  }

  /**
   * Walks people never walked. A person whose walk is under way or waiting
   * shares it; the rest join the walk that waits to start, so however many
   * ask at once, as when a hub starts and every page reconnects, they are
   * walked together in a few walks, never one a person. Neither waits for a
   * look. What the walks it waited on spent on the database.
   */
  private walkFirst(people: EntityRef[]): Promise<DbSpent> {
    const waits = new Set<Promise<DbSpent>>()
    const fresh: EntityRef[] = []
    for (const p of people) {
      const under = this.walking.get(entityId(p))
      if (under) waits.add(under)
      else fresh.push(p)
    }
    if (fresh.length) waits.add(this.join(fresh))
    return Promise.all(waits).then((spent) => spent.reduce((all, s) => ({ queuedMs: all.queuedMs + s.queuedMs, runMs: all.runMs + s.runMs, statements: all.statements + s.statements }), { queuedMs: 0, runMs: 0, statements: 0 }))
  }

  /** Puts people in the walk that waits to start, and starts it when a walk may. */
  private join(people: EntityRef[]): Promise<DbSpent> {
    let batch = this.forming
    if (!batch) {
      let start!: () => void
      const ready = new Promise<void>((go) => (start = go))
      const members = new Map<string, EntityRef>()
      // Outside the request: what the walk does is no part of it. The paths are the ones that stand as it starts.
      const done: Promise<DbSpent> = ready
        .then(() => {
          const gen = this.generation
          const tree = this.tree
          return waiting.exit(() => spendingDb(() => timed('ownership.walk', () => this.build([...members.values()], gen, tree))))
        })
        .then((r) => r.spent)
        .finally(() => {
          for (const id of members.keys()) if (this.walking.get(id) === done) this.walking.delete(id)
          this.walks--
          this.pump()
        })
      batch = this.forming = { members, start, done }
    }
    for (const p of people) {
      batch.members.set(entityId(p), p)
      this.walking.set(entityId(p), batch.done)
    }
    const done = batch.done
    this.pump()
    return done
  }

  /** Starts the walk that waits, while fewer than `WALK_AT_ONCE` are under way. */
  private pump(): void {
    if (!this.forming || this.walks >= WALK_AT_ONCE) return
    const batch = this.forming
    this.forming = null
    this.walks++
    batch.start()
  }

  /** The look that reads what moved before this call, or null when nothing did. `force` asks for one whatever was heard. */
  private fresh(force = false): Promise<void> | null {
    if (force) this.dirty = true
    if (!this.dirty && Date.now() - this.lookedAt <= STALE_MS) return this.next?.done ?? null
    if (this.next) return this.next.done
    let resolve!: () => void
    let reject!: (error: unknown) => void
    const done = new Promise<void>((res, rej) => {
      resolve = res
      reject = rej
    })
    done.catch(() => {})
    this.next = { done, resolve, reject }
    this.kick()
    return done
  }

  /** Starts the look asked for, once the one under way ended and `LOOK_EVERY_MS` passed since it began. */
  private kick(): void {
    if (!this.next || this.looking || this.timer) return
    const wait = this.lookStarted + LOOK_EVERY_MS - Date.now()
    if (wait > 0) {
      this.timer = setTimeout(() => {
        this.timer = null
        this.kick()
      }, wait)
      this.timer.unref?.()
      return
    }
    const { resolve, reject } = this.next
    this.next = null
    this.lookStarted = Date.now()
    // Outside any request: a look is nobody's, and what it says moved is nobody's write.
    const look = waiting.exit(() => timed('ownership.look', () => this.look())).then(resolve, (error: unknown) => {
      // What moved is read by the next look; a read meanwhile is given what was known.
      this.dirty = true
      this.log.warn('a look at what people own moved failed; what was known is given until the next', { error })
      reject(error)
    })
    this.looking = look
    void look.finally(() => {
      this.looking = null
      this.kick()
    })
  }

  /** Reads what moved since the last look and moves what is kept to match. */
  private async look(): Promise<void> {
    const began = performance.now()
    const { tree } = this.held
    // Cleared before the read: what is heard while it reads is read at the next look.
    this.dirty = false
    const reads = this.movedSeq
    this.floor = []
    const now = Date.now()
    if (this.held.facts.size && now - this.lookedAt > STALE_MS) {
      this.log.info('what people own is walked afresh: the last look at what moved is older than the journal keeps', { people: this.held.facts.size })
      this.held.clear()
      this.seen = []
    }
    let idle = 0
    for (const [id, fact] of [...this.held.facts]) if (now - fact.asked > IDLE_MS) {
      this.held.remove(id)
      idle++
    }
    if (idle) this.log.info('let go of what people own that nobody asked about lately', { people: idle, kept: this.held.facts.size, idleMinutes: IDLE_MS / 60_000 })
    if (!this.held.facts.size) {
      this.seen = []
      this.lookedAt = now
      this.ended(reads, began)
      return
    }
    const { value: { snapshot, moved, touched, kinds }, spent } = await spendingDb(async () => {
      const { snapshot, moved } = await journalAfter(this.db, this.seen)
      const touched = new Set<string>()
      for (const m of moved) {
        touched.add(`${m.blueprint}:${m.key}`)
        if (m.targetBlueprint !== null && m.targetKey !== null) touched.add(`${m.targetBlueprint}:${m.targetKey}`)
      }
      const kinds = touched.size ? await this.move([...touched]) : new Set<string>()
      return { snapshot, moved, touched, kinds }
    })
    // A walk that finished while this look read may not have seen what it read: those rows are read again next time.
    this.seen = [snapshot, ...this.floor]
    this.floor = []
    this.lookedAt = Date.now()
    this.ended(reads, began)
    // Where a look's time went: waiting for a connection, or its own statements.
    const said = { rows: moved.length, touched: touched.size, people: this.held.facts.size, nodes: tree.nodes.length - 1, ms: Math.round(this.lookMs), queuedMs: Math.round(spent.queuedMs), runMs: Math.round(spent.runMs), statements: spent.statements }
    if (this.lookMs >= SLOW_LOOK_MS) this.log.info('a look at what people own moved took long', said)
    else if (moved.length) this.log.debug('looked at what people own moved', said)
    if (kinds.size) this.onMoved([...kinds].sort())
  }

  /** A look ended that read everything heard up to `reads`. */
  private ended(reads: number, began: number): void {
    this.covered = Math.max(this.covered, reads)
    this.lookMs = performance.now() - began
    for (const [who, at] of this.writes) if (at <= this.covered) this.writes.delete(who)
  }

  /** Walks every path from each of these people, a depth at a time for all of them and every path at once. */
  private async build(people: EntityRef[], gen: number, tree: Tree): Promise<void> {
    if (!people.length) return
    const began = performance.now()
    // Taken before the walk: what moves after it is read at the next look, and what the walk already saw is read again harmlessly.
    const snapshot = await journalSnapshot(this.db)
    const facts = people.map((person) => factOf(tree, person))
    /** Where the walk's time went, a depth a statement: how many hops and relations it read, from how many entities, the links it found, and how long it took. */
    const depths: { hops: number; relations: number; from: number; links: number; ms: number }[] = []
    for (const level of tree.levels) {
      const asks = level.map((at): StepAsk => ({ hop: tree.nodes[at]!.hop!, way: 'forward', ids: [...stepUnion(facts, tree.nodes[at]!.parent)] }))
      const stepBegan = performance.now()
      const read = await this.links(asks)
      depths.push({ hops: level.length, relations: new Set(asks.filter((a) => a.ids.length).map((a) => `${a.hop.incoming ? '<-' : ''}${a.hop.relation}`)).size, from: new Set(asks.flatMap((a) => a.ids)).size, links: read.reduce((n, r) => n + r.length, 0), ms: Math.round(performance.now() - stepBegan) })
      for (const [i, at] of level.entries()) {
        const parent = tree.nodes[at]!.parent
        const on = groupBy(read[i]!, (l) => l[0], (l) => l[1])
        for (const f of facts) {
          for (const prev of f.steps[parent]!.keys()) for (const next of on.get(prev) ?? []) linkFact(f, at, prev, next)
          for (const next of f.from[at]!.keys()) f.steps[at]!.set(next, routes(tree, f, at, next))
        }
      }
    }
    // The paths changed while it walked: what it found is of no use.
    if (gen !== this.generation || this.held.tree !== tree) return
    if (!this.seen.length) this.lookedAt = Date.now()
    this.seen.push(snapshot)
    if (this.looking) this.floor.push(snapshot)
    for (const f of facts) {
      f.ids = idsOf(tree, f)
      f.opened = openedOf(tree, f)
      this.held.add(f)
    }
    const ms = performance.now() - began
    const said = { people: facts.length, paths: tree.ends.length, nodes: tree.nodes.length - 1, ms: Math.round(ms), depths, owned: facts.length > 20 ? undefined : facts.map((f) => f.ids.size) }
    if (ms >= SLOW_WALK_MS) this.log.info('a first walk of what people own took long', said)
    else this.log.debug('what people own walked', said)
  }

  /**
   * Works out again, in every kept walk, each of these entities where it can
   * stand in one: what reaches it at each node, and what it reaches at the
   * next. The depths go in order, each settled for every person before the
   * next is read, and each depth is two reads for every node and person at
   * once: the links of what touched names, and the links on from what arrived.
   * Only the people who reach a touched entity, or the entity it moves from,
   * are looked at: a look costs what moved, never everyone kept. Gives the
   * kinds whose entities moved into or out of what someone owns or is opened to.
   */
  private async move(touched: string[]): Promise<Set<string>> {
    const kept = this.held
    const { tree } = kept
    kept.takeChanged()
    let changed = 0
    let reads = 0
    const due: Due = new Map()
    for (const level of tree.levels) {
      // What reaches each touched entity a node's hop can reach. Going out, also what each touched entity at the parent
      // reaches: a link it now holds may win over the one that reached something else. Going in, a link that moves names
      // the entity that holds it, which this hop reaches, so the entity it points at needs no reading: a busy one is
      // pointed at by thousands. An entity no person holds at the parent reaches nothing here.
      const asks: StepAsk[] = []
      const plan: { at: number; ends: string[]; starts: string[] }[] = []
      for (const at of level) {
        const node = tree.nodes[at]!
        const hop = node.hop!
        const kinds = this.reaches(hop)
        const ends = touched.filter((id) => kinds.has(id.slice(0, id.indexOf(':'))))
        const starts = hop.incoming ? [] : touched.filter((id) => kept.who(node.parent, id))
        if (!ends.length && !starts.length) continue
        plan.push({ at, ends, starts })
        asks.push({ hop, way: 'back', ids: ends }, { hop, way: 'forward', ids: starts })
      }
      if (plan.length) {
        reads++
        const read = await this.links(asks)
        for (const [i, { at, ends, starts }] of plan.entries()) {
          const parent = tree.nodes[at]!.parent
          const reachedFrom = groupBy(read[2 * i]!, (l) => l[1], (l) => l[0])
          const reaching = groupBy(read[2 * i + 1]!, (l) => l[0], (l) => l[1])
          for (const id of ends) {
            const froms = reachedFrom.get(id) ?? new Set<string>()
            // Whoever reaches an entity it is reached from now, and whoever a link reached it for before.
            const people = new Set(kept.whoLinks(at, id))
            for (const prev of froms) for (const f of kept.who(parent, prev) ?? []) people.add(f)
            for (const f of people) {
              const prevStep = f.steps[parent]!
              const prevs = new Set([...froms].filter((prev) => prevStep.has(prev)))
              changed += setFrom(kept, f, at, id, prevs, due)
            }
          }
          for (const id of starts) for (const f of [...(kept.who(parent, id) ?? [])]) changed += setTo(kept, f, at, id, reaching.get(id) ?? new Set(), due)
        }
      }
      // Count again what moved at this depth. What arrives reaches on at each node below, read for every person at once.
      const arrived = new Map<number, Map<Fact, string[]>>()
      for (const at of level) {
        const node = tree.nodes[at]!
        for (const [f, ids] of due.get(at) ?? []) for (const id of ids) {
          const was = f.steps[at]!.get(id) ?? 0
          const now = routes(tree, f, at, id)
          if (now === was) continue
          kept.step(f, at, id, now)
          for (const child of node.children) {
            const led = f.to[child]!.get(id)
            if (led) for (const reached of [...led]) {
              if (!now) kept.unlink(f, child, id, reached)
              add(due, child, f, reached)
            }
            if (was) continue
            let byFact = arrived.get(child)
            if (!byFact) arrived.set(child, (byFact = new Map()))
            const list = byFact.get(f)
            if (list) list.push(id)
            else byFact.set(f, [id])
          }
        }
      }
      if (arrived.size) {
        reads++
        const children = [...arrived.keys()]
        const read = await this.links(children.map((child) => ({ hop: tree.nodes[child]!.hop!, way: 'forward', ids: [...new Set([...arrived.get(child)!.values()].flat())] })))
        for (const [i, child] of children.entries()) {
          const on = groupBy(read[i]!, (l) => l[0], (l) => l[1])
          for (const [f, ids] of arrived.get(child)!) for (const id of ids) for (const reached of on.get(id) ?? []) {
            changed += kept.link(f, child, id, reached)
            add(due, child, f, reached)
          }
        }
      }
    }
    // Only the people whose steps moved can own or be opened to anything else, and only where a path ends at a node that moved.
    const kinds = new Set<string>()
    const people = kept.takeChanged()
    for (const [f, nodes] of people) {
      if ([...nodes].some((at) => tree.owning.has(at))) {
        const ids = idsOf(tree, f)
        if (!sameIds(f.ids, ids)) {
          for (const id of ids.keys()) if (!f.ids.has(id)) kinds.add(id.slice(0, id.indexOf(':')))
          for (const id of f.ids.keys()) if (!ids.has(id)) kinds.add(id.slice(0, id.indexOf(':')))
          f.ids = ids
        }
      }
      let opened: Map<string, Set<string>> | null = null
      for (const [bp, ends] of tree.opens) {
        if (!ends.some((at) => nodes.has(at))) continue
        const now = openedAt(f, ends)
        if (sameSet(now, f.opened.get(bp))) continue
        opened ??= new Map(f.opened)
        opened.set(bp, now)
        kinds.add(bp)
      }
      if (opened) f.opened = opened
    }
    this.log.debug('what people own moved in place', { touched: touched.length, people: kept.facts.size, moved: people.size, links: changed, reads, kinds: [...kinds] })
    return kinds
  }

  /** For every hop of the tree, the blueprints that hold its relation and what each points it at, as text. */
  private readsOf(tree: Tree): string {
    const list = this.blueprints.list()
    return tree.nodes.filter((n) => n.hop).map((n) => {
      const hop = n.hop!
      const held = list.filter((bp) => !!bp.relations[hop.relation] && (!hop.incoming || !hop.from || bp.id === hop.from)).map((bp) => `${bp.id}>${bp.relations[hop.relation]!.target}`).sort()
      return `${hop.incoming ? '<-' : ''}${hop.from ?? ''}:${hop.relation}=${held.join(',')}`
    }).join('\n')
  }

  /** The blueprints an entity this hop reaches may be of: what holds the relation going in, what it points at going out. */
  private reaches(hop: Hop): Set<string> {
    const out = new Set<string>()
    for (const bp of this.blueprints.list()) {
      const def = bp.relations[hop.relation]
      if (!def) continue
      if (!hop.incoming) out.add(def.target)
      else if (!hop.from || bp.id === hop.from) out.add(bp.id)
    }
    return out
  }

  private links(asks: StepAsk[]): Promise<Step[][]> {
    return stepsAlongMany(this.db, this.blueprints, asks)
  }
}

/**
 * Every person kept walked along one tree, and by node who reaches what: a
 * look finds the people a move touches from it, so it costs what moved and
 * never everyone kept. Replaced whole when the tree is.
 */
class Kept {
  readonly tree: Tree
  readonly facts = new Map<string, Fact>()
  /** By node, each entity reached there and the people who reach it. */
  private readonly holds: Map<string, Set<Fact>>[]
  /** By node, each entity a kept link reaches there and the people whose walk holds that link. */
  private readonly linked: Map<string, Set<Fact>>[]
  /** The people whose steps moved since this was last asked, and the nodes they moved at. */
  private changed = new Map<Fact, Set<number>>()

  constructor(tree: Tree) {
    this.tree = tree
    this.holds = tree.nodes.map(() => new Map())
    this.linked = tree.nodes.map(() => new Map())
  }

  /** Keeps a person's finished walk, in place of one kept before. */
  add(f: Fact): void {
    const id = entityId(f.person)
    const old = this.facts.get(id)
    if (old) this.remove(id)
    this.facts.set(id, f)
    for (const [at, steps] of f.steps.entries()) for (const e of steps.keys()) put(this.holds[at]!, e, f)
    for (const [at, from] of f.from.entries()) for (const e of from.keys()) put(this.linked[at]!, e, f)
  }

  remove(id: string): void {
    const f = this.facts.get(id)
    if (!f) return
    this.facts.delete(id)
    this.changed.delete(f)
    for (const [at, steps] of f.steps.entries()) for (const e of steps.keys()) drop(this.holds[at]!, e, f)
    for (const [at, from] of f.from.entries()) for (const e of from.keys()) drop(this.linked[at]!, e, f)
  }

  clear(): void {
    this.facts.clear()
    this.changed.clear()
    for (const m of this.holds) m.clear()
    for (const m of this.linked) m.clear()
  }

  /** The people who reach an entity at a node. */
  who(at: number, id: string): ReadonlySet<Fact> | undefined {
    return this.holds[at]!.get(id)
  }

  /** The people whose walk holds a link that reaches an entity at a node. */
  whoLinks(at: number, id: string): ReadonlySet<Fact> {
    return this.linked[at]!.get(id) ?? NO_ONE
  }

  /** Sets how many routes reach an entity at a node for one person; none drops it. */
  step(f: Fact, at: number, id: string, routes: number): void {
    const steps = f.steps[at]!
    if (routes) {
      if (!steps.has(id)) put(this.holds[at]!, id, f)
      steps.set(id, routes)
    } else if (steps.delete(id)) drop(this.holds[at]!, id, f)
    const nodes = this.changed.get(f)
    if (nodes) nodes.add(at)
    else this.changed.set(f, new Set([at]))
  }

  link(f: Fact, at: number, prev: string, id: string): number {
    const had = f.from[at]!.has(id)
    const n = linkFact(f, at, prev, id)
    if (!had && n) put(this.linked[at]!, id, f)
    return n
  }

  unlink(f: Fact, at: number, prev: string, id: string): number {
    const n = unlinkFact(f, at, prev, id)
    if (n && !f.from[at]!.has(id)) drop(this.linked[at]!, id, f)
    return n
  }

  /** The people whose steps moved since the last ask, and the nodes they moved at; and starts afresh. */
  takeChanged(): Map<Fact, Set<number>> {
    const out = this.changed
    this.changed = new Map()
    return out
  }
}

const NO_ONE: ReadonlySet<Fact> = new Set()

function put(index: Map<string, Set<Fact>>, id: string, f: Fact): void {
  const set = index.get(id)
  if (set) set.add(f)
  else index.set(id, new Set([f]))
}

function drop(index: Map<string, Set<Fact>>, id: string, f: Fact): void {
  const set = index.get(id)
  if (!set?.delete(f)) return
  if (!set.size) index.delete(id)
}

/** A person's walk before it is read: the person alone, at the root. */
function factOf(tree: Tree, person: EntityRef): Fact {
  return {
    person,
    asked: Date.now(),
    steps: tree.nodes.map((n) => (n.at ? new Map<string, number>() : new Map([[entityId(person), 1]]))),
    from: tree.nodes.map(() => new Map<string, Set<string>>()),
    to: tree.nodes.map(() => new Map<string, Set<string>>()),
    ids: new Map(),
    opened: new Map(),
  }
}

/** Sets what reaches an entity at a node; one that changes is counted again. The links that changed. */
function setFrom(kept: Kept, f: Fact, at: number, id: string, prevs: Set<string>, due: Due): number {
  const was = new Set(f.from[at]!.get(id) ?? [])
  let changed = 0
  for (const prev of was) if (!prevs.has(prev)) changed += kept.unlink(f, at, prev, id)
  for (const prev of prevs) if (!was.has(prev)) changed += kept.link(f, at, prev, id)
  if (changed) add(due, at, f, id)
  return changed
}

/** Sets what an entity at a node's parent reaches at the node; each it gains or loses is counted again. The links that changed. */
function setTo(kept: Kept, f: Fact, at: number, prev: string, nexts: Set<string>, due: Due): number {
  const was = new Set(f.to[at]!.get(prev) ?? [])
  let changed = 0
  for (const id of was) {
    if (nexts.has(id)) continue
    changed += kept.unlink(f, at, prev, id)
    add(due, at, f, id)
  }
  for (const id of nexts) {
    if (was.has(id)) continue
    changed += kept.link(f, at, prev, id)
    add(due, at, f, id)
  }
  return changed
}

/** Links a step of one person's walk alone; `Kept` keeps its index beside it. */
function linkFact(f: Fact, at: number, prev: string, id: string): number {
  let from = f.from[at]!.get(id)
  if (!from) f.from[at]!.set(id, (from = new Set()))
  if (from.has(prev)) return 0
  from.add(prev)
  let to = f.to[at]!.get(prev)
  if (!to) f.to[at]!.set(prev, (to = new Set()))
  to.add(id)
  return 1
}

function unlinkFact(f: Fact, at: number, prev: string, id: string): number {
  const from = f.from[at]!.get(id)
  if (!from?.delete(prev)) return 0
  if (!from.size) f.from[at]!.delete(id)
  const to = f.to[at]!.get(prev)
  to?.delete(id)
  if (to && !to.size) f.to[at]!.delete(prev)
  return 1
}

/** How many routes reach an entity at a node: the sum of those that reach each entity at the parent it is reached from. */
function routes(tree: Tree, f: Fact, at: number, id: string): number {
  const parent = f.steps[tree.nodes[at]!.parent]!
  let n = 0
  for (const prev of f.from[at]!.get(id) ?? []) n += parent.get(prev) ?? 0
  return n
}

function add(due: Due, at: number, f: Fact, id: string): void {
  let byFact = due.get(at)
  if (!byFact) due.set(at, (byFact = new Map()))
  const ids = byFact.get(f)
  if (ids) ids.add(id)
  else byFact.set(f, new Set([id]))
}

/** Every entity any of these people holds at a node. */
function stepUnion(facts: Fact[], at: number): Set<string> {
  const out = new Set<string>()
  for (const f of facts) for (const id of f.steps[at]!.keys()) out.add(id)
  return out
}

function sameSet(a: ReadonlySet<string> | undefined, b: ReadonlySet<string> | undefined): boolean {
  if (!a?.size || !b?.size) return !a?.size && !b?.size
  return a.size === b.size && [...a].every((id) => b.has(id))
}

/** Every entity a path ends at, with the role of each path that does. A path that opens a blueprint owns nothing. */
function idsOf(tree: Tree, f: Fact): Map<string, string[]> {
  const ids = new Map<string, string[]>()
  for (const { path, node } of tree.ends) {
    if (path.opens) continue
    for (const id of f.steps[node]!.keys()) {
      const roles = ids.get(id) ?? []
      if (path.as && !roles.includes(path.as)) roles.push(path.as)
      ids.set(id, roles)
    }
  }
  return ids
}

/** By blueprint, every entity a path that opens it ends at. */
function openedOf(tree: Tree, f: Fact): Map<string, Set<string>> {
  return new Map([...tree.opens].map(([bp, ends]) => [bp, openedAt(f, ends)]))
}

/** Every entity one person reaches at any of these nodes. */
function openedAt(f: Fact, ends: number[]): Set<string> {
  const ids = new Set<string>()
  for (const at of ends) for (const id of f.steps[at]!.keys()) ids.add(id)
  return ids
}

function sameIds(a: Map<string, string[]>, b: Map<string, string[]>): boolean {
  if (a.size !== b.size) return false
  for (const [id, roles] of a) {
    const other = b.get(id)
    if (!other || other.length !== roles.length || roles.some((r) => !other.includes(r))) return false
  }
  return true
}

function groupBy<T>(list: readonly T[], key: (t: T) => string, value: (t: T) => string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const t of list) {
    let set = out.get(key(t))
    if (!set) out.set(key(t), (set = new Set()))
    set.add(value(t))
  }
  return out
}

/**
 * Lets go of what the journal no longer owes anyone: the rows of every
 * transaction older than the oldest one that could still have been open an
 * hour ago. A hub that looked within half an hour reads only from a later
 * one, and a hub that has not looked for longer walks afresh, so nothing a
 * hub still reads is let go. Run by the leader; one that just took the lead
 * remembers nothing yet and lets go of nothing for an hour.
 */
export class JournalPruner {
  private readonly db: Db
  private readonly log: Logger
  private readonly seen: { at: number; xmin: string }[] = []

  constructor(db: Db, log: Logger) {
    this.db = db
    this.log = log
  }

  async pass(): Promise<void> {
    const now = Date.now()
    this.seen.push({ at: now, xmin: await journalHorizon(this.db) })
    let bound: string | null = null
    while (this.seen.length > 1 && this.seen[1]!.at <= now - JOURNAL_MS) this.seen.shift()
    if (this.seen[0]!.at <= now - JOURNAL_MS) bound = this.seen[0]!.xmin
    if (!bound) return
    const gone = await this.db.query('DELETE FROM link_journal WHERE xid < $1::xid8', [bound])
    if (gone.rowCount) this.log.info('link journal let go of what no hub still reads', { rows: gone.rowCount })
  }
}
