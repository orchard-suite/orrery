// What a person's words find, in the order they read it: the things the words
// name (their title or key holds them), closest first and the people's kind
// leading each tie (`Closest` in `query.ts`), each with the named things that
// point at it folded under it; then, as a count by kind, the things that only
// mention the words in their other values. The search box, the Search page,
// and an agent's search read this one order.

import type { FindResponse } from '../shared/api.ts'
import { entityId, type Entity, type Filter } from '../shared/model.ts'

/** The things whose title or key holds `words`: what the words name, beside what only mentions them. */
export function namedBy(words: string): Filter {
  return { or: [{ field: '$title', op: 'contains', value: words }, { field: '$key', op: 'contains', value: words }] }
}

/**
 * The named things in their order, each that points at one placed before it
 * folded under that one as `also`: a person's mailbox, accounts, and drives
 * under the person. A thing folds one deep, under the first it points at.
 */
export function fold(ranked: readonly Entity[]): FindResponse['named'] {
  const heads = new Map<string, FindResponse['named'][number]>()
  const out: FindResponse['named'] = []
  for (const entity of ranked) {
    const under = Object.values(entity.relations)
      .flat()
      .map((r) => heads.get(entityId(r)))
      .find((h) => h !== undefined)
    if (under) under.also.push(entity)
    else {
      const head = { entity, also: [] }
      heads.set(entity.id, head)
      out.push(head)
    }
  }
  return out
}

/** The kinds that hold the words only in other values, as counts, most first: every match less what the words name. */
export function mentionsOf(every: Record<string, number>, named: Record<string, number>): FindResponse['mentions'] {
  return Object.entries(every)
    .map(([blueprint, n]) => ({ blueprint, count: n - (named[blueprint] ?? 0) }))
    .filter((m) => m.count > 0)
    .sort((a, b) => b.count - a.count || a.blueprint.localeCompare(b.blueprint))
}
