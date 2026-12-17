// What changed in a kind inside a span (ORY-3013), worked out from the
// history's points (`changesIn` in `value-history.ts`). The history keeps
// layers, never which one won, so each series is played forward from the
// layers as they stood before the span, and a change is named only where
// what an entity shows moved: a field's winning value (`resolve` in
// `values.ts`), a relation's winning targets (`winningLayer` in `read.ts`),
// or its state. Pure: who may see which change is the caller's.

import { STATE_CHANGE, type ChangeKind } from '../shared/api.ts'
import { entityId, type EntityRef, type FieldDef } from '../shared/model.ts'
import type { LinkPoint, ValuePoint } from './value-history.ts'
import { emptyLayers, equal, resolve, type Layers } from './values.ts'

/** One change of one entity: when, what moved, what it held before and after, and whose layer won after it, where one did. */
export interface Change {
  key: string
  at: Date
  kind: ChangeKind
  /** The field or relation id, or `STATE_CHANGE`. */
  field: string
  from: unknown
  to: unknown
  /** The source, or the person, whose layer holds what it changed to. */
  by: string | null
  /** For a link: the targets before and after, which `from` and `to` name by id. */
  targets?: { from: EntityRef[]; to: EntityRef[] }
}

const LAYERS: readonly (keyof Layers)[] = ['ui', 'pushed', 'override', 'git']
const isLayer = (layer: string): layer is keyof Layers => (LAYERS as readonly string[]).includes(layer)

/** Points of one series in order: those before the span first, then the span's by time. */
function series<P extends { key: string; at: Date; before: boolean }>(points: readonly P[], name: (p: P) => string): P[][] {
  const out = new Map<string, P[]>()
  for (const p of points) {
    const id = `${p.key}\u0000${name(p)}`
    const list = out.get(id)
    if (list) list.push(p)
    else out.set(id, [p])
  }
  for (const list of out.values()) list.sort((a, b) => (a.before === b.before ? a.at.getTime() - b.at.getTime() : a.before ? -1 : 1))
  return [...out.values()]
}

/** The span's points of a series, in runs of one moment: what one write moved together is one change. */
function moments<P extends { at: Date; before: boolean }>(list: readonly P[]): P[][] {
  const out: P[][] = []
  for (const p of list) {
    if (p.before) continue
    const last = out.at(-1)
    if (last && last[0]!.at.getTime() === p.at.getTime()) last.push(p)
    else out.push([p])
  }
  return out
}

/**
 * The changes of stored values and of state among `points`. `defOf` gives a
 * field's definition, or null for a field not read: one the blueprint no
 * longer has, or one the hub works out.
 */
export function valueChanges(points: readonly ValuePoint[], defOf: (field: string) => FieldDef | undefined | null): Change[] {
  const out: Change[] = []
  for (const list of series(points, (p) => p.field)) {
    const { key, field } = list[0]!
    if (field === '') {
      let was: unknown = list.find((p) => p.before)?.entry ?? null
      for (const [p] of moments(list)) {
        if (p!.entry === was) continue
        out.push({ key, at: p!.at, kind: 'state', field: STATE_CHANGE, from: was, to: p!.entry, by: null })
        was = p!.entry
      }
      continue
    }
    const def = defOf(field)
    if (def === null) continue
    const layers = emptyLayers()
    const put = (p: ValuePoint) => {
      if (!isLayer(p.layer)) return
      const held: Record<string, unknown> = layers[p.layer]
      if (p.entry && typeof p.entry === 'object') held[field] = p.entry
      else delete held[field]
    }
    for (const p of list) if (p.before) put(p)
    let was = resolve(field, layers, def)?.value ?? null
    for (const moment of moments(list)) {
      for (const p of moment) put(p)
      const now = resolve(field, layers, def)
      const value = now?.value ?? null
      if (equal(was, value)) continue
      out.push({ key, at: moment[0]!.at, kind: 'value', field, from: was, to: value, by: now?.provenance.source ?? null })
      was = value
    }
  }
  return out
}

/** The changes of relations among `points`: each moment a relation's winning targets moved. `winning` names the layer that wins among those its links sit in. */
export function linkChanges(points: readonly LinkPoint[], winning: (layers: string[]) => string): Change[] {
  const out: Change[] = []
  for (const list of series(points, (p) => p.relation)) {
    const { key, relation } = list[0]!
    const held = new Map<string, LinkPoint>()
    const put = (p: LinkPoint) => {
      const id = `${p.layer}\u0000${p.source}\u0000${entityId(p.target)}`
      if (p.present) held.set(id, p)
      else held.delete(id)
    }
    const shown = (): { targets: EntityRef[]; by: string | null } => {
      if (!held.size) return { targets: [], by: null }
      const top = winning([...new Set([...held.values()].map((p) => p.layer))])
      const at = [...held.values()].filter((p) => p.layer === top)
      const targets = [...new Map(at.map((p) => [entityId(p.target), p.target])).values()].sort((a, b) => entityId(a).localeCompare(entityId(b)))
      return { targets, by: at.map((p) => p.source).sort()[0] ?? null }
    }
    for (const p of list) if (p.before) put(p)
    let was = shown().targets
    for (const moment of moments(list)) {
      for (const p of moment) put(p)
      const now = shown()
      if (equal(was.map(entityId), now.targets.map(entityId))) continue
      out.push({ key, at: moment[0]!.at, kind: 'link', field: relation, from: was.map(entityId), to: now.targets.map(entityId), by: now.by, targets: { from: was, to: now.targets } })
      was = now.targets
    }
  }
  return out
}

/** Changes in the order an answer lists them: by when, then by entity, then by what moved. */
export function inOrder(changes: Change[]): Change[] {
  return changes.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key) || a.field.localeCompare(b.field))
}
