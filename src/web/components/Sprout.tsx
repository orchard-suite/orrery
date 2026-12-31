// Sprout's panel beside the pages, and the ways to it: its button in the rail
// and on a phone, and Ask Sprout on a thing, on a run, and under Explain. The
// chat itself is Vantage's own page in a frame; what each page tells it is in
// `sprout-page.ts`.

import { FACE_SAYS, SproutFace, SproutPanel, useTwoPress } from '@orchard-suite/ui/sprout'
import { useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useActions, useBlueprintName, useWhoAmI } from '../api.ts'
import { navigateTo } from '../router.ts'
import type { Route } from '../../shared/routes.ts'
import { askSprout, PANEL_LEAVES, sprout, toggleSprout, useSprout, useSproutHere, type SproutFrom } from '../sprout.ts'
import { declOf, runAddress } from '../sprout-page.ts'
import { useTheme } from '../theme.ts'
import { stepName } from '../title.ts'
import { useShownHref, useStep } from '../trail.ts'

/** Sprout's mark beside words that lead to it. */
export const SproutMark = ({ size = 20 }: { size?: number }) => (
  <span className="shrink-0 text-leaf [&_.sface]:text-leaf">
    <SproutFace state="resting" size={size} />
  </span>
)

/** The hub's address for people; nothing until the hub has said who is signed in, and then no Sprout is drawn. */
const useWeb = (): string => useWhoAmI().data?.web ?? ''
/** The address people open a run on. */
export const useRunAddress = (id: string): string => runAddress(useWeb(), id)

/** The panel, once a person opened it or is about to. */
export function SproutBeside({ route }: { route: Route }) {
  const here = useSproutHere()
  return here ? <Beside route={route} vantage={here.vantage} /> : null
}

function Beside({ route, vantage }: { route: Route; vantage: string }) {
  const { drawn } = useSprout(sprout)
  const look = useTheme()
  const name = useBlueprintName()
  const web = useWeb()
  const said = useStep()?.name ?? null
  const shown = useShownHref()
  // The form a page shows is read from the list of actions the page itself read.
  const form = route.page === 'actions' ? route.id : null
  const action = useActions(drawn && form !== null).data?.actions.find((a) => a.id === form)
  const page = useMemo(() => {
    const title = stepName(route, name, said)
    return { href: `${location.origin}${shown}`, title, decl: declOf(route, { web, name, title, action }) }
  }, [route, name, said, shown, web, action])
  // Beside the app's root, not in it: a drawer holds the page still while it is open, and the person may still ask Sprout about it.
  return createPortal(<SproutPanel store={sprout} src={`${vantage}/beside`} app="Orrery" look={look} page={page} go={navigateTo} leave={PANEL_LEAVES} />, document.body)
}

/** What each place draws of the button, and how it stands lit while the panel is open. */
const LOOKS = {
  icon: { box: 'relative grid size-10 place-items-center rounded-lg border transition-colors', rest: 'border-transparent hover:bg-ink-850', face: 20 },
  row: { box: 'flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left text-sm font-medium transition-colors', rest: 'border-transparent text-ink-300 hover:bg-ink-850 hover:text-ink-100', face: 16 },
  phone: { box: 'relative ml-auto grid size-8 shrink-0 place-items-center rounded-[9px] border', rest: 'border-transparent', face: 20 },
} as const

/**
 * Sprout's button. A click opens the panel and closes it; a double-click
 * takes the chat to the full screen, as in Vantage. Its face says what Sprout
 * is doing, and its dot that the reader's chief of staff has news.
 */
export function SproutButton({ look }: { look: keyof typeof LOOKS }) {
  const here = useSproutHere()
  const { open, face, news } = useSprout(sprout)
  const press = useTwoPress(
    () => here && toggleSprout(here.page),
    () => sprout.full(),
  )
  if (!here) return null
  const { box, rest, face: size } = LOOKS[look]
  const says = `${face === 'resting' ? 'Sprout' : FACE_SAYS[face]}${news ? ', with news from your chief of staff' : ''}`
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={look === 'row' ? undefined : says}
      title={`${open ? 'Close Sprout' : 'Open Sprout beside this page'}. Double-click for full screen`}
      onPointerEnter={() => sprout.warm()}
      {...press}
      className={`${box} ${open ? 'border-leaf-line bg-leaf-dim text-ink-50' : rest}`}
    >
      <span className={`relative flex ${open && face === 'resting' ? '[&_.sface]:text-leaf' : ''}`}>
        <SproutFace state={face === 'resting' && open ? 'opened' : face} size={size} />
        {news && <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-leaf ring-2 ring-ink-900" aria-hidden />}
      </span>
      {look === 'row' && (
        <span className="flex-1">
          Sprout
          {news && <span className="sr-only">, with news from your chief of staff</span>}
        </span>
      )}
    </button>
  )
}

/** Opens Sprout on the person's one chat about a thing or a run; undefined where they have no Sprout here. */
export function useAskSprout(about: string, from: SproutFrom): (() => void) | undefined {
  const here = useSproutHere()
  return here ? () => askSprout(about, here.page, from) : undefined
}

export function AskSprout({ about, from }: { about: string; from: SproutFrom }) {
  const ask = useAskSprout(about, from)
  if (!ask) return null
  return (
    <button type="button" className="btn btn-ghost flex items-center gap-1.5" onPointerEnter={() => sprout.warm()} onClick={ask}>
      <SproutMark size={16} />
      Ask Sprout
    </button>
  )
}

export const AskAboutRun = ({ id }: { id: string }) => <AskSprout about={useRunAddress(id)} from="run" />
