// How the catalog's shared layout reads: which part each group sits in, the
// order of the groups and of the blueprints inside them, and how a list of
// lines and groups is laid out again after a person moves one. The hub sorts
// its list of blueprints by it, and the web app reads its parts and lays out
// a move with it.

import { UNGROUPED, type CatalogLayout, type CatalogSection, type SectionSort } from './api.ts'

/** One part of the catalog: the lead (`line` null), or the section under the line at `line` in `sections`. */
export interface CatalogPart {
  line: number | null
  title: string
  sort: SectionSort
  groups: string[]
}

const byName = (a: string, b: string) => a.localeCompare(b)

/**
 * The groups present, in the parts the layout lays them out in. A group the
 * layout names twice sits where it is named first; one it names that is not
 * present is left out. A group nothing names joins the last part, by name.
 * A section kept by name lists its groups by name.
 */
export function partsOf(layout: Pick<CatalogLayout, 'order' | 'sections'>, present: Iterable<string>): CatalogPart[] {
  const left = new Set(present)
  const take = (names: string[]) => names.filter((g) => left.delete(g))
  const parts: CatalogPart[] = [{ line: null, title: '', sort: 'curated', groups: take(layout.order) }]
  for (const [i, s] of (layout.sections ?? []).entries()) parts.push({ line: i, title: s.title, sort: s.sort, groups: take(s.groups) })
  parts.at(-1)!.groups.push(...[...left].sort(byName))
  for (const part of parts) if (part.sort === 'name') part.groups.sort(byName)
  return parts
}

/** The groups present, in the order the layout lays them out. */
export const groupOrder = (layout: Pick<CatalogLayout, 'order' | 'sections'>, present: Iterable<string>): string[] => partsOf(layout, present).flatMap((p) => p.groups)

/**
 * The blueprints in the catalog's order: by group, the blueprints with no
 * group last; inside a group, those the layout names first, in its order,
 * and the rest by title, so a new blueprint lands at the bottom.
 */
export function arrange<T extends { id: string; title: string; group?: string }>(list: T[], layout: Pick<CatalogLayout, 'order' | 'sections' | 'blueprints'>): T[] {
  const order = groupOrder(layout, new Set(list.flatMap((b) => (b.group ? [b.group] : []))))
  const rank = (group: string | undefined) => (group ? order.indexOf(group) : order.length)
  const place = (b: T): number => {
    const named = layout.blueprints[b.group ?? UNGROUPED] ?? []
    const at = named.indexOf(b.id)
    return at < 0 ? named.length : at
  }
  return [...list].sort((a, b) => rank(a.group) - rank(b.group) || place(a) - place(b) || a.title.localeCompare(b.title))
}

/** A line's mark in the list of lines and groups a person moves among. */
export const lineMark = (at: number) => `line:${at}`
/** A group's mark in that list. */
export const groupMark = (group: string) => `group:${group}`

/** The parts as one list of marks, each line before the groups under it. */
export const marksOf = (parts: CatalogPart[]): string[] => parts.flatMap((p) => [...(p.line === null ? [] : [lineMark(p.line)]), ...p.groups.map(groupMark)])

/**
 * The layout a list of marks stands for: the groups before the first line are
 * the lead, and each line starts its section again, keeping the title and the
 * sort `sections` holds for it. A line the marks leave out is gone, and its
 * groups join the part above.
 */
export function laidOut(marks: string[], sections: CatalogSection[]): Pick<CatalogLayout, 'order' | 'sections'> {
  const order: string[] = []
  const out: CatalogSection[] = []
  let into = order
  for (const mark of marks) {
    if (mark.startsWith('group:')) {
      into.push(mark.slice('group:'.length))
      continue
    }
    const was = sections[Number(mark.slice('line:'.length))]
    if (!was) continue
    const section: CatalogSection = { title: was.title, sort: was.sort, groups: [] }
    out.push(section)
    into = section.groups
  }
  return { order, sections: out }
}

/** `ids` with `id` put just before `target`, or just after it. Null when that is where it already stands, or either is not there. */
export function placed(ids: string[], id: string, target: string, after: boolean): string[] | null {
  if (id === target || !ids.includes(id) || !ids.includes(target)) return null
  const next = ids.filter((other) => other !== id)
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, id)
  return next.every((other, i) => other === ids[i]) ? null : next
}
