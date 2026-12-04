// What a run will do, thing by thing: the value of a `planned` input. A
// backend that plans before it changes (an infrastructure apply, a migration)
// names each thing it will remove, replace, change, add, or take in, and the
// parts of it that move. The run's page counts and draws it; the hub reads
// nothing else into it.

/** What happens to one thing, riskiest first: the order every count and list is in. */
export const PLANNED_ACTS = ['remove', 'replace', 'change', 'add', 'import'] as const
export type PlannedAct = (typeof PLANNED_ACTS)[number]

/** What happens to one part of a thing: added, removed, changed, known only once it runs, or the reason the thing is replaced. */
export const PART_HOWS = ['added', 'removed', 'changed', 'later', 'replaces'] as const
export type PartHow = (typeof PART_HOWS)[number]

export interface PlannedPart {
  name: string
  how?: PartHow
}

export interface PlannedItem {
  act: PlannedAct
  /** What kind of thing it is, in the backend's words. */
  kind?: string
  /** Which thing, in the backend's words. */
  name: string
  parts?: PlannedPart[]
}

export interface Planned {
  items: PlannedItem[]
}

/** The most things one plan names, and the most parts one thing names. */
export const PLANNED_MOST = 2000
export const PARTS_MOST = 200
const NAME_MOST = 500

const word = (v: unknown, most: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= most

/** A plan from an object, or JSON text of one, or why it is not one. */
export function readPlanned(value: unknown): { ok: true; planned: Planned } | { ok: false; error: string } {
  let v = value
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v)
    } catch {
      return { ok: false, error: 'expected a plan: an object with items, or JSON text of one' }
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v) || !Array.isArray((v as { items?: unknown }).items)) return { ok: false, error: 'expected a plan: an object with items' }
  const items = (v as { items: unknown[] }).items
  if (items.length > PLANNED_MOST) return { ok: false, error: `expected at most ${PLANNED_MOST} items` }
  const read: PlannedItem[] = []
  for (const [i, raw] of items.entries()) {
    const at = `item ${i + 1}`
    if (!raw || typeof raw !== 'object') return { ok: false, error: `${at}: expected an object` }
    const it = raw as Record<string, unknown>
    if (!PLANNED_ACTS.includes(it.act as PlannedAct)) return { ok: false, error: `${at}: act must be one of ${PLANNED_ACTS.join(', ')}` }
    if (!word(it.name, NAME_MOST)) return { ok: false, error: `${at}: expected a name of at most ${NAME_MOST} characters` }
    if (it.kind !== undefined && !word(it.kind, NAME_MOST)) return { ok: false, error: `${at}: expected a kind of at most ${NAME_MOST} characters` }
    const item: PlannedItem = { act: it.act as PlannedAct, name: it.name as string }
    if (it.kind !== undefined) item.kind = it.kind as string
    if (it.parts !== undefined) {
      if (!Array.isArray(it.parts) || it.parts.length > PARTS_MOST) return { ok: false, error: `${at}: expected at most ${PARTS_MOST} parts` }
      const parts: PlannedPart[] = []
      for (const p of it.parts as unknown[]) {
        const part = (p ?? {}) as Record<string, unknown>
        if (!word(part.name, NAME_MOST)) return { ok: false, error: `${at}: every part needs a name of at most ${NAME_MOST} characters` }
        if (part.how !== undefined && !PART_HOWS.includes(part.how as PartHow)) return { ok: false, error: `${at}: a part's how must be one of ${PART_HOWS.join(', ')}` }
        parts.push(part.how === undefined ? { name: part.name as string } : { name: part.name as string, how: part.how as PartHow })
      }
      if (parts.length) item.parts = parts
    }
    read.push(item)
  }
  return { ok: true, planned: { items: read } }
}

/** How many things each act touches, in the order of `PLANNED_ACTS`, leaving out what touches none. */
export function plannedCounts(p: Planned): [PlannedAct, number][] {
  return PLANNED_ACTS.map((act) => [act, p.items.filter((i) => i.act === act).length] as [PlannedAct, number]).filter(([, n]) => n > 0)
}

/** The items riskiest first, each act in the order the backend named them. */
export function plannedOrder(p: Planned): PlannedItem[] {
  return PLANNED_ACTS.flatMap((act) => p.items.filter((i) => i.act === act))
}

/** What each act does to a thing, as a verb. */
export const PLANNED_VERB: Record<PlannedAct, string> = { remove: 'removes', replace: 'replaces', change: 'changes', add: 'adds', import: 'takes in' }

/** The plan in one sentence: "Removes 1, replaces 1, and adds 3." */
export function plannedText(p: Planned): string {
  const parts = plannedCounts(p).map(([act, n]) => `${PLANNED_VERB[act]} ${n.toLocaleString('en-US')}`)
  if (!parts.length) return 'Changes nothing.'
  const said = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')}${parts.length > 2 ? ',' : ''} and ${parts.at(-1)}`
  return `${said[0]!.toUpperCase()}${said.slice(1)}.`
}
