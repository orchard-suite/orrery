// An action's form, and the run it asks for, shown inside another product's
// page: the addresses of the two pages, and the messages they and the page
// around them send each other. The page around it holds no rule of a form:
// it hands over what it knows, and hears what is filled in and how the run
// stands. An answer that is shown once is never in a message.

import type { ActionRunState } from './model.ts'

/** Marks a message as this contract's, among all a page hears. */
export const EMBED = 'orrery-embed'

/** What a form is filled with: what it runs on, and inputs by name. A null clears what was there. */
export interface Filling {
  entity?: string | null
  inputs: Record<string, unknown>
}

/** What a form holds now. */
export interface Holding {
  entity: string | null
  inputs: Record<string, unknown>
  /** The title of each thing still to fill in. */
  missing: string[]
  /** Each value the form does not take, with why. */
  wrong: string[]
}

/** How a run stands, in words for the head of the card around it. */
export interface Standing {
  run: string
  state: ActionRunState
  /** Its state as a person reads it. */
  word: string
  /** Whether nothing more will happen to it. */
  over: boolean
  title: string
  /** What it runs on, by title; null for an action on nothing. */
  on: string | null
}

/** What the framed page says. */
export type FromEmbed =
  /** It knows who is signed in and can draw. A form waits for its first `fill` before it does. */
  | { type: 'ready'; title: string }
  /** There is nothing to draw, and why. */
  | { type: 'missing'; why: string }
  | { type: 'height'; height: number }
  | ({ type: 'holds' } & Holding)
  | ({ type: 'run' } & Standing)
  /** It was put on a schedule, which has a page of its own. */
  | { type: 'scheduled'; title: string; href: string }
  | { type: 'discard' }
  /** The person has to sign in first, at this address, in a tab of its own. */
  | { type: 'signin'; href: string }

/** What the framed page takes. Nothing here sends the form: that is the person's alone. */
export type ToEmbed = ({ type: 'fill' } & Filling) | { type: 'look'; look: 'dark' | 'light' }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A message the framed page was sent, or null when it is not one it takes. */
export function readToEmbed(data: unknown): ToEmbed | null {
  if (!isRecord(data) || data.from !== EMBED) return null
  if (data.type === 'look') return data.look === 'dark' || data.look === 'light' ? { type: 'look', look: data.look } : null
  if (data.type !== 'fill' || !isRecord(data.inputs)) return null
  const entity = data.entity
  if (entity !== undefined && entity !== null && typeof entity !== 'string') return null
  return { type: 'fill', ...(entity !== undefined ? { entity } : {}), inputs: data.inputs }
}

export type EmbedRoute = { page: 'form'; action: string } | { page: 'run'; run: string } | { page: 'signed-in' }

/** The framed page at an address, or null for any other. */
export function embedRoute(pathname: string): EmbedRoute | null {
  const [root, kind, id, more] = pathname.split('/').filter(Boolean)
  if (root !== 'embed' || more !== undefined) return null
  if (kind === 'signed-in' && id === undefined) return { page: 'signed-in' }
  if (!id) return null
  if (kind === 'actions') return { page: 'form', action: decodeURIComponent(id) }
  return kind === 'runs' ? { page: 'run', run: decodeURIComponent(id) } : null
}
