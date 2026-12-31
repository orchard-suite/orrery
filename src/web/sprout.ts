// Sprout beside every page: the estate's Vantage draws the chat in a panel
// at the right (`@orchard-suite/ui/sprout`), and this holds the app's half.
// One panel for the whole app, so it stays open while the person moves from
// page to page. The panel takes its room from the page: the rail folds first,
// and then the page lays itself out for the width it has left, not the
// window's (the `lg`, `xl`, `2xl`, `strip`, and `desk` variants in
// `styles.css`).

import { SproutStore, sproutRoom, useSprout, useSproutRoom } from '@orchard-suite/ui/sprout'
import { useQuery } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { Route } from '../shared/routes.ts'
import { useWhoAmI, viewingAs } from './api.ts'
import { PAGES, track } from './telemetry.ts'
import { SPROUT_OPENED } from '../shared/usage.ts'

export const sprout = new SproutStore()

/** The rail's two widths, in pixels. */
export const RAIL = { folded: 56, open: 312 } as const
/** The narrowest a page beside the panel gets, and the width below which the rail folds to give it room. */
const PAGE_LEAST = 560
const PAGE_WISH = 980
/** What the panel leaves of the window at its widest. */
export const PANEL_LEAVES = RAIL.folded + PAGE_LEAST

/** The layouts a page steps up to, each by the window it needs, as `styles.css` names them. */
const LAYOUTS = { lg: 1024, xl: 1280, desk: 1280, strip: 1400, '2xl': 1536 } as const
export type PageLayout = keyof typeof LAYOUTS

/** The layouts a window this wide is too narrow for. */
export const layoutsBelow = (width: number): PageLayout[] => (Object.keys(LAYOUTS) as PageLayout[]).filter((l) => width < LAYOUTS[l])

/** Where the page ends on the right, in pixels from the window's left: a menu or a note a page places by hand stops there. */
export const pageRight = (): number => innerWidth - (typeof matchMedia === 'function' ? sproutRoom(sprout, PANEL_LEAVES) : 0)

/**
 * The width a page lays itself out for: the window's, and beside the panel
 * the width of the window that would give this page as much room with the
 * panel shut and the rail open. So a page has one set of steps, with the
 * panel or without it.
 */
const PageWidth = createContext(Infinity)
export const PageWidthProvider = PageWidth.Provider
export const usePageWidth = (): number => useContext(PageWidth)
export const useTooNarrowFor = (layout: PageLayout): boolean => useContext(PageWidth) < LAYOUTS[layout]

const useWindowWidth = (): number => {
  const [w, setW] = useState(() => innerWidth)
  useEffect(() => {
    const on = () => setW(innerWidth)
    addEventListener('resize', on)
    return () => removeEventListener('resize', on)
  }, [])
  return w
}

export interface PageRoom {
  /** The panel's room at the right of the window. */
  panel: number
  /** What the panel leaves for the rail and the page. */
  left: number
  /** An open rail would leave the page beside the panel too narrow to read well. */
  crowded: boolean
}

/** The room the rail and the page share, beside the panel. */
export function usePageRoom(): PageRoom {
  const panel = useSproutRoom(sprout, PANEL_LEAVES)
  const left = useWindowWidth() - panel
  // What the app fixes to the right edge reads this too, in or out of the page.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--panel', `${panel}px`)
  }, [panel])
  return { panel, left, crowded: panel > 0 && left - RAIL.open < PAGE_WISH }
}

/** What the rail takes from the page. Where an open rail would leave the page too little it takes a folded one's strip, and lies over the page. */
export const railRoom = (folded: boolean, { panel, left }: PageRoom): number => (folded || (panel > 0 && left - RAIL.open < PAGE_LEAST) ? RAIL.folded : RAIL.open)

/** The width a page lays itself out for, beside a rail that takes this much. */
export const pageWidth = (rail: number, { panel, left }: PageRoom): number => (panel > 0 ? left - rail + RAIL.open : left)

const KEPT = 'orrery.sprout'
const keptMay = (): boolean | undefined => {
  try {
    const v = localStorage.getItem(KEPT)
    return v === null ? undefined : v === 'yes'
  } catch {
    return undefined
  }
}

/** Whether Vantage opens Sprout to this reader, and whether their chief of staff has news. It answers the browser's own sign-in to Vantage. */
async function askVantage(vantage: string): Promise<{ may: boolean; news: boolean }> {
  const res = await fetch(`${vantage}/api/sprout/beside`, { credentials: 'include', signal: AbortSignal.timeout(5_000) })
  if (!res.ok) throw new Error(`Vantage answered ${res.status}`)
  return (await res.json()) as { may: boolean; news: boolean }
}

/** The pages with no Sprout: the wall is a screen nobody types at. */
const WITHOUT: ReadonlySet<Route['page']> = new Set(['wall'])

/** The estate's Vantage, and the page a person would ask from. */
export interface SproutHere {
  vantage: string
  page: Route['page']
}

/**
 * The estate's Vantage, when this reader has it here: the
 * hub names a Vantage, Vantage does not say this person has no Sprout, and
 * the page is theirs to talk about. A Vantage that does not answer hides
 * nothing: the panel says so itself when it is opened.
 */
export function useAskVantage(page: Route['page']): SproutHere | undefined {
  const vantage = useWhoAmI().data?.vantage
  const asked = useQuery({ queryKey: ['sprout'], queryFn: () => askVantage(vantage!), enabled: !!vantage && !viewingAs(), staleTime: 300_000, retry: false })
  const answer = asked.data
  useEffect(() => {
    if (!answer) return
    try {
      localStorage.setItem(KEPT, answer.may ? 'yes' : 'no')
    } catch {
      // A browser that keeps nothing asks again each time.
    }
    // Once the panel is drawn it says this itself.
    if (!sprout.get().drawn) sprout.tell({ news: answer.news })
  }, [answer])
  const may = answer ? answer.may : (keptMay() ?? !asked.isPending)
  const here = vantage && may && !viewingAs() && !WITHOUT.has(page) ? vantage : undefined
  return useMemo(() => (here ? { vantage: here, page } : undefined), [here, page])
}

const Here = createContext<SproutHere | undefined>(undefined)
/** Tells every part of the page whether Sprout is here, as the app found it. */
export const SproutHereProvider = Here.Provider
/** Where Sprout is and what page it is asked from; undefined where the reader has no Sprout. */
export const useSproutHere = (): SproutHere | undefined => useContext(Here)

/** What a person pressed to open the panel. */
export type SproutFrom = 'button' | 'thing' | 'run' | 'explain'

const opened = (page: Route['page'], from: SproutFrom): void => {
  if (!sprout.get().open) track(SPROUT_OPENED, { page: PAGES[page], from })
}

/** Opens or closes the panel, from Sprout's own button. */
export function toggleSprout(page: Route['page']): void {
  opened(page, 'button')
  sprout.toggle()
}

/** Opens the panel on the person's one chat about a thing or a run. Nothing is sent for them. */
export function askSprout(about: string, page: Route['page'], from: SproutFrom): void {
  opened(page, from)
  sprout.ask({ about })
}

export { useSprout }
