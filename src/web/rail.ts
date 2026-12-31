import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Route } from '../shared/routes.ts'

/**
 * Whether the rail along the left of a desk is folded to its icons. A
 * person folds it for every page, and it stays as they left it in this
 * browser, like the theme. The model page brings its own blueprint list, and
 * a report is a document read whole, so the rail folds each time a person
 * arrives at either; opening it there lasts only that visit and never changes
 * their choice for the other pages. It folds the same way while Sprout's panel
 * leaves a page too little room, and what the person does then lasts until the
 * panel shuts.
 */
const KEY = 'orrery.rail'
const listeners = new Set<() => void>()

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === 'folded'
  } catch {
    return false
  }
}

let folded = typeof localStorage !== 'undefined' && read()

function choose(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, 'folded')
    else localStorage.removeItem(KEY)
  } catch {
    // A browser that keeps nothing still folds for this page.
  }
  folded = on
  for (const fn of listeners) fn()
}

/** The pages that fold the rail as a person arrives. */
const FOLDS: ReadonlySet<Route['page']> = new Set(['model', 'report'])

/** How long a second press on the rail may still come: the rail stays where it is until then, or that press would land on the page. */
const SECOND_PRESS_MS = 500

/** `on`, once it has held for a while. What is on from the start is on at once. */
function useHeld(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(on)
  if (held && !on) setHeld(false)
  useEffect(() => {
    if (!on || held) return
    const t = setTimeout(() => setHeld(true), ms)
    return () => clearTimeout(t)
  }, [on, held, ms])
  return held && on
}

export interface RailStands {
  folded: boolean
  /** It is about to fold for the panel, so the page already takes the room that frees. */
  folding: boolean
  fold: (folded: boolean) => void
}

/** How the rail stands on this page, and how to fold or open it. `crowded` folds it for the panel beside the page. */
export function useRail(page: Route['page'], crowded = false): RailStands {
  const chosen = useSyncExternalStore((fn) => (listeners.add(fn), () => listeners.delete(fn)), () => folded, () => folded)
  const held = useHeld(crowded, SECOND_PRESS_MS)
  // What folds it, when something does.
  const why = FOLDS.has(page) ? page : held ? 'panel' : null
  const [visit, setVisit] = useState(true)
  const [at, setAt] = useState(why)
  // Arriving at such a page folds the rail again, whatever the last visit did.
  if (at !== why) {
    setAt(why)
    setVisit(true)
  }
  return { folded: why ? visit : chosen, folding: !why && crowded, fold: why ? setVisit : choose }
}
