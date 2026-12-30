// The parts of the actions side bar on the desk, and of an entity's page:
// what the reader pinned, one action as a line in the side bar, and one as a
// tile among those an entity is home to.

import { ChevronRight, EyeOff, Info, Lock, TriangleAlert, UserCheck } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import type { ActionView, Entity, Pin } from '../../shared/model.ts'
import { failing, homeOf, iconOf, pickedByHand, pinnedOf } from '../actions.ts'
import { useActions, usePins } from '../api.ts'
import { PinMoves, PinStar, usePinMoves } from './Star.tsx'
import { Icon } from '../icons.tsx'
import { RunDrawer } from './ActionForm.tsx'
import { ErrorNote, Link } from './ui.tsx'

/**
 * What the reader pinned, a line each in the order they keep them, each to
 * move a place earlier or later. It is theirs alone and the hub keeps it, so
 * it is the same in every browser. `actions` are the ones the side bar
 * offers: a pin to any other is left out. An admin viewing as someone reads
 * that person's pins and moves none. Nothing is drawn while nothing is
 * pinned: the star on every line says how.
 */
export function Pinned({ actions, onRun }: { actions: ActionView[]; onRun: (action: ActionView) => void }) {
  const pins = usePins()
  const id = useId()
  const pinned = pinnedOf(pins.data ?? [], actions)
  const moves = usePinMoves(pinned.map((a): Pin => ({ kind: 'action', id: a.id })))
  // A hub that keeps no pins has no such section.
  if (pins.data === null) return null
  if (pins.isError) return <ErrorNote error={pins.error} />
  if (!pinned.length) return null
  const mover = (off: boolean) => `relative z-10 flex size-7 shrink-0 items-center justify-center rounded-md text-ink-400 ${off ? 'opacity-40' : 'hover:bg-ink-800 hover:text-ink-100'}`
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h3 id={id} className="px-1 py-1 text-[12px] font-medium text-ink-400">
        Pinned
      </h3>
      <ul>
        {pinned.map((a, i) => (
          <ActionLine key={a.id} action={a} onRun={() => onRun(a)}>
            <PinMoves moves={moves} pin={{ kind: 'action', id: a.id }} name={a.title} at={i} of={pinned.length} look={mover} />
          </ActionLine>
        ))}
      </ul>
      <p aria-live="polite" className="sr-only">
        {moves.said}
      </p>
    </section>
  )
}

/** What a person should know of an action before they run it, each as a mark of its own shape with its words for a hover and a screen reader. */
function Marks({ action }: { action: ActionView }) {
  const fails = failing(action)
  return (
    <>
      {action.approval && (
        <span title="Needs approval" className="flex shrink-0 items-center text-amber">
          <UserCheck aria-hidden className="size-3.5" />
          <span className="sr-only">. Needs approval</span>
        </span>
      )}
      {fails && (
        <span title={fails} className="flex shrink-0 items-center text-red">
          <TriangleAlert aria-hidden className="size-3.5" />
          <span className="sr-only">. {fails}</span>
        </span>
      )}
    </>
  )
}

/**
 * One action as a tile among those an entity is home to: its icon and its title, and nothing
 * else to read. The tile runs the action, and a small control beside it opens
 * the action's page. For someone who may change the action and not run it,
 * the tile is the link to its page. The description is a hover and a screen
 * reader's description here, and is read in full at the top of the form. Its
 * star pins it.
 */
export function Tile({ action, onRun }: { action: ActionView; onRun: () => void }) {
  const id = useId()
  // The one control that covers the tile.
  const cover = "after:absolute after:inset-0 after:content-['']"
  const about = action.description ? `${id}-about` : undefined
  return (
    <li className="relative flex min-h-11 items-center gap-2.5 rounded-lg border border-ink-700 bg-ink-900/60 py-1.5 pr-1.5 pl-3 transition-colors hover:border-ink-500 hover:bg-ink-850 focus-within:border-ink-500 focus-within:bg-ink-850">
      <Icon name={iconOf(action)} className="size-5 shrink-0" />
      {action.canRun ? (
        <>
          <button type="button" aria-haspopup="dialog" title={action.description} aria-describedby={about} onClick={onRun} className={`flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left ${cover}`}>
            <span className="min-w-0 truncate text-sm font-medium text-ink-100">
              <span className="sr-only">Run </span>
              {action.title}
            </span>
            <Marks action={action} />
          </button>
          <Link to={{ page: 'actions', id: action.id }} label={`Details of ${action.title}`} title="Details: its form, its runs, and its definition" className="relative z-10 flex size-7 shrink-0 items-center justify-center rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100">
            <Info aria-hidden className="size-4" />
          </Link>
        </>
      ) : (
        <Link to={{ page: 'actions', id: action.id }} title={action.description} describedBy={about} className={`flex min-w-0 flex-1 items-center gap-2 rounded-sm ${cover}`}>
          <span className="min-w-0 truncate text-sm font-medium text-ink-200">{action.title}</span>
          <Marks action={action} />
          <span title="You may edit it, not run it" className="mr-1.5 ml-auto flex shrink-0 items-center text-ink-400">
            <Lock aria-hidden className="size-3.5" />
            <span className="sr-only">. You may edit it, not run it</span>
          </span>
        </Link>
      )}
      <PinStar pin={{ kind: 'action', id: action.id }} name={action.title} />
      {about && (
        <span id={about} className="sr-only">
          {action.description}
        </span>
      )}
    </li>
  )
}

