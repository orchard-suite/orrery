// Whether two runs of one action on one thing asked for the same work, so a
// failure can say that it worked later. What names a version (a commit, an
// image's digest) may differ: trying again after a fix always moves it.
// Anything else that differs makes two asks, so a doubt says nothing.

import type { ActionInputDef } from './model.ts'

/** The kinds of input that carry what one run would do, never what it was asked for. */
const CARRIED: ReadonlySet<ActionInputDef['type']> = new Set(['attachment', 'planned', 'change'])

/** The inputs that say nothing of whether two runs asked for the same work, by name. */
export const carriedInputs = (defs: Record<string, Pick<ActionInputDef, 'type'>> | undefined): string[] => Object.entries(defs ?? {}).flatMap(([name, d]) => (CARRIED.has(d.type) ? [name] : []))

/** A hash that stands alone, as a commit does: 7 to 64 hex characters, with a letter and a digit, so a date is none and neither is a part of a GUID. */
const HASH = /(?<![\w-])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,64}(?![\w-])/g

function plain(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(HASH, '#')
  if (Array.isArray(value)) return value.map(plain)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, plain(v)]))
  return value
}

/** What a run asked for, as text that two runs asking for the same work share. An input left empty is one not given. */
export function askOf(inputs: Record<string, unknown>, carried: readonly string[]): string {
  return JSON.stringify(plain(Object.fromEntries(Object.entries(inputs).filter(([name, v]) => !carried.includes(name) && v !== null && v !== undefined && v !== ''))))
}
