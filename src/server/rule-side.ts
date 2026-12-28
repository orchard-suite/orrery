// What one side of a relation rule matches on, kept in memory by the hub that
// links: each entity's members (the values a match compares, a list's one by
// one) and, the other way round, who holds each member. With both sides held,
// a value that moves says which sources a rule must look at again, and
// nothing else is read.

import type { Matchable } from './read.ts'
import { stable } from './values.ts'

/** One entity as a rule sees it. `members` are in the order the value lists them, which is an order of preference. */
export interface Held {
  active: boolean
  members: string[]
}

const NONE: readonly string[] = []

/** The members of a value: a list matches on any one of its own, and nothing matches on an empty one. */
export function membersOf(value: unknown): string[] {
  if (value === undefined || value === null) return []
  const list = Array.isArray(value) ? value.filter((v) => v !== undefined && v !== null) : [value]
  return [...new Set(list.map(stable))]
}

const same = (a: Held | null, b: Held | null): boolean =>
  a === b || (!!a && !!b && a.active === b.active && a.members.length === b.members.length && a.members.every((m, i) => m === b.members[i]))

export class RuleSide {
  private readonly held = new Map<string, Held>()
  /** By member, the keys that hold it: most are held by one, kept as itself. */
  private readonly holders = new Map<string, string | Set<string>>()

  constructor(entities: readonly Matchable[], value: (e: Matchable) => unknown) {
    for (const e of entities) this.set(e.key, heldOf(e, value))
  }

  get size(): number {
    return this.held.size
  }

  keys(): IterableIterator<string> {
    return this.held.keys()
  }

  get(key: string): Held | null {
    return this.held.get(key) ?? null
  }

  /** The keys that hold a member. */
  with(member: string): Iterable<string> {
    const who = this.holders.get(member)
    return who === undefined ? NONE : typeof who === 'string' ? [who] : who
  }

  /** Takes what these keys hold now: one with no entity is gone. Gives back the ones that moved, each with every member it held or holds. */
  take(keys: Iterable<string>, entities: readonly Matchable[], value: (e: Matchable) => unknown): Map<string, string[]> {
    const now = new Map(entities.map((e) => [e.key, heldOf(e, value)]))
    const moved = new Map<string, string[]>()
    for (const key of keys) {
      const before = this.get(key)
      const after = now.get(key) ?? null
      if (same(before, after)) continue
      this.set(key, after)
      moved.set(key, [...new Set([...(before?.members ?? NONE), ...(after?.members ?? NONE)])])
    }
    return moved
  }

  private set(key: string, next: Held | null): void {
    for (const m of this.held.get(key)?.members ?? NONE) {
      const who = this.holders.get(m)
      if (who === key) this.holders.delete(m)
      else if (who instanceof Set) {
        who.delete(key)
        if (!who.size) this.holders.delete(m)
      }
    }
    if (!next) {
      this.held.delete(key)
      return
    }
    this.held.set(key, next)
    for (const m of next.members) {
      const who = this.holders.get(m)
      if (who === undefined) this.holders.set(m, key)
      else if (typeof who === 'string') this.holders.set(m, new Set([who, key]))
      else who.add(key)
    }
  }
}

const heldOf = (e: Matchable, value: (e: Matchable) => unknown): Held => ({ active: e.state === 'active', members: membersOf(value(e)) })