/**
 * One action as a line in the side bar: its icon and its title, and its
 * marks. The line runs the action, and a small control beside it opens the
 * action's page. For someone who may change the action and not run it, the
 * line is the link to its page. The description is a hover and a screen
 * reader's description. Its star pins it; `children` are the controls a
 * section adds before the star.
 */
export function ActionLine({ action, onRun, children }: { action: ActionView; onRun: () => void; children?: ReactNode }) {
  const id = useId()
  const cover = "after:absolute after:inset-0 after:content-['']"
  const about = action.description ? `${id}-about` : undefined
  return (
    <li className="group relative flex min-h-9 items-center gap-2.5 rounded-md py-0.5 pr-0.5 pl-1.5 transition-colors hover:bg-ink-850 focus-within:bg-ink-850">
      <Icon name={iconOf(action)} className="size-4 shrink-0" />
      {action.canRun ? (
        <button type="button" aria-haspopup="dialog" title={action.description} aria-describedby={about} onClick={onRun} className={`flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left ${cover}`}>
          <span className="min-w-0 truncate text-[13px] text-ink-100">
            <span className="sr-only">Run </span>
            {action.title}
          </span>
          <Marks action={action} />
        </button>
      ) : (
        <Link to={{ page: 'actions', id: action.id }} title={action.description} describedBy={about} className={`flex min-w-0 flex-1 items-center gap-2 rounded-sm ${cover}`}>
          <span className="min-w-0 truncate text-[13px] text-ink-300">{action.title}</span>
          <Marks action={action} />
          <span title="You may edit it, not run it" className="mr-1 ml-auto flex shrink-0 items-center text-ink-400">
            <Lock aria-hidden className="size-3.5" />
            <span className="sr-only">. You may edit it, not run it</span>
          </span>
        </Link>
      )}
      {action.canRun && (
        <Link to={{ page: 'actions', id: action.id }} label={`Details of ${action.title}`} title="Details: its form, its runs, and its definition" className="relative z-10 flex size-7 shrink-0 items-center justify-center rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100">
          <Info aria-hidden className="size-3.5" />
        </Link>
      )}
      {children}
      <PinStar pin={{ kind: 'action', id: action.id }} name={action.title} />
      {about && (
        <span id={about} className="sr-only">
          {action.description}
        </span>
      )}
    </li>
  )
}

/**
 * An action the side bar offers nobody, as a line for whoever manages
 * actions: its title, and why it is hidden. The line is the link to its page,
 * where it is changed; nothing here runs or pins it.
 */
export function HiddenLine({ action, why }: { action: ActionView; why: string }) {
  const about = useId()
  return (
    <li className="group relative flex min-h-[46px] items-center gap-2.5 rounded-md py-0.5 pr-0.5 pl-1.5 transition-colors hover:bg-ink-850 focus-within:bg-ink-850">
      <span className="flex shrink-0 opacity-60">
        <Icon name={iconOf(action)} className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <Link to={{ page: 'actions', id: action.id }} title={action.description} describedBy={about} className="block truncate rounded-sm text-[13px] text-ink-200 after:absolute after:inset-0 after:content-['']">
          {action.title}
        </Link>
        <span id={about} className="flex items-center gap-1.5 text-[12px] text-ink-400">
          <EyeOff aria-hidden className="size-3 shrink-0" />
          <span className="min-w-0 truncate">{why}</span>
        </span>
      </span>
      <span aria-hidden className="flex size-7 shrink-0 items-center justify-center text-ink-400">
        <ChevronRight className="size-3.5" />
      </span>
    </li>
  )
}

/**
 * The actions an entity is home to, on its own page: a tile each, as on the
 * start page. Nothing is drawn for an entity that is home to none. A tile's
 * form opens on the entity where the action runs on it, and plain otherwise.
 */
export function HomeActions({ entity }: { entity: Entity }) {
  const actions = useActions()
  const [open, setOpen] = useState<ActionView | null>(null)
  const id = useId()
  const mine = (actions.data?.actions ?? []).filter((a) => pickedByHand(a) && homeOf(a)?.id === entity.id).sort((a, b) => a.title.localeCompare(b.title))
  if (!mine.length) return null
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="label">
        Actions
      </h2>
      <ul className="mt-1.5 grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-2">
        {mine.map((a) => (
          <Tile key={a.id} action={a} onRun={() => setOpen(a)} />
        ))}
      </ul>
      {open && <RunDrawer action={open} entity={(entity.actions ?? []).includes(open.id) ? entity : undefined} onClose={() => setOpen(null)} />}
    </section>
  )
}
