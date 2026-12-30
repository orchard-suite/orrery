// What a run will do, thing by thing: the value of a `planned` input. A
// backend that plans before it changes (an infrastructure apply, a migration)
// names each thing it will remove, replace, change, add, or take in, and the
// parts of it that move. It may also say each thing in plain words: a picture
// from the icon set, a title, what kind of thing it is, who it lets in and to
// do what, and its own text of the change; and, for the plan as a whole, why it
// was asked for and the edits that bring it about, which are its cause and are
// never counted as changes. The run's page counts and draws it; the hub reads
// nothing else into it.

import { BRAND_ICONS, CUSTOM_ICON_NAME } from './icons.ts'

/** What happens to one thing, riskiest first: the order every count and list is in. */
export const PLANNED_ACTS = ['remove', 'replace', 'change', 'add', 'import'] as const
export type PlannedAct = (typeof PLANNED_ACTS)[number]

/** What happens to one part of a thing: added, removed, changed, known only once it runs, or the reason the thing is replaced. */
export const PART_HOWS = ['added', 'removed', 'changed', 'later', 'replaces'] as const
export type PartHow = (typeof PART_HOWS)[number]

export interface PlannedPart {
  name: string
  how?: PartHow
  /** The part in plain words: "location". */
  title?: string
  /** What it holds before, and after, where the backend may show it. */
  was?: string
  now?: string
}

/** A thing in plain words: its title, a picture from the icon set, and what kind of thing it is. */
export interface PlannedThing {
  title: string
  icon?: string
  /** What kind of thing it is, as a noun a count can stand before: "managed identity". */
  about?: string
  /** Its id where it lives, shown under its title. */
  id?: string
  /** Why the title is only an id, in the backend's words, shown in place of the id: "Name not found". */
  unnamed?: string
  /** The catalog's entity it is, by id. Only the hub says it, as it names a thing (`withNames`): a backend's own word for it is not read. */
  entity?: string
}

/** What the catalog calls a thing a plan could give only an id for. */
export type PlannedName = Required<Pick<PlannedThing, 'title' | 'entity'>> & Pick<PlannedThing, 'icon' | 'about'>

/** Who a thing lets in, to do what, and on what: "k8s-graft can read the secret in graft-token". */
export interface PlannedAccess {
  who: PlannedThing
  /** What they may do, worded to read after "can" and before what it is on: "read the secret in", "sign in as". */
  can: string
  on: PlannedThing
  /** Where they may do it, where that is not the thing itself: "Chat", read as "in Chat". */
  in?: string
  /** The backend's own name for the grant, such as a role. */
  role?: string
  /** How far it reaches, where that is wider than one thing: "whole directory". */
  wide?: string
}

export interface PlannedItem {
  act: PlannedAct
  /** What kind of thing it is, in the backend's words. */
  kind?: string
  /** Which thing, in the backend's words. */
  name: string
  parts?: PlannedPart[]
  /** The thing in plain words. */
  title?: string
  icon?: string
  about?: string
  /** What else a reader should know of this change, in a sentence or two, under its line: what the access reaches, or where it comes from. */
  detail?: string
  /** Set where the thing is a grant: who it lets in. */
  access?: PlannedAccess
  /** The backend's own text of this change, folded under its line. */
  code?: string
}

/** Where the plan lands, and whether people use it there. */
export interface PlannedWhere {
  name: string
  live?: boolean
}

/** An edit that brings the plan about: its cause, shown under what it does and never counted as a change. */
export interface PlannedEdit {
  /** What was edited, such as a file. */
  title: string
  /** What the edit does there, in a few words. */
  says?: string
  /** The edit as a diff, folded under it: a line starts with `+`, `-`, or a space. */
  code?: string
}

export interface Planned {
  items: PlannedItem[]
  where?: PlannedWhere
  /** Why the change was made, in its maker's words. */
  why?: string
  /** Why the backend leaves a change like this to a person, in a sentence. Shown only where the judge asks people over what the backend left unnamed. */
  asks?: string
  edits?: PlannedEdit[]
}

