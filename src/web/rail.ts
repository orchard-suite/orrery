import { useState, useSyncExternalStore } from 'react'
import type { Route } from '../shared/routes.ts'

/**
 * Whether the rail along the left of a desk is folded to its icons. A
 * person folds it for every page, and it stays as they left it in this
 * browser, like the theme. The model page brings its own blueprint list, and
 * a report is a document read whole, so the rail folds each time a person
 * arrives at either; opening it there lasts only that visit and never changes
 * their choice for the other pages.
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

/** Whether the rail is folded on this page, and how to fold or open it. */
export function useRail(page: Route['page']): [boolean, (folded: boolean) => void] {
  const chosen = useSyncExternalStore((fn) => (listeners.add(fn), () => listeners.delete(fn)), () => folded, () => folded)
  const own = FOLDS.has(page)
  const [visit, setVisit] = useState(true)
  const [at, setAt] = useState(page)
  // Arriving at such a page folds the rail again, whatever the last visit did.
  if (at !== page) {
    setAt(page)
    if (own) setVisit(true)
  }
  return own ? [visit, setVisit] : [chosen, choose]
}
