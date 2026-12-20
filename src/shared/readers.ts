// Who a report names as its readers (ORY-2007, ORY-2010): each entry is one
// of four kinds, and this is the one reading of them, for the hub that judges
// them and the page that shows them.
//
// - a person, by sign-in address: `ada@example.org`
// - everyone who signs in: `everyone`
// - an audience of the access policy, read live: `audience:<id>`
// - the people the report's home names by one of its relations, read live:
//   `home:<relation>`, such as `home:lead`

/** An email address, as a reader or a recipient is named. */
export const ADDRESS = /^[^\s@<>"']+@[^\s@<>"']+\.[A-Za-z]{2,}$/

export const EVERYONE = 'everyone'
const AUDIENCE = 'audience:'
const HOME = 'home:'
const NAME = /^[A-Za-z0-9_-]+$/

export type ReaderEntry =
  | { kind: 'person'; address: string }
  | { kind: 'everyone' }
  | { kind: 'audience'; id: string }
  | { kind: 'home'; relation: string }

/** One entry read, or null when it is none of the four kinds. */
export function parseReader(raw: string): ReaderEntry | null {
  const s = raw.trim()
  if (s.toLowerCase() === EVERYONE) return { kind: 'everyone' }
  if (s.toLowerCase().startsWith(AUDIENCE)) {
    const id = s.slice(AUDIENCE.length).trim()
    return NAME.test(id) ? { kind: 'audience', id } : null
  }
  if (s.toLowerCase().startsWith(HOME)) {
    const relation = s.slice(HOME.length).trim()
    return NAME.test(relation) ? { kind: 'home', relation } : null
  }
  return ADDRESS.test(s) ? { kind: 'person', address: s.toLowerCase() } : null
}

/** An entry as it is kept: an address in lower case, the rest as written with their prefix in lower case. */
export function readerText(entry: ReaderEntry): string {
  if (entry.kind === 'person') return entry.address
  if (entry.kind === 'everyone') return EVERYONE
  return entry.kind === 'audience' ? `${AUDIENCE}${entry.id}` : `${HOME}${entry.relation}`
}

/** What an entry means, in words, for a person reading who may read a report. */
export function readerWords(raw: string, audienceTitle?: (id: string) => string | null): string {
  const entry = parseReader(raw)
  if (!entry) return raw
  if (entry.kind === 'person') return entry.address
  if (entry.kind === 'everyone') return 'Everyone who signs in'
  if (entry.kind === 'audience') return `Audience: ${audienceTitle?.(entry.id) ?? entry.id}`
  return `Its home's ${entry.relation.replace(/_/g, ' ')}`
}