/** Whether a value is a plan, as the hub keeps one. */
export const isPlanned = (v: unknown): v is Planned => !!v && typeof v === 'object' && Array.isArray((v as Planned).items)

/** The most things one plan names, and the most parts one thing names. */
export const PLANNED_MOST = 2000
export const PARTS_MOST = 200
/** The most edits one plan names. */
export const EDITS_MOST = 200
const NAME_MOST = 500
/** The most one thing's own text holds. */
export const CODE_MOST = 4000

const word = (v: unknown, most: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= most

/** A thing in plain words, or why it is not one. */
function readThing(v: unknown, at: string): { ok: true; thing: PlannedThing } | { ok: false; error: string } {
  const t = (v ?? {}) as Record<string, unknown>
  if (!word(t.title, NAME_MOST)) return { ok: false, error: `${at}: expected a title of at most ${NAME_MOST} characters` }
  const thing: PlannedThing = { title: t.title }
  if (t.icon !== undefined) {
    if (typeof t.icon !== 'string' || !CUSTOM_ICON_NAME.test(t.icon)) return { ok: false, error: `${at}: an icon is a name from the icon set` }
    thing.icon = t.icon
  }
  if (t.about !== undefined) {
    if (!word(t.about, NAME_MOST)) return { ok: false, error: `${at}: expected what it is in at most ${NAME_MOST} characters` }
    thing.about = t.about
  }
  for (const k of ['id', 'unnamed'] as const) {
    if (t[k] === undefined) continue
    if (!word(t[k], NAME_MOST)) return { ok: false, error: `${at}: ${k} is at most ${NAME_MOST} characters` }
    thing[k] = t[k]
  }
  return { ok: true, thing }
}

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
    if (it.title !== undefined || it.icon !== undefined || it.about !== undefined) {
      const thing = readThing({ title: it.title ?? it.name, icon: it.icon, about: it.about }, at)
      if (!thing.ok) return thing
      if (it.title !== undefined) item.title = thing.thing.title
      if (thing.thing.icon) item.icon = thing.thing.icon
      if (thing.thing.about) item.about = thing.thing.about
    }
    if (it.access !== undefined) {
      const a = (it.access ?? {}) as Record<string, unknown>
      const who = readThing(a.who, `${at}: who`)
      if (!who.ok) return who
      const on = readThing(a.on, `${at}: on`)
      if (!on.ok) return on
      if (!word(a.can, NAME_MOST)) return { ok: false, error: `${at}: access needs what they can do, in at most ${NAME_MOST} characters` }
      const access: PlannedAccess = { who: who.thing, can: a.can, on: on.thing }
      for (const k of ['in', 'role', 'wide'] as const) {
        if (a[k] === undefined) continue
        if (!word(a[k], NAME_MOST)) return { ok: false, error: `${at}: access ${k} is at most ${NAME_MOST} characters` }
        access[k] = a[k]
      }
      item.access = access
    }
    if (it.detail !== undefined) {
      if (!word(it.detail, NAME_MOST)) return { ok: false, error: `${at}: detail is at most ${NAME_MOST} characters` }
      item.detail = it.detail
    }
    if (it.code !== undefined) {
      if (!word(it.code, CODE_MOST)) return { ok: false, error: `${at}: code is at most ${CODE_MOST} characters` }
      item.code = it.code
    }
    if (it.parts !== undefined) {
      if (!Array.isArray(it.parts) || it.parts.length > PARTS_MOST) return { ok: false, error: `${at}: expected at most ${PARTS_MOST} parts` }
      const parts: PlannedPart[] = []
      for (const p of it.parts as unknown[]) {
        const part = (p ?? {}) as Record<string, unknown>
        if (!word(part.name, NAME_MOST)) return { ok: false, error: `${at}: every part needs a name of at most ${NAME_MOST} characters` }
        if (part.how !== undefined && !PART_HOWS.includes(part.how as PartHow)) return { ok: false, error: `${at}: a part's how must be one of ${PART_HOWS.join(', ')}` }
        const kept: PlannedPart = { name: part.name as string }
        if (part.how !== undefined) kept.how = part.how as PartHow
        for (const k of ['title', 'was', 'now'] as const) {
          if (part[k] === undefined) continue
          if (typeof part[k] !== 'string' || (part[k] as string).length > NAME_MOST) return { ok: false, error: `${at}: a part's ${k} is text of at most ${NAME_MOST} characters` }
          kept[k] = part[k] as string
        }
        parts.push(kept)
      }
      if (parts.length) item.parts = parts
    }
    read.push(item)
  }
  const planned: Planned = { items: read }
  const where = (v as { where?: unknown }).where
  if (where !== undefined) {
    const w = (where ?? {}) as Record<string, unknown>
    if (!word(w.name, NAME_MOST)) return { ok: false, error: `where: expected a name of at most ${NAME_MOST} characters` }
    if (w.live !== undefined && typeof w.live !== 'boolean') return { ok: false, error: 'where: live is true or false' }
    planned.where = w.live === undefined ? { name: w.name } : { name: w.name, live: w.live }
  }
  for (const k of ['why', 'asks'] as const) {
    const said = (v as Record<string, unknown>)[k]
    if (said === undefined) continue
    if (!word(said, NAME_MOST)) return { ok: false, error: `${k}: expected words of at most ${NAME_MOST} characters` }
    planned[k] = said
  }
  const edits = (v as { edits?: unknown }).edits
  if (edits !== undefined) {
    if (!Array.isArray(edits) || edits.length > EDITS_MOST) return { ok: false, error: `edits: expected at most ${EDITS_MOST}` }
    const kept: PlannedEdit[] = []
    for (const [i, raw] of (edits as unknown[]).entries()) {
      const e = (raw ?? {}) as Record<string, unknown>
      if (!word(e.title, NAME_MOST)) return { ok: false, error: `edit ${i + 1}: expected a title of at most ${NAME_MOST} characters` }
      const edit: PlannedEdit = { title: e.title }
      if (e.says !== undefined) {
        if (!word(e.says, NAME_MOST)) return { ok: false, error: `edit ${i + 1}: says is at most ${NAME_MOST} characters` }
        edit.says = e.says
      }
      if (e.code !== undefined) {
        if (!word(e.code, CODE_MOST)) return { ok: false, error: `edit ${i + 1}: code is at most ${CODE_MOST} characters` }
        edit.code = e.code
      }
      kept.push(edit)
    }
    if (kept.length) planned.edits = kept
  }
  return { ok: true, planned }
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

