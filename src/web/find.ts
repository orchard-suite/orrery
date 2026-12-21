// What the search box and the Search page say of what a search found
// (`FindResponse`): pure, so it is tested alone.

import type { Entity } from '../shared/model.ts'

/** The kinds of the things folded under one, in the order they came, each with how many: "Mailbox, OneDrive (2)". */
export function alsoLine(also: readonly Entity[], name: (blueprint: string) => string): string {
  const counts = new Map<string, number>()
  for (const e of also) counts.set(e.blueprint, (counts.get(e.blueprint) ?? 0) + 1)
  return [...counts].map(([bp, n]) => (n > 1 ? `${name(bp)} (${n})` : name(bp))).join(', ')
}
