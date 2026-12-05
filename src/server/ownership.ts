// What each person owns, and what is opened to them, kept in the database and
// read from it. It is cut at the first hop. Each shared owner a person reaches
// in one hop (a team, a program: whatever many people reach) is a root, and
// keeps what it reaches below once, however many people reach it; each person
// is a root too, and keeps only their first hop: what they own there, and the
// shared owners they reach. A person's set is the union of their own root and
// those, put together in the hub, and a move rewrites the one root it moved.
//
// A keeper runs on every hub that does background work: it walks each root
// once, inside the database, and moves what it keeps as links come and go
// (`owned-walk.ts`), reading what moved from `link_journal`. Passes are one at
// a time across every hub, under a lock. A page reads the roots it needs with
// a few indexed reads, each root once per hub, brought up to date with what
// moved since by the version each row carries; it never walks for someone the
// keeper has walked.
//
// The one read that waits is the caller's own after their own write: it waits
// for a pass that read the write, `OWN_WRITE_MS` at most. A person the keeper
// has not walked yet (new, or the paths just changed) is walked for the read
// alone, in the database, and only what they own leaves it.

import { createHash } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import type pg from 'pg'
import { entityId, type EntityRef, type OwnsPath } from '../shared/model.ts'
import { parsePath, type Hop } from '../shared/filter.ts'
import type { Blueprints } from './blueprints.ts'
import { LOCK_SPACE, spendingDb, type Db, type DbSpent } from './db.ts'
import { JOURNAL_MS, STALE_MS, journalAfter, journalHorizon, journalSnapshot } from './journal.ts'
import type { Logger } from './log.ts'
import { timed } from './metrics.ts'
import * as owned from './owned-walk.ts'

/** How long a read after the caller's own write waits for a pass that read it, before it is given what was kept. */
export const OWN_WRITE_MS = 500
/** The least time between the starts of two passes: what moves meanwhile is read by the next one, together. */
export const LOOK_EVERY_MS = 100
/** The connections the reads, passes, and walks of what people own have of their own: a page waits for them, so they never queue behind a slow read. */
export const WALK_CONNECTIONS = 3
/** A walk this slow is logged at info, with where its time went depth by depth. */
const SLOW_WALK_MS = 250
/** A pass this slow is logged at info, with where its time went. */
const SLOW_LOOK_MS = 1000
/** A person nobody asked about on this hub for this long is let go from its memory; their set stays kept in the database. */
export const IDLE_MS = 10 * 60_000
/** How often a keeper passes when nothing was heard to move: the backstop for a write no event told of, and the people still to walk. */
const KEEP_EVERY_MS = 1000
/** How many roots one build walks together, in one transaction: a person's first hop is one statement, a shared owner's a few. */
const BUILD_ROOTS = 200
/** How long a pass walks people before it lets the journal be read again: the rest are walked by the next. */
const BUILD_FOR_MS = 2000
/** How often a reader reads where the keeping stands when nothing told it: the other hubs say so as it moves. */
const STATE_EVERY_MS = 30_000
/** How often a read that waits for a pass asks again whether one read what it waits for. */
const POLL_MS = 20
/** How long a walk made for a read stands for the next reads, while the keeper has not walked that person. */
const FALLBACK_MS = 5000
/** How often a keeper lets go of what nobody reads: rows a person no longer reaches, and people no longer in the estate. */
const PRUNE_EVERY_MS = 10 * 60_000
/** The advisory lock a keeper's pass holds: passes run one at a time across every hub. */
const KEEP_LOCK = 3

/** What a request waited on for what people own: a pass after its own write, a read of kept sets, or a walk of the caller, of someone else, or of many at once. */
export type WaitedOn = 'look' | 'read' | 'self' | 'others' | 'batch'