const num = (n: number) => n.toLocaleString('en-US')
const listed = (parts: string[]) => (parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')}${parts.length > 2 ? ',' : ''} and ${parts.at(-1)}`)
const sentence = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}.`

/** A noun counted: "1 secret", "2 secrets", "2 identities". English, as every word the hub says is. */
export function counted(n: number, noun: string): string {
  if (n === 1) return `${num(n)} ${noun}`
  const plural = /[^aeiou]y$/.test(noun) ? `${noun.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/.test(noun) ? `${noun}es` : `${noun}s`
  return `${num(n)} ${plural}`
}

const NAMES: ReadonlySet<string> = new Set(BRAND_ICONS)

/** A kind's title as it reads inside a sentence: "App registration" is "app registration"; a name such as "Azure" or "VM" keeps its capitals. */
export function inSentence(title: string): string {
  const first = title.split(' ')[0]!
  return /^[A-Z][a-z]*$/.test(first) && !NAMES.has(first.toLowerCase()) ? `${title.charAt(0).toLowerCase()}${title.slice(1)}` : title
}

/** The one value every item shares, or nothing. */
const shared = <T>(values: T[]): T | undefined => (values.length && values.every((v) => v === values[0]) ? values[0] : undefined)

/** Whether the backend said its plan in plain words: then the plan is said by what it does to whom. */
const plain = (p: Planned) => p.items.some((i) => i.access || i.title || i.about)

