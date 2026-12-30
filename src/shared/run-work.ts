// What a run is for (ORC-1032): the names of its work and why it is asked
// for, as its asker sends them, and how a hub finds each name in its catalog.

import type { EntityRef } from './model.ts'

/** What an ask says of the work behind it. Both are the asker's words: they never decide who approves a run. */
export interface RunAbout {
  /** The work it is for, each a name the catalog's work goes by: its short name, its key, its id, or its address. */
  work?: string[]
  /** Why it is asked for, in a sentence, for whoever approves it. */
  why?: string
}

/** Which blueprint holds the estate's work, and where each thing the run page shows of it is kept. */
export interface WorkSetting {
  blueprint: string
  /** The key of a piece of work by its short name, such as `default/{name}`; its short name alone when left out. */
  key?: string
  /** The field that says how it stands. */
  state?: string
  /** The field that holds the address a person opens it at, on the work and on what its relations name. */
  url?: string
  /** The relations that say what it is part of: the first that names something is shown. */
  partOf?: string[]
  /** The relations that name what decided it. */
  decidedIn?: string[]
}

/** One thing named on a run's card, with where it opens; null where the catalog holds no address, and it opens in the catalog. */
export interface WorkLink extends EntityRef {
  title: string
  url: string | null
}

export interface RunWorkItem extends WorkLink {
  state: string | null
  partOf: WorkLink[]
  decidedIn: WorkLink[]
}

/** The work a run names, as the catalog holds it now and the reader may see it. */
export interface RunWork {
  items: RunWorkItem[]
  /** The names that found nothing the reader may see. */
  unknown: string[]
}

export const WORK_NAMES_MAX = 20
const NAME_MAX = 300
const WHY_MAX = 500

/** An ask's words as a run keeps them: trimmed, each name once, and no longer than a card holds. Null where it says nothing. */
export function aboutOf(said: RunAbout): { work: string[] | null; why: string | null } {
  const work = [...new Set((said.work ?? []).map((n) => n.trim()).filter((n) => n && n.length <= NAME_MAX))].slice(0, WORK_NAMES_MAX)
  const line = (said.why ?? '').replace(/\s+/g, ' ').trim()
  const why = line.length > WHY_MAX ? `${line.slice(0, WHY_MAX - 1).trimEnd()}…` : line
  return { work: work.length ? work : null, why: why || null }
}

/** What an ask says, with what it leaves out taken from the run it comes from: the run whose job asks, or the round it revises. */
export function aboutFrom(said: RunAbout, from: RunAbout | null | undefined): RunAbout {
  const own = aboutOf(said)
  const before = aboutOf(from ?? {})
  const work = own.work ?? before.work
  const why = own.why ?? before.why
  return { ...(work ? { work } : {}), ...(why ? { why } : {}) }
}

/** What the runs of a change set are for, as one: every work any of them names, and the first reason given. */
export function aboutOfSet(runs: readonly RunAbout[]): RunAbout {
  return aboutFrom({ work: runs.flatMap((r) => r.work ?? []), why: runs.find((r) => r.why)?.why }, null)
}

/** The short name in what an asker sent: the last part of an address or a key, or the name itself. */
export function shortName(name: string): string {
  const path = /^https?:\/\//i.test(name) ? name.replace(/[?#].*$/, '') : name
  return path.replace(/\/+$/, '').split('/').pop() ?? path
}

/** A title that opens with a tracker's key, as the key and then what it names: `SHOP-12 (Prices load at once)`. */
export function workTitle(title: string): string {
  const m = /^([A-Z][A-Z0-9]*-\d+)[:\s]\s*(.+)$/.exec(title)
  return m ? `${m[1]} (${m[2]})` : title
}

/** How a piece of work stands, as a word: `not-started` reads as `Not started`. */
export function stateWord(state: string): string {
  const s = state.replace(/[-_]+/g, ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}