/** What one request waited for what people own, summed over every read it made. */
export interface OwnershipWait {
  /** The whole time its reads of what people own took. */
  ms: number
  /** By what it waited on, the time it waited. */
  on: Record<WaitedOn, number>
  /** How many people its reads asked about, and how many of them were walked for it, the keeper not having walked them yet. */
  people: number
  walked: number
  /** How long the longest pass it waited on took, or else the last pass the hub knows of. */
  lookMs: number
  /** Of the walks it waited on, the time they waited for a database connection, the time they ran, and how many statements they sent. */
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
  const tally: Waiting = { ms: 0, on: { look: 0, read: 0, self: 0, others: 0, batch: 0 }, people: 0, walked: 0, lookMs: 0, walk: { queuedMs: 0, runMs: 0, statements: 0 }, asker }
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

/** One hop of the paths, shared by every path that starts alike: the paths are a tree from the person, so what several share is walked and moved once. */
interface Node {
  /** Its place in the tree's nodes; 0 is the person. */
  at: number
  /** The hop that reaches it from its parent; null for the person. */
  hop: Hop | null
  parent: number
  depth: number
  children: number[]
}

/** Every path walked, as one tree from the person. */
interface Tree {
  nodes: Node[]
  /** Each path and the node it ends at. */
  ends: { path: Walked; node: number }[]
}

/** The paths as a tree: a hop two paths reach the same way is one node. */
function treeOf(paths: Walked[]): Tree {
  const nodes: Node[] = [{ at: 0, hop: null, parent: -1, depth: 0, children: [] }]
  const known = new Map<string, number>()
  const ends = paths.map((path) => {
    let at = 0
    for (const hop of parsePath(path.path)) {
      const key = `${at}\n${hop.incoming ? '<-' : ''}${hop.from ?? ''}:${hop.relation}`
      let next = known.get(key)
      if (next === undefined) {
        next = nodes.length
        nodes.push({ at: next, hop, parent: at, depth: nodes[at]!.depth + 1, children: [] })
        nodes[at]!.children.push(next)
        known.set(key, next)
      }
      at = next
    }
    return { path, node: at }
  })
  return { nodes, ends }
}

/** The blueprints whose links a hop steps along: those that hold its relation, or only its `from` going in. */
function holdersOf(list: ReturnType<Blueprints['list']>, hop: Hop): string[] {
  return list.filter((bp) => !!bp.relations[hop.relation] && (!hop.incoming || !hop.from || bp.id === hop.from)).map((bp) => bp.id)
}

/** The tree as the database walks it: what each root steps to, and where its ends are its own. */
function shapeOf(tree: Tree, person: string, blueprints: Blueprints): owned.Shape {
  const list = blueprints.list()
  const shape: owned.Shape = { person, depth: 0, nodes: [], roles: [], opens: [], holders: [], reach: [], span: [], endsAt: [] }
  const owning = new Set(tree.ends.filter((e) => !e.path.opens).map((e) => e.node))
  const ending = new Set(tree.ends.map((e) => e.node))
  for (const n of tree.nodes) {
    if (!n.hop) continue
    shape.depth = Math.max(shape.depth, n.depth)
    shape.nodes.push({ node: n.at, parent: n.parent, depth: n.depth, relation: n.hop.relation, incoming: n.hop.incoming, branches: n.children.length > 0, owning: owning.has(n.at), ends: ending.has(n.at) })
    const holders = holdersOf(list, n.hop)
    for (const h of holders) shape.holders.push({ node: n.at, blueprint: h })
    const reach = new Set(n.hop.incoming ? holders : holders.map((h) => list.find((bp) => bp.id === h)!.relations[n.hop!.relation]!.target))
    for (const r of reach) shape.reach.push({ node: n.at, blueprint: r })
    // Walked whole, from a person, for a read the keeper keeps nothing for.
    shape.span.push({ top: owned.WHOLE, node: n.at })
    if (ending.has(n.at)) shape.endsAt.push({ top: owned.WHOLE, node: n.at })
    // A person's own root: the first hop, whose ends are theirs where nothing lies under them.
    if (n.depth === 1) {
      shape.span.push({ top: 0, node: n.at })
      if (ending.has(n.at) && !n.children.length) shape.endsAt.push({ top: 0, node: n.at })
    }
  }
  // A shared owner: what a first-hop node with nodes under it reaches, kept once whoever reaches it.
  const under = (at: number): number[] => tree.nodes[at]!.children.flatMap((c) => [c, ...under(c)])
  for (const top of tree.nodes[0]!.children.filter((c) => tree.nodes[c]!.children.length)) {
    if (ending.has(top)) shape.endsAt.push({ top, node: top })
    for (const node of under(top)) {
      shape.span.push({ top, node })
      if (ending.has(node)) shape.endsAt.push({ top, node })
    }
  }
  for (const [ord, { path, node }] of tree.ends.entries()) {
    if (path.opens) shape.opens.push({ node, blueprint: path.opens })
    else if (path.as) shape.roles.push({ node, role: path.as, ord })
  }
  return shape
}

/** For every hop of the tree, the blueprints that hold its relation and what each points it at, as text: a kept set stands while it reads the same. */
function readsOf(tree: Tree, blueprints: Blueprints): string {
  const list = blueprints.list()
  return tree.nodes.filter((n) => n.hop).map((n) => {
    const hop = n.hop!
    const held = holdersOf(list, hop).map((id) => `${id}>${list.find((bp) => bp.id === id)!.relations[hop.relation]!.target}`).sort()
    return `${hop.incoming ? '<-' : ''}${hop.from ?? ''}:${hop.relation}=${held.join(',')}`
  }).join('\n')
}

/** Where the keeping stands, as every hub reads it. */
interface State {
  /** The paths' fingerprint the keeper keeps the sets by. */
  tree: string | null
  /** The pass that last moved a root. */
  version: bigint
  /** The next transaction id as the last pass read the journal: a write of a transaction below it is in the sets. */
  covers: bigint
  /** When a pass last looked, by the database's clock as this hub read it. */
  lookedAt: number
  /** When this hub read this. */
  readAt: number
}

/** What a root's row says of one entity: interned, so the rows of every root share a handful of them. */
interface Sig {
  owns: boolean
  roles: string[]
  opens: string[]
}

/** One root as this hub read it: a person's first hop, or what a shared owner reaches. */
interface RootCopy {
  /** The root's version its rows were read up to. */
  version: bigint
  rows: Map<string, Sig>
}

/** One person's set as this hub keeps it: read from the keeper's roots, or walked for a read. */
type Entry =
  | {
      kind: 'kept'
      /** The paths' fingerprint it was read by. */
      print: string
      /** The state's version as it was last checked against the kept roots. */
      checked: bigint
      /** Their own root, its version as read, and the shared owners they reach. */
      root: string
      version: bigint
      through: string[]
      /** The versions of the roots `owning` was put together from. */
      stamp: string
      owning: Owning | null
      /** When a read last asked for it. */
      asked: number
    }
  | {
      kind: 'walked'
      print: string
      checked: bigint
      owning: Owning
      asked: number
      /** When it was walked. */
      walkedAt: number
    }

interface StateRow {
  tree: string | null
  seen: string | null
  version: string
  covers: string
  looked_at: Date | null
  rebuild: string
}

/** The next transaction id a snapshot's text names. */
function xmaxOf(snapshot: string): bigint {
  return BigInt(snapshot.split(':')[1]!)
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** A read of kept sets, queued or under way, and the people it reads. */
interface Sync {
  people: Map<string, EntityRef>
  version: bigint
  done: Promise<void>
}

export class Ownership {
  private readonly db: Db
  private readonly blueprints: Blueprints
  private readonly log: Logger
  /** Told the kinds whose entities a pass moved into or out of what someone owns or is opened to. */
  private readonly onMoved: (blueprints: string[]) => void
  /** Whether this hub keeps the sets: one that does background work. */
  private readonly keeps: boolean
  private paths: Walked[] = []
  private person: string | null = null
  private tree: Tree = treeOf([])
  /** The tree as the database walks it; null while there is nothing to walk. */
  private shape: owned.Shape | null = null
  /** Each role by the first path that names it: a thing owned several ways lists its roles in that order. */
  private rank = new Map<string, number>()
  /** The paths' fingerprint: the paths, what each hop reads of the model, and the person blueprint. */
  private print = ''
  private state: State | null = null
  private reading: Promise<State> | null = null
  /** The read of kept sets under way, and the one queued behind it: every read asked meanwhile joins the queued one. */
  private syncing: Sync | null = null
  private queuedSync: Sync | null = null
  /** By person id, the sets this hub read and keeps. */
  private readonly entries = new Map<string, Entry>()
  /** By root id, the roots this hub read: a shared owner's once, however many people reach it. */
  private readonly roots = new Map<string, RootCopy>()
  private readonly sigs = new Map<string, Sig>()
  private readonly merged = new Map<string, string[]>()
  /** By person id, a walk made for a read under way, which another read of them shares. */
  private readonly walking = new Map<string, Promise<{ owning: Owning; spent: DbSpent }>>()
  /** By lowercase address, the transaction id taken just after the person's own write, until a pass read past it. */
  private readonly writes = new Map<string, Promise<bigint | null>>()
  private sweptAt = Date.now()
  /** How long the last pass this hub ran took. */
  private lookMs = 0
  // The keeper's own.
  private running: Promise<void> | null = null
  private queued: { done: Promise<void>; full: boolean } | null = null
  private lastPass = 0
  private prunedAt = Date.now()
  /** The version below which a pruning let go of what nobody reads: the state's version at the pruning before. */
  private pruneBound: bigint | null = null
  /** People a read here walked for itself: the keeper walks them first. */
  private readonly wanted = new Set<string>()
  private timer: ReturnType<typeof setInterval> | null = null
  private stopped = false

  constructor(db: Db, blueprints: Blueprints, log: Logger, onMoved: (blueprints: string[]) => void = () => {}, keeps = false) {
    this.db = db
    this.blueprints = blueprints
    this.log = log
    this.onMoved = onMoved
    this.keeps = keeps
    if (keeps) {
      this.timer = setInterval(() => {
        if (!this.queued && !this.running) void this.kick()
      }, KEEP_EVERY_MS)
      this.timer.unref?.()
    }
  }

  /**
   * The paths every person owns by, those that open a blueprint to them, and
   * the person blueprint, given again whenever the model may have moved.
   * What is kept stands only while they, and what the model says of each
   * hop's relation, read the same.
   */
  setPaths(owns: OwnsPath[], opens: OpensPath[] = [], person: string | null = null): void {
    const paths: Walked[] = [...owns.map((p) => ({ path: p.path, ...(p.as ? { as: p.as } : {}) })), ...opens.map((p) => ({ path: p.path, opens: p.opens }))]
    const same = person === this.person && paths.length === this.paths.length && paths.every((p, i) => p.path === this.paths[i]!.path && p.as === this.paths[i]!.as && p.opens === this.paths[i]!.opens)
    const tree = same ? this.tree : treeOf(paths)
    const reads = readsOf(tree, this.blueprints)
    const print = person && paths.length ? createHash('sha256').update(`${person}\n${paths.map((p) => `${p.path}|${p.as ?? ''}|${p.opens ?? ''}`).join('\n')}\n${reads}`).digest('hex').slice(0, 24) : ''
    if (same && print === this.print) return
    if (this.entries.size) this.log.info('what people own is read afresh: the paths moved', { people: this.entries.size })
    this.paths = paths
    this.person = person
    this.tree = tree
    this.print = print
    this.shape = print ? shapeOf(tree, person!, this.blueprints) : null
    this.rank = new Map()
    for (const [ord, p] of paths.entries()) if (p.as && !this.rank.has(p.as)) this.rank.set(p.as, ord)
    this.entries.clear()
    this.roots.clear()
    this.merged.clear()
    if (this.keeps) void this.kick()
  }

  /**
   * Told when a write that may move a link or an entity's state committed. A
   * keeper passes behind it, and a person's own write, told in their request,
   * is read by their next read before it answers.
   */
  moved(): void {
    const who = askingNow()
    if (who && this.shape) {
      const at = waiting.exit(() => this.xactNow())
      at.catch(() => {})
      this.writes.set(who, at)
    }
    if (this.keeps) void this.kick()
  }

  /** Forgets every set this hub read: the next read reads them again. */
  forget(): void {
    this.entries.clear()
    this.roots.clear()
  }

  /** How many people this hub holds a set of in memory. */
  get kept(): number {
    return this.entries.size
  }

  /** Waits until a pass has read everything written before the call, and, on a keeper, walked everything not yet walked. */
  async settled(): Promise<void> {
    if (!this.shape) return
    const at = await this.xactNow()
    if (this.keeps) await this.kick(true)
    if (at !== null) await this.covered(at, Infinity)
  }

  /** Reads again where the keeping stands: another hub's pass moved it. */
  async reload(): Promise<void> {
    if (this.shape) await this.readState(true)
  }

  /** Stops passing, and waits for the pass under way. */
  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    await this.queued?.done.catch(() => {})
    await this.running?.catch(() => {})
  }

  /**
   * What each person owns, by the person's id: every entity a path ends at,
   * with the roles of the paths that do, and what is opened to them. Read
   * from the roots the keeper keeps, and walked for the read alone where it
   * keeps nothing for them yet. The caller's own write is read first. `self`
   * is the caller's own entity, when they are among `people`.
   */
  async of(people: EntityRef[], self?: string): Promise<Map<string, Owning>> {
    const began = performance.now()
    const tally = waiting.getStore()
    try {
      const shape = this.shape
      if (!shape) return new Map(people.map((p) => [entityId(p), this.empty()]))
      const print = this.print
      const who = askingNow()
      const wrote = who ? this.writes.get(who) : undefined
      if (wrote) await this.counted(this.ownWrite(who!, wrote), 'look')
      const state = await this.stateNow()
      const now = Date.now()
      this.sweep(now)
      const keeping = state.tree === print && now - state.lookedAt <= STALE_MS
      const unique = [...new Map(people.map((p) => [entityId(p), p])).values()]
      const fallen = (e: Entry | undefined) => !e || e.print !== print || (e.kind === 'walked' && now - e.walkedAt > FALLBACK_MS) || (e.kind === 'kept' && !keeping)
      const due = unique.filter((p) => {
        const e = this.entries.get(entityId(p))
        return fallen(e) || (keeping && e!.checked < state.version)
      })
      if (keeping && due.length) await this.counted(timed('ownership.read', () => this.sync(due, state.version, print)), 'read')
      const missing = due.filter((p) => fallen(this.entries.get(entityId(p))))
      if (missing.length) {
        const spent = await this.counted(this.walkFor(missing, shape, print), missing.length > 1 ? 'batch' : entityId(missing[0]!) === self ? 'self' : 'others')
        if (tally) {
          tally.walk.queuedMs += spent.queuedMs
          tally.walk.runMs += spent.runMs
          tally.walk.statements += spent.statements
        }
      }
      if (tally) {
        tally.people += people.length
        tally.walked += missing.length
      }
      return new Map(people.map((p) => {
        const e = this.entries.get(entityId(p))
        if (!e) return [entityId(p), this.empty()]
        e.asked = now
        return [entityId(p), e.kind === 'walked' ? e.owning : this.composed(e)]
      }))
    } finally {
      if (tally) {
        tally.ms += performance.now() - began
        tally.lookMs = Math.max(tally.lookMs, this.lookMs)
      }
    }
  }

  private empty(): Owning {
    return { ids: new Map(), opened: new Map((this.shape?.opens ?? []).map((o) => [o.blueprint, new Set<string>()])) }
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

  /** Waits, `OWN_WRITE_MS` at most, for a pass that read the person's own write. */
  private async ownWrite(who: string, wrote: Promise<bigint | null>): Promise<void> {
    const at = await wrote
    const read = at === null || (await this.covered(at, OWN_WRITE_MS))
    if (read && this.writes.get(who) === wrote) this.writes.delete(who)
    if (!read) this.log.info('gave what people owned before the caller\'s own write: the pass that reads it takes longer', { waitedMs: OWN_WRITE_MS, lookMs: Math.round(this.lookMs) })
  }

  /** Waits, `ms` at most, until a pass read past transaction `at`. Whether one did. */
  private async covered(at: bigint, ms: number): Promise<boolean> {
    const until = performance.now() + ms
    for (;;) {
      const state = this.state && this.state.covers > at ? this.state : await this.readState(true)
      if (state.covers > at) return true
      if (performance.now() + POLL_MS > until || this.stopped) return false
      await sleep(POLL_MS)
    }
  }

  /** A transaction id taken now: a pass whose journal read began after it reads every write that committed before. */
  private async xactNow(): Promise<bigint | null> {
    try {
      return BigInt((await this.db.query<{ at: string }>('SELECT pg_current_xact_id()::text AS at')).rows[0]!.at)
    } catch (error) {
      this.log.warn('could not read the transaction id after a write; what people own is given as it was kept', { error })
      return null
    }
  }

  /** Where the keeping stands, read again when older than `STATE_EVERY_MS` or when `fresh` asks. */
  private async stateNow(): Promise<State> {
    if (this.state && Date.now() - this.state.readAt <= STATE_EVERY_MS) return this.state
    return this.readState(true)
  }

  private readState(fresh: boolean): Promise<State> {
    if (!fresh && this.state) return Promise.resolve(this.state)
    this.reading ??= (async () => {
      try {
        const row = (await this.db.query<StateRow & { now: Date }>('SELECT tree, seen, version::text, covers, looked_at, rebuild::text, now() AS now FROM owned_state')).rows[0]
        const readAt = Date.now()
        // The pass's time by the database's clock, moved onto this hub's.
        const lookedAt = row?.looked_at ? readAt - (row.now.getTime() - row.looked_at.getTime()) : 0
        const state: State = { tree: row?.tree ?? null, version: BigInt(row?.version ?? '0'), covers: BigInt(row?.covers ?? '0'), lookedAt, readAt }
        if (!this.state || state.version >= this.state.version) this.state = state
        return this.state
      } finally {
        this.reading = null
      }
    })()
    return this.reading
  }

  /** Lets go of the sets nobody here asked about lately, and of the roots no set kept here reaches. */
  private sweep(now: number): void {
    if (now - this.sweptAt < 60_000) return
    this.sweptAt = now
    let idle = 0
    for (const [id, e] of this.entries) if (now - e.asked > IDLE_MS) {
      this.entries.delete(id)
      idle++
    }
    if (!idle) return
    const used = new Set<string>()
    for (const e of this.entries.values()) if (e.kind === 'kept') for (const r of [e.root, ...e.through]) used.add(r)
    for (const id of this.roots.keys()) if (!used.has(id)) this.roots.delete(id)
    this.merged.clear()
    this.log.debug('let go of what people own that nobody asked about lately', { people: idle, kept: this.entries.size, roots: this.roots.size, idleMinutes: IDLE_MS / 60_000 })
  }

  /**
   * Reads these people's sets as kept, as of at least state `version`. Every
   * read asked while one is under way joins the one queued behind it, so the
   * calls of one page, and of many, read a person and a root once.
   */
  private sync(people: EntityRef[], version: bigint, print: string): Promise<void> {
    const under = this.syncing
    if (under && under.version >= version && people.every((p) => under.people.has(entityId(p)))) return under.done
    const q = this.queuedSync
    if (q) {
      for (const p of people) q.people.set(entityId(p), p)
      if (version > q.version) q.version = version
      return q.done
    }
    const next: Sync = { people: new Map(people.map((p) => [entityId(p), p])), version, done: Promise.resolve() }
    next.done = (async () => {
      // Queued before it starts: a read asked for meanwhile joins it.
      await null
      if (this.syncing) await this.syncing.done.catch(() => {})
      if (this.queuedSync === next) this.queuedSync = null
      this.syncing = next
      try {
        await this.read([...next.people.values()], next.version, print)
      } finally {
        if (this.syncing === next) this.syncing = null
      }
    })()
    this.queuedSync = next
    return next.done
  }

  /**
   * Brings these people's sets up to the kept roots: each person's own, and
   * the shared owners they reach, each read once and only for what moved
   * since the version this hub holds, or whole where nothing was read before
   * or what moved since was let go. A person the keeper keeps nothing for by
   * these paths is left for a walk.
   */
  private async read(people: EntityRef[], version: bigint, print: string): Promise<void> {
    const shape = this.shape
    if (print !== this.print || !shape) return
    // Who is kept, and the roots each reached when last read: a person whose own root did not move reaches the same.
    const cached = new Set<string>()
    for (const p of people) {
      const e = this.entries.get(entityId(p))
      if (e?.kind === 'kept' && e.print === print) for (const r of e.through) cached.add(r)
    }
    type RootRow = { id: string; node: number; key: string; version: string; whole: string }
    const rootRows = async (ids: string[], keys: string[] = []) =>
      (await this.db.query<RootRow>(
        `SELECT id::text AS id, node, key, version::text, whole::text FROM owned_roots
         WHERE built > 0 AND (id = ANY($1::bigint[]) OR (node = 0 AND blueprint = $2 AND key = ANY($3::text[])))`,
        [ids, shape.person, keys],
      )).rows
    const rows = await rootRows([...cached], people.map((p) => p.key))
    const versions = new Map<string, RootRow>()
    const own = new Map<string, RootRow>()
    for (const r of rows) {
      versions.set(r.id, r)
      if (r.node === 0) own.set(r.key, r)
    }
    // The shared owners of each person whose own root moved, or who was not read before.
    const through = new Map<string, string[]>()
    const moved: string[] = []
    for (const p of people) {
      const row = own.get(p.key)
      const e = this.entries.get(entityId(p))
      if (!row) {
        if (e?.kind === 'kept') this.entries.delete(entityId(p))
        continue
      }
      if (e?.kind === 'kept' && e.print === print && e.root === row.id && e.version === BigInt(row.version)) through.set(p.key, e.through)
      else moved.push(row.id)
    }
    if (moved.length) {
      const reached = await this.db.query<{ root: string; id: string }>(
        `SELECT s.root::text AS root, r.id::text AS id FROM owned_steps s JOIN owned_roots r ON r.node = s.node AND r.blueprint = s.blueprint AND r.key = s.key
         WHERE s.root = ANY($1::bigint[]) AND s.node <> 0`,
        [moved],
      )
      const byRoot = new Map<string, string[]>(moved.map((id) => [id, []]))
      for (const r of reached.rows) byRoot.get(r.root)!.push(r.id)
      for (const p of people) {
        const row = own.get(p.key)
        if (row && byRoot.has(row.id)) through.set(p.key, byRoot.get(row.id)!)
      }
      const fresh = [...new Set(reached.rows.map((r) => r.id))].filter((id) => !versions.has(id))
      if (fresh.length) for (const r of await rootRows(fresh)) versions.set(r.id, r)
    }
    // Each root read once, from the version this hub holds, or whole.
    const asks: { id: string; since: bigint }[] = []
    for (const [id, r] of versions) {
      const copy = this.roots.get(id)
      const to = BigInt(r.version)
      if (copy && copy.version === to) continue
      asks.push({ id, since: copy && copy.version >= BigInt(r.whole) ? copy.version : -1n })
    }
    if (asks.length) {
      const read = await this.db.query<owned.OwnedRow>(
        `SELECT o.root::text AS root, o.blueprint, o.key, o.owns, o.roles, o.opens FROM owned o
         JOIN unnest($1::bigint[], $2::bigint[]) AS a(root, since) ON o.root = a.root AND o.version > a.since`,
        [asks.map((a) => a.id), asks.map((a) => String(a.since))],
      )
      for (const a of asks) {
        const copy = this.roots.get(a.id)
        this.roots.set(a.id, { version: BigInt(versions.get(a.id)!.version), rows: a.since < 0n || !copy ? new Map() : copy.rows })
      }
      for (const r of read.rows) {
        const rows = this.roots.get(r.root)!.rows
        const id = `${r.blueprint}:${r.key}`
        if (r.owns || r.opens.length) rows.set(id, this.sig(r))
        else rows.delete(id)
      }
    }
    const now = Date.now()
    for (const p of people) {
      const row = own.get(p.key)
      const list = through.get(p.key)
      if (!row || !list) continue
      const id = entityId(p)
      const e = this.entries.get(id)
      const was = e?.kind === 'kept' && e.print === print ? e : null
      this.entries.set(id, { kind: 'kept', print, checked: version, root: row.id, version: BigInt(row.version), through: list.filter((r) => versions.has(r)), stamp: was?.stamp ?? '', owning: was?.owning ?? null, asked: e?.asked ?? now })
    }
  }

  /** The one object for what a row says: the rows of every root share a handful. */
  private sig(r: { owns: boolean; roles: string[]; opens: string[] }): Sig {
    const key = `${r.owns}|${r.roles.join(',')}|${r.opens.join(',')}`
    let sig = this.sigs.get(key)
    if (!sig) this.sigs.set(key, (sig = { owns: r.owns, roles: r.roles, opens: r.opens }))
    return sig
  }

  /** A person's set, put together from their own root and the shared owners they reach, again only when one of them moved. */
  private composed(e: Extract<Entry, { kind: 'kept' }>): Owning {
    const parts = [e.root, ...e.through]
    const stamp = parts.map((r) => `${r}@${this.roots.get(r)?.version ?? ''}`).join(',')
    if (e.owning && e.stamp === stamp) return e.owning
    const owning = this.empty()
    const ids = owning.ids as Map<string, string[]>
    const opened = owning.opened as Map<string, Set<string>>
    for (const r of parts) {
      const copy = this.roots.get(r)
      if (!copy) continue
      for (const [id, sig] of copy.rows) {
        if (sig.owns) {
          const had = ids.get(id)
          ids.set(id, had && had !== sig.roles ? this.mergeRoles(had, sig.roles) : sig.roles)
        }
        for (const bp of sig.opens) {
          let set = opened.get(bp)
          if (!set) opened.set(bp, (set = new Set()))
          set.add(id)
        }
      }
    }
    e.owning = owning
    e.stamp = stamp
    return owning
  }

  /** Two lists of roles as one, in the order of the paths that name them; the same pair gives the same list. */
  private mergeRoles(a: string[], b: string[]): string[] {
    const key = `${a.join(',')}|${b.join(',')}`
    let out = this.merged.get(key)
    if (!out) {
      out = [...new Set([...a, ...b])].sort((x, y) => (this.rank.get(x) ?? 0) - (this.rank.get(y) ?? 0) || (x < y ? -1 : x > y ? 1 : 0))
      this.merged.set(key, out)
    }
    return out
  }

  /** A set from a walk's rows whole. */
  private whole(rows: readonly owned.OwnedRow[]): Owning {
    const owning = this.empty()
    const ids = owning.ids as Map<string, string[]>
    const opened = owning.opened as Map<string, Set<string>>
    for (const r of rows) {
      const id = `${r.blueprint}:${r.key}`
      if (r.owns) ids.set(id, r.roles)
      for (const bp of r.opens) {
        let set = opened.get(bp)
        if (!set) opened.set(bp, (set = new Set()))
        set.add(id)
      }
    }
    return owning
  }

  /**
   * Walks people the keeper keeps nothing for yet, for this read alone, in
   * the database: only what they own leaves it. A person whose walk is under
   * way shares it. A keeper walks them first, so the next read reads them.
   */
  private async walkFor(people: EntityRef[], shape: owned.Shape, print: string): Promise<DbSpent> {
    const waits = new Set<Promise<{ owning: Owning; spent: DbSpent }>>()
    const fresh: EntityRef[] = []
    for (const p of people) {
      const under = this.walking.get(entityId(p))
      if (under) waits.add(under)
      else fresh.push(p)
    }
    if (fresh.length) {
      if (this.keeps) {
        for (const p of fresh) this.wanted.add(p.key)
        void this.kick()
      }
      const all = waiting.exit(() => this.walkNow(fresh, shape, print))
      const each = fresh.map((p) => all.then((r) => ({ owning: r.sets.get(p.key) ?? this.empty(), spent: r.spent })))
      for (const [i, p] of fresh.entries()) {
        const id = entityId(p)
        this.walking.set(id, each[i]!)
        void each[i]!.finally(() => {
          if (this.walking.get(id) === each[i]) this.walking.delete(id)
        }).catch(() => {})
      }
      waits.add(all.then((r) => ({ owning: this.empty(), spent: r.spent })))
    }
    const done = await Promise.all(waits)
    const spent: DbSpent = { queuedMs: 0, runMs: 0, statements: 0 }
    const seen = new Set<DbSpent>()
    for (const d of done) if (!seen.has(d.spent)) {
      seen.add(d.spent)
      spent.queuedMs += d.spent.queuedMs
      spent.runMs += d.spent.runMs
      spent.statements += d.spent.statements
    }
    return spent
  }

  /** One walk of these people in the database, every path whole from each, giving what each owns. */
  private async walkNow(people: EntityRef[], shape: owned.Shape, print: string): Promise<{ sets: Map<string, Owning>; spent: DbSpent }> {
    const began = performance.now()
    // A walk for a read keeps nothing: its roots are numbered for the walk alone.
    const roots: owned.Root[] = people.map((p, i) => ({ id: String(-1 - i), top: owned.WHOLE, blueprint: p.blueprint, key: p.key }))
    let statements = 0
    const { value, spent } = await spendingDb(() =>
      timed('ownership.walk', () =>
        owned.inTx(this.db, async (c) => {
          await owned.begin(c, shape)
          const depths = await owned.walk(c, shape, roots)
          await owned.result(c)
          statements = depths.length + 3
          return { depths, rows: await owned.results(c) }
        }),
      ),
    )
    const byRoot = new Map<string, owned.OwnedRow[]>()
    for (const r of value.rows) {
      const list = byRoot.get(r.root)
      if (list) list.push(r)
      else byRoot.set(r.root, [r])
    }
    const sets = new Map(people.map((p, i) => [p.key, this.whole(byRoot.get(roots[i]!.id) ?? [])]))
    const now = Date.now()
    if (print === this.print) for (const p of people) this.entries.set(entityId(p), { kind: 'walked', print, checked: this.state?.version ?? 0n, owning: sets.get(p.key)!, asked: now, walkedAt: now })
    const ms = performance.now() - began
    const said = { people: people.length, paths: this.tree.ends.length, nodes: shape.nodes.length, ms: Math.round(ms), depths: value.depths, owned: people.length > 20 ? undefined : people.map((p) => sets.get(p.key)!.ids.size) }
    if (ms >= SLOW_WALK_MS) this.log.info('a walk of what people own, for a read, took long: the keeper keeps nothing for them yet', said)
    else this.log.debug('what people own walked for a read: the keeper keeps nothing for them yet', said)
    return { sets, spent: { queuedMs: spent.queuedMs, runMs: Math.max(0, ms - spent.queuedMs), statements } }
  }

  /**
   * Asks for a pass: the one waiting to start, or a new one behind the one
   * under way, no sooner than `LOOK_EVERY_MS` after the last began. `full`
   * walks everything not yet walked before it ends.
   */
  private kick(full = false): Promise<void> {
    if (this.stopped || !this.shape || !this.keeps) return Promise.resolve()
    if (this.queued) {
      this.queued.full ||= full
      return this.queued.done
    }
    const q: { done: Promise<void>; full: boolean } = { done: Promise.resolve(), full }
    q.done = (async () => {
      // Queued before it starts: a pass asked for meanwhile joins it.
      await null
      if (this.running) await this.running.catch(() => {})
      const wait = this.lastPass + LOOK_EVERY_MS - Date.now()
      if (wait > 0 && !q.full) await sleep(wait)
      if (this.queued === q) this.queued = null
      if (this.stopped) return
      const run = waiting.exit(() => this.pass(q.full))
      this.running = run
      try {
        await run
      } catch (error) {
        this.log.warn('a pass over what people own failed; the next one reads what it did not', { error })
      } finally {
        if (this.running === run) this.running = null
      }
    })()
    this.queued = q
    return q.done
  }

  /** One pass: read what moved and move the kept roots, walk the roots not yet walked, and now and then let go of what nobody reads. */
  private async pass(full: boolean): Promise<void> {
    const shape = this.shape
    if (!shape) return
    const print = this.print
    this.lastPass = Date.now()
    const began = performance.now()
    await timed('ownership.look', () => this.look(shape, print))
    this.lookMs = performance.now() - began
    const until = full ? Infinity : performance.now() + BUILD_FOR_MS
    while (!this.stopped && print === this.print && performance.now() < until) if (!(await timed('ownership.build', () => this.build(shape, print)))) break
    if (Date.now() - this.prunedAt >= PRUNE_EVERY_MS) {
      this.prunedAt = Date.now()
      await this.prune(shape, print)
    }
  }

  /** Runs `work` in a transaction holding the keeper's lock, or not at all when another hub's pass holds it. */
  private keeping<T>(work: (c: pg.PoolClient) => Promise<T>): Promise<T | null> {
    return owned.inTx(this.db, async (c) => {
      const got = (await c.query<{ got: boolean }>('SELECT pg_try_advisory_xact_lock($1, $2) AS got', [LOCK_SPACE, KEEP_LOCK])).rows[0]!.got
      return got ? work(c) : null
    })
  }

  /** Reads what moved since the last pass and moves the kept roots to match, or starts afresh when the paths moved or the journal no longer holds what moved. */
  private async look(shape: owned.Shape, print: string): Promise<void> {
    const began = performance.now()
    const done = await this.keeping(async (c) => {
      const state = (await c.query<StateRow & { age: number | null }>('SELECT tree, seen, version::text, covers, looked_at, rebuild::text, extract(epoch FROM now() - looked_at) * 1000 AS age FROM owned_state')).rows[0]!
      if (state.tree !== print) {
        // What was kept is of other paths: none of it is read again.
        const snapshot = await journalSnapshot(c)
        await c.query('TRUNCATE owned, owned_steps, owned_roots')
        await c.query('UPDATE owned_state SET tree = $1, seen = $2, covers = $3, looked_at = now()', [print, snapshot, String(xmaxOf(snapshot))])
        this.log.info('what people own is walked afresh: the paths moved', { paths: this.tree.ends.length, nodes: shape.nodes.length })
        return null
      }
      if (!state.seen || state.age === null || Number(state.age) > STALE_MS) {
        const snapshot = await journalSnapshot(c)
        const version = (await c.query<{ v: string }>("SELECT nextval('owned_version')::text AS v")).rows[0]!.v
        await c.query('UPDATE owned_state SET seen = $1, covers = $2, looked_at = now(), rebuild = $3', [snapshot, String(xmaxOf(snapshot)), version])
        this.log.info('what people own is walked afresh, while the sets kept are still read: the last pass is older than the journal keeps', { lookedAt: state.looked_at })
        return null
      }
      const { snapshot, moved } = await journalAfter(c, [state.seen])
      let result: { kinds: Set<string>; said: owned.MoveSaid; roots: number } | null = null
      let version: string | null = null
      if (moved.length) {
        await owned.begin(c, shape)
        version = (await c.query<{ v: string }>("SELECT nextval('owned_version')::text AS v")).rows[0]!.v
        await c.query('SAVEPOINT own_move')
        const { moved: m, said } = await owned.move(c, shape, version, moved)
        if (said.whole) {
          // Too much moved to follow: nothing of the move stays, and everything is walked afresh while the sets are still read.
          await c.query('ROLLBACK TO SAVEPOINT own_move')
          await c.query('UPDATE owned_state SET seen = $1, covers = $2, looked_at = now(), rebuild = $3', [snapshot, String(xmaxOf(snapshot)), version])
          this.log.info('what people own is walked afresh, while the sets kept are still read: too much moved to follow', { rows: moved.length, links: said.links, candidates: said.candidates })
          return { rows: moved.length, result: null }
        }
        result = { kinds: m.kinds, said, roots: m.roots.size }
        if (!m.roots.size) version = null
      }
      await c.query(`UPDATE owned_state SET seen = $1, covers = $2, looked_at = now()${version ? ', version = $3' : ''}`, [snapshot, String(xmaxOf(snapshot)), ...(version ? [version] : [])])
      return { rows: moved.length, result }
    })
    if (!done) return
    const ms = performance.now() - began
    const said = { rows: done.rows, ms: Math.round(ms), ...(done.result ? { roots: done.result.roots, links: done.result.said.links, candidates: done.result.said.candidates, steps: done.result.said.steps, pairs: done.result.said.pairs, depths: done.result.said.depths } : {}) }
    if (ms >= SLOW_LOOK_MS) this.log.info('a pass over what people own moved took long', said)
    else if (done.rows) this.log.debug('a pass moved what people own', said)
    if (done.result?.kinds.size) this.onMoved([...done.result.kinds].sort())
  }

  /**
   * Walks, whole, a batch of the roots the keeper keeps nothing for by these
   * paths, or must walk afresh: people first, those a read here walked for
   * itself first of all, and with each the shared owners they reach that are
   * not kept yet. How many it walked.
   */
  private async build(shape: owned.Shape, print: string): Promise<number> {
    const began = performance.now()
    const done = await this.keeping(async (c) => {
      const state = (await c.query<StateRow>('SELECT tree, rebuild::text FROM owned_state')).rows[0]!
      if (state.tree !== print) return null
      // A person who arrived has a root to walk.
      await c.query(
        `INSERT INTO owned_roots (node, blueprint, key) SELECT 0, $1, e.key FROM entities e
         WHERE e.blueprint = $1 AND e.state <> 'deleted' AND NOT EXISTS (SELECT 1 FROM owned_roots r WHERE r.node = 0 AND r.blueprint = $1 AND r.key = e.key)
         ON CONFLICT DO NOTHING`,
        [shape.person],
      )
      const due = await c.query<{ id: string; node: number; blueprint: string; key: string }>(
        `SELECT id::text AS id, node, blueprint, key FROM owned_roots WHERE built = 0 OR built < $1::bigint
         ORDER BY (node = 0 AND key = ANY($2::text[])) DESC, node <> 0, id LIMIT $3`,
        [state.rebuild, [...this.wanted], BUILD_ROOTS],
      )
      if (!due.rows.length) return null
      await owned.begin(c, shape)
      const roots = due.rows.map((r) => ({ id: r.id, top: r.node, blueprint: r.blueprint, key: r.key }))
      const depths = await owned.walk(c, shape, roots)
      await owned.result(c)
      const version = (await c.query<{ v: string }>("SELECT nextval('owned_version')::text AS v")).rows[0]!.v
      const moved = await owned.store(c, shape, version)
      // A reader brings what it holds of a root that moved up to it, and one that walked a person for itself reads them kept.
      await c.query('UPDATE owned_state SET version = $1', [version])
      return { keys: due.rows.filter((r) => r.node === 0).map((r) => r.key), roots: roots.length, depths, kinds: moved.kinds }
    })
    if (!done) return 0
    for (const k of done.keys) this.wanted.delete(k)
    const ms = performance.now() - began
    const said = { roots: done.roots, people: done.keys.length, paths: this.tree.ends.length, nodes: shape.nodes.length, ms: Math.round(ms), depths: done.depths }
    if (ms >= SLOW_WALK_MS) this.log.info('the keeper walked what people own, and keeps it', said)
    else this.log.debug('the keeper walked what people own, and keeps it', said)
    if (done.kinds.size) this.onMoved([...done.kinds].sort())
    return done.roots
  }

  /** Lets go of the rows a root no longer reaches that every reader has read past, of people no longer in the estate, and of shared owners nobody has reached since the last pruning. */
  private async prune(shape: owned.Shape, print: string): Promise<void> {
    const bound = this.pruneBound
    const done = await this.keeping(async (c) => {
      const state = (await c.query<{ version: string; tree: string | null }>('SELECT version::text, tree FROM owned_state')).rows[0]!
      if (state.tree !== print) return null
      let rows = 0
      let idle = 0
      const drop = async (ids: string[]) => {
        if (!ids.length) return
        await c.query('DELETE FROM owned WHERE root = ANY($1::bigint[])', [ids])
        await c.query('DELETE FROM owned_steps WHERE root = ANY($1::bigint[])', [ids])
      }
      const reached = `EXISTS (SELECT 1 FROM owned_steps s JOIN owned_roots p ON p.id = s.root AND p.node = 0 WHERE s.node = r.node AND s.blueprint = r.blueprint AND s.key = r.key)`
      if (bound !== null) {
        const gone = await c.query<{ root: string }>(
          `WITH gone AS (DELETE FROM owned WHERE NOT owns AND cardinality(opens) = 0 AND version <= $1 RETURNING root)
           UPDATE owned_roots r SET whole = $1 WHERE r.id IN (SELECT DISTINCT root FROM gone) RETURNING r.id::text AS root`,
          [String(bound)],
        )
        rows = gone.rowCount ?? 0
        const left = await c.query<{ id: string }>(`DELETE FROM owned_roots r WHERE r.node <> 0 AND r.idle IS NOT NULL AND r.idle <= $1 AND NOT ${reached} RETURNING id::text AS id`, [String(bound)])
        idle = left.rowCount ?? 0
        await drop(left.rows.map((r) => r.id))
      }
      await c.query(`UPDATE owned_roots r SET idle = NULL WHERE r.node <> 0 AND r.idle IS NOT NULL AND ${reached}`)
      await c.query(`UPDATE owned_roots r SET idle = $1 WHERE r.node <> 0 AND r.idle IS NULL AND NOT ${reached}`, [state.version])
      const left = await c.query<{ id: string }>(
        `DELETE FROM owned_roots r WHERE r.node = 0 AND NOT EXISTS (SELECT 1 FROM entities e WHERE e.blueprint = r.blueprint AND e.key = r.key) RETURNING id::text AS id`,
      )
      await drop(left.rows.map((r) => r.id))
      return { version: BigInt(state.version), rows, idle, people: left.rowCount ?? 0 }
    })
    if (!done) return
    this.pruneBound = done.version
    if (done.rows || done.people || done.idle) this.log.info('let go of what people own that nobody reads', { roots: done.rows, gone: done.people, idle: done.idle })
    void shape
  }
}

/**
 * Lets go of what the journal no longer owes anyone: the rows of every
 * transaction older than the oldest one that could still have been open an
 * hour ago. A keeper that passed within half an hour reads only from a later
 * one, and one that has not passed for longer walks everyone afresh, so
 * nothing a keeper still reads is let go. Run by the leader; one that just
 * took the lead remembers nothing yet and lets go of nothing for an hour.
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