/** The line under a thing's title: why it has no name, or its id. */
export const underTitle = (t: PlannedThing): string | undefined => t.unnamed ?? t.id

/** The ids of the things the backend could read no name for. */
export function unnamedIds(p: Planned): string[] {
  return [...new Set(p.items.flatMap((i) => (i.access ? [i.access.who, i.access.on] : [])).flatMap((t) => (t.unnamed && t.id ? [t.id] : [])))]
}

/** The plan with each thing it could not name called what the catalog calls it, its id kept under its title; one the names do not hold stays as the backend said it. */
export function withNames(p: Planned, names: Readonly<Record<string, PlannedName>> | undefined): Planned {
  if (!names || !Object.keys(names).length) return p
  const named = (t: PlannedThing): PlannedThing => {
    const name = t.unnamed && t.id && Object.hasOwn(names, t.id) ? names[t.id] : undefined
    if (!name) return t
    const { unnamed: _, ...rest } = t
    return { ...rest, ...name }
  }
  return { ...p, items: p.items.map((i) => (i.access ? { ...i, access: { ...i.access, who: named(i.access.who), on: named(i.access.on) } } : i)) }
}

/** The one person or thing a plan is all about: every item gives it access, or every item takes its access away. */
export function plannedWho(p: Planned): PlannedThing | undefined {
  const access = p.items.flatMap((i) => i.access ?? [])
  if (!access.length || access.length !== p.items.length) return undefined
  const act = shared(p.items.map((i) => i.act))
  if (act !== 'add' && act !== 'remove') return undefined
  // Two things may share a title: their ids tell them apart.
  return shared(access.map((a) => `${a.who.title}\n${a.who.id ?? ''}`)) === undefined ? undefined : access[0]!.who
}

/** The most words a kind of thing is named in. */
const NOUN_WORDS = 3
/** Whether words name a kind of thing, so a number can stand before them: "managed identity" does; "1 person gains it" and a raw type such as `role_assignment` do not. */
const isNoun = (s: string | undefined): s is string => !!s && !/[\d_.]/.test(s) && s.trim().split(/\s+/).length <= NOUN_WORDS

/** What a count of these things calls them: the kind they share, in a person's words or else the backend's, or "access" where each is one, or "thing". */
export function nounOf(items: PlannedItem[]): string {
  const said = shared(items.map((i) => (isNoun(i.about) ? i.about : isNoun(i.kind) ? i.kind : i.access ? 'access' : undefined)?.toLowerCase()))
  return said ?? 'thing'
}

/** The plan in one sentence. A plan of one access says it whole: "Lets reader-app read the secret in app-token." A plan said in plain words is said by what it does: "k8s-graft loses access to 2 secrets.", "Makes 1 managed identity, gives 2 accesses, and takes 1 away."; any other by its counts: "Removes 1, replaces 1, and adds 3." */
export function plannedText(p: Planned): string {
  if (!p.items.length) return 'Changes nothing.'
  if (!plain(p)) return sentence(listed(plannedCounts(p).map(([act, n]) => `${PLANNED_VERB[act]} ${num(n)}`)))
  const access = p.items.filter((i) => i.access)
  // One person or thing gaining, or losing, access is the whole plan: say it as that.
  const who = plannedWho(p)?.title
  if (who) {
    const only = access.length === 1 ? access[0]! : undefined
    if (only) {
      const { can, on, in: at } = only.access!
      const does = `${can} ${on.title}${at ? ` in ${at}` : ''}.`
      return only.act === 'add' ? `Lets ${who} ${does}` : `${who} can no longer ${does}`
    }
    const on = shared(access.map((i) => i.access!.on.title))
    const about = shared(access.map((i) => i.access!.on.about?.toLowerCase()))
    const n = access.length
    if (access[0]!.act === 'add') return on ? `${who} gets ${counted(n, 'permission')} on ${on}.` : `${who} gets access to ${counted(n, about ?? 'thing')}.`
    return on ? `${who} loses ${counted(n, 'permission')} on ${on}.` : `${who} loses access to ${counted(n, about ?? 'thing')}.`
  }
  const things = p.items.filter((i) => !i.access)
  const of = (act: PlannedAct) => things.filter((i) => i.act === act)
  const gives = access.filter((i) => i.act === 'add').length
  const takes = access.filter((i) => i.act === 'remove').length
  // A number stands only before the kind of thing it counts.
  const counts = (verb: string, items: PlannedItem[]) => items.length && `${verb} ${counted(items.length, nounOf(items))}`
  const parts = [
    counts('replaces', p.items.filter((i) => i.act === 'replace')),
    counts('removes', of('remove')),
    counts('makes', of('add')),
    gives && `gives ${counted(gives, 'access')}`,
    takes && `takes ${num(takes)} away`,
    counts('changes', p.items.filter((i) => i.act === 'change')),
    counts('takes in', of('import')),
  ].filter((x): x is string => !!x)
  return sentence(listed(parts))
}

/** The groups a plan is read in, riskiest first. */
export const PLANNED_GROUPS = ['removed', 'replaced', 'lost', 'given', 'changed', 'made', 'taken'] as const
export type PlannedGroup = (typeof PLANNED_GROUPS)[number]

/** Each group's heading. */
export const PLANNED_HEADING: Record<PlannedGroup, string> = { removed: 'Removed', replaced: 'Destroyed and made again', lost: 'Access taken away', given: 'Access given', changed: 'Changed in place', made: 'New things', taken: 'Taken in' }

/** The heading over the edits that bring a plan about. */
export const behind = (n: number): string => (n === 1 ? 'The edit behind it' : 'The edits behind it')

/** Which group a thing is read in: a grant given or taken away is apart from a thing made or removed. */
export function plannedGroup(i: PlannedItem): PlannedGroup {
  if (i.act === 'replace') return 'replaced'
  if (i.act === 'change') return 'changed'
  if (i.act === 'import') return 'taken'
  if (i.access) return i.act === 'add' ? 'given' : 'lost'
  return i.act === 'add' ? 'made' : 'removed'
}

/** The plan in its groups, riskiest first, each in the order the backend named its things, leaving out what is empty. */
export function plannedGroups(p: Planned): [PlannedGroup, PlannedItem[]][] {
  return PLANNED_GROUPS.map((g) => [g, p.items.filter((i) => plannedGroup(i) === g)] as [PlannedGroup, PlannedItem[]]).filter(([, l]) => l.length > 0)
}

/** What a list of runs carries of a plan beside its sentence: how many things each group holds, riskiest first and none empty, and where the plan lands. */
export interface PlannedShort {
  counts: [PlannedGroup, number][]
  where?: PlannedWhere
}

export function plannedShort(p: Planned): PlannedShort {
  const n = new Map<PlannedGroup, number>()
  for (const i of p.items) n.set(plannedGroup(i), (n.get(plannedGroup(i)) ?? 0) + 1)
  return { counts: PLANNED_GROUPS.flatMap((g): [PlannedGroup, number][] => (n.has(g) ? [[g, n.get(g)!]] : [])), ...(p.where ? { where: p.where } : {}) }
}

/** A part in plain words: its title, or its name with the backend's wrapping taken off (`body["audiences"]` is "audiences"). */
export const partWords = (p: PlannedPart): string => p.title ?? /^\w+\["([^"]+)"\]$/.exec(p.name)?.[1] ?? p.name

/**
 * Things changed alike as one: the same act, on the same kind of thing, with
 * the same parts moving, each group where its first thing stands. A grant, and
 * a thing whose kind or parts the backend did not say, stands alone.
 */
export function plannedAlike(items: PlannedItem[]): PlannedItem[][] {
  const alike = new Map<string, PlannedItem[]>()
  for (const [n, i] of items.entries()) {
    const key = i.access || !i.about || !i.parts?.length ? String(n) : JSON.stringify([i.act, i.about, i.parts])
    const kept = alike.get(key)
    if (kept) kept.push(i)
    else alike.set(key, [i])
  }
  return [...alike.values()]
}
