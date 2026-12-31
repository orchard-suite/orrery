// The actions beside the desk: a search, what the reader pinned, and the
// sections, a line an action, folded by section with the reader's own homes
// first. A line runs its action; its page is one click further. Whoever
// manages actions may show the hidden ones among them, to find and change.

import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, EyeOff, Search } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { ActionsLayout } from '../../shared/api.ts'
import { actionTargets, type ActionView } from '../../shared/model.ts'
import { homeOf, listedActions, movedSection, NO_SECTION, sectionOf, sectionsOf, whyHidden } from '../actions.ts'
import { useActionsLayout, useBlueprintName, useCan, usePinsError, useSetActionsLayout } from '../api.ts'
import { Icon } from '../icons.tsx'
import { spot } from '../spots.ts'
import { useVisit } from '../trail.ts'
import { ActionLine, HiddenLine, Pinned } from './ActionStart.tsx'
import { Button, ErrorNote, input, Link } from './ui.tsx'

/**
 * The actions the reader may find here, beside the desk, of `all` the hub
 * answered. `onRun` opens an action's form; `onCreate` opens the editor for a
 * new one.
 */
export function ActionsBar({ all, loading, onRun, onCreate }: { all: ActionView[]; loading: boolean; onRun: (action: ActionView) => void; onCreate: () => void }) {
  const layout = useActionsLayout()
  const name = useBlueprintName()
  const canManage = useCan('actions.manage')
  const canOrganize = useCan('catalog.organize')
  const pinsError = usePinsError()
  const [organizing, setOrganizing] = useState(false)
  const [query, setQuery] = useVisit('desk.actions.query', '')
  const [showing, setShowing] = useVisit('desk.actions.hidden', false)
  const actions = listedActions(all)
  const hidden = canManage ? all.filter((a) => whyHidden(a) !== null) : []
  // With the last hidden action gone the switch goes too, so nothing is left on with no way off.
  const withHidden = showing && hidden.length > 0
  const listed = withHidden ? [...actions, ...hidden] : actions
  const search = useRef<HTMLInputElement>(null)
  // A slash goes to the search from anywhere on the page, unless it is being typed into something or a dialog is open.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const at = event.target
      if (at instanceof HTMLElement && (at.isContentEditable || at.matches('input, textarea, select'))) return
      if (!search.current || document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      search.current.focus()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  const q = query.trim().toLowerCase()
  const matching = (of: ActionView[]) => (q ? of.filter((a) => [a.title, a.description, homeOf(a)?.title ?? a.group, a.id, ...actionTargets(a).map((b) => name(b))].some((t) => t?.toLowerCase().includes(q))) : of)
  const shown = matching(listed)
  // What the search found and the switch leaves out, so an action is never missing without a word.
  const missed = q && !withHidden ? matching(hidden).length : 0
  return (
    <section aria-labelledby="desk-actions" {...spot('actions.catalog')} className="flex min-h-0 min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="desk-actions" className="min-w-0 flex-1 text-lg font-semibold tracking-tight text-ink-50">
          Actions
        </h2>
        {canOrganize && actions.length > 0 && <Button onClick={() => setOrganizing(!organizing)}>{organizing ? 'Done' : 'Organize'}</Button>}
        {canManage && (
          <Button kind="solid" onClick={onCreate}>
            New action
          </Button>
        )}
      </div>
      {listed.length + hidden.length > 0 && (
        <div className="relative mt-3">
          <Search aria-hidden className="pointer-events-none absolute inset-y-0 left-2.5 my-auto size-3.5 text-ink-400" />
          <input ref={search} type="search" aria-label="Search actions" aria-keyshortcuts="/" placeholder={`Search ${listed.length} ${listed.length === 1 ? 'action' : 'actions'}`} className={`${input} w-full py-1.5 pl-8`} value={query} onChange={(e) => setQuery(e.target.value)} />
          {!query && (
            <kbd aria-hidden title="Press / to search" className="pointer-events-none absolute inset-y-0 right-2 my-auto hidden h-5 items-center rounded-sm border border-ink-600 px-1.5 font-mono text-[11px] text-ink-400 md:flex">
              /
            </kbd>
          )}
        </div>
      )}
      {hidden.length > 0 && (
        <button type="button" role="switch" aria-checked={withHidden} onClick={() => setShowing(!withHidden)} className={`mt-2.5 mb-0.5 flex min-h-6 items-center gap-2 self-start rounded-sm px-0.5 text-[13px] ${withHidden ? 'text-ink-100' : 'text-ink-300 hover:text-ink-100'}`}>
          <span aria-hidden className={`relative h-4 w-7 shrink-0 rounded-full border ${withHidden ? 'border-orbit bg-orbit' : 'border-edge bg-ink-850'}`}>
            <span className={`absolute top-0.5 size-2.5 rounded-full transition-[left] motion-reduce:transition-none ${withHidden ? 'left-3.5 bg-ink-850' : 'left-0.5 bg-ink-400'}`} />
          </span>
          Show hidden
          <span className="text-ink-400 tabular-nums">{hidden.length}</span>
        </button>
      )}
      <p className="sr-only" aria-live="polite">
        {q ? `${shown.length} of ${listed.length} actions match${missed ? `. ${alsoHidden(missed)}` : ''}` : ''}
      </p>
      <div className="mt-2 min-h-0 flex-1 space-y-3 desk:scroll-room desk:overflow-y-auto desk:pb-8 desk:[mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]">
        <ErrorNote error={pinsError} />
        {!q && <Pinned actions={actions} onRun={onRun} />}
        {layout.data && <Sections actions={listed} shown={shown} filtering={!!q} layout={layout.data} organizing={organizing} onRun={onRun} />}
        {!loading && listed.length === 0 && <p className="px-1 py-2 text-[13px] text-ink-400">No actions yet.{canManage ? ' Make one with New action, or declare one in a catalog file.' : ' When someone opens one to you, it shows up here.'}</p>}
        {q && shown.length === 0 && (
          <p className="px-1 py-2 text-[13px] text-ink-400">
            No action matches.{' '}
            <button type="button" className="text-ink-100 underline underline-offset-2" onClick={() => setQuery('')}>
              Clear the search
            </button>
          </p>
        )}
        {missed > 0 && (
          <p className="flex flex-wrap items-center gap-x-1.5 border-t border-ink-700 px-1.5 pt-3 text-[13px] text-ink-300">
            <EyeOff aria-hidden className="size-3.5 shrink-0" />
            {alsoHidden(missed)}
            <button
              type="button"
              className="font-medium text-ink-100 underline underline-offset-2"
              onClick={() => {
                setShowing(true)
                // The button goes as they show, so the reader is put back at the search.
                search.current?.focus()
              }}
            >
              Show them
            </button>
          </p>
        )}
      </div>
    </section>
  )
}

/** That a search also found hidden actions, in words. */
const alsoHidden = (n: number) => `${n} hidden ${n === 1 ? 'action matches' : 'actions match'} too.`

/**
 * The sections, each a fold of lines: the homes the reader owns first, then
 * the rest in the shared order. A home's section is headed by the home, as a
 * link to its page. While a search is on, every section with a match is open
 * and the rest are gone, and those that hold only hidden matches come last.
 * Hidden actions stand after the ones a person runs; a section of nothing
 * else starts folded, and is not arranged, since nobody else has it.
 */
function Sections({ actions, shown, filtering, layout, organizing, onRun }: { actions: ActionView[]; shown: ActionView[]; filtering: boolean; layout: ActionsLayout; organizing: boolean; onRun: (a: ActionView) => void }) {
  const save = useSetActionsLayout()
  const name = useBlueprintName()
  const base = useId()
  const all = sectionsOf(actions, layout.order)
  // What everyone has is what Organize arranges.
  const arranged = sectionsOf(listedActions(actions), layout.order)
  const everyones = new Set(arranged.map((s) => s.key))
  const inOrder = (a: ActionView, b: ActionView) => a.title.localeCompare(b.title)
  const parts = all.map((s) => {
    const mine = shown.filter((a) => sectionOf(a) === s.key)
    return { ...s, offered: listedActions(mine).sort(inOrder), hidden: mine.filter((a) => whyHidden(a) !== null).sort(inOrder) }
  })
  const ordered = filtering ? [...parts.filter((p) => p.offered.length), ...parts.filter((p) => !p.offered.length)] : parts
  // What a person opens or closes is theirs alone: it starts from the shared default and is kept nowhere.
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const isOpen = (s: string) => filtering || (open[s] ?? (everyones.has(s) && !layout.closed.includes(s)))
  const startClosed = (s: string, closed: boolean) => save.mutate({ closed: closed ? [...new Set([...layout.closed, s])] : layout.closed.filter((x) => x !== s) })
  return (
    <div className="space-y-1">
      <ErrorNote error={save.error} />
      {ordered.map(({ key: s, home, offered, hidden }, i) => {
        if (filtering && !offered.length && !hidden.length) return null
        const count = [...(offered.length || !hidden.length ? [`${offered.length}`] : []), ...(hidden.length ? [`${hidden.length} hidden`] : [])].join(', ')
        const expanded = isOpen(s)
        const listId = `${base}-${i}`
        const called = home?.title ?? (s || NO_SECTION)
        const up = movedSection(arranged, layout.order, s, -1)
        const down = movedSection(arranged, layout.order, s, 1)
        const fold = { type: 'button' as const, 'aria-expanded': expanded, 'aria-controls': listId, disabled: filtering, onClick: () => setOpen({ ...open, [s]: !expanded }) }
        const chevron = expanded ? <ChevronDown aria-hidden className="size-3.5 shrink-0" /> : <ChevronRight aria-hidden className="size-3.5 shrink-0" />
        return (
          <section key={s || '\u0000'} aria-labelledby={`${listId}-h`}>
            {home ? (
              // A link cannot sit inside the button that folds, so the fold is the chevron alone, named for the section it folds.
              <h3 id={`${listId}-h`} className="flex min-w-0 items-center gap-1 py-0.5 text-[12px] font-medium text-ink-300">
                <button {...fold} aria-labelledby={`${listId}-n`} className="flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-ink-800 hover:text-ink-100 disabled:hover:bg-transparent disabled:hover:text-ink-300">
                  {chevron}
                </button>
                <span id={`${listId}-n`} className="flex min-w-0 items-center gap-1.5">
                  {home.yours && <span className="shrink-0">{`Your ${name(home.entity.blueprint).toLowerCase()}:`}</span>}
                  <Link to={{ page: 'entity', ...home.entity }} title={`Open ${home.title}`} className="flex min-w-0 items-center gap-1.5 rounded-sm text-ink-100 underline-offset-2 hover:underline">
                    <Icon name={home.icon} className="size-3.5 shrink-0" />
                    <span className="truncate">{home.title}</span>
                  </Link>
                </span>
                <span className="shrink-0 text-ink-400">· {count}</span>
              </h3>
            ) : (
              <h3 id={`${listId}-h`}>
                <button {...fold} className="flex w-full min-w-0 items-center gap-1 rounded-sm py-1 pr-2 text-left text-[12px] font-medium text-ink-300 hover:text-ink-100 disabled:hover:text-ink-300">
                  <span className="flex size-6 shrink-0 items-center justify-center">{chevron}</span>
                  <span className="min-w-0 truncate">{called}</span>
                  <span className="shrink-0 text-ink-400">· {count}</span>
                </button>
              </h3>
            )}
            {organizing && everyones.has(s) && (
              <div className="flex flex-wrap items-center gap-1 pb-1 pl-7 text-[12px] text-ink-400">
                {/* What belongs to no section is always last, so it has nowhere to move. */}
                {s !== '' && (
                  <>
                    <button type="button" disabled={!up} onClick={() => up && save.mutate({ order: up })} className="rounded-sm border border-ink-600 px-1.5 py-0.5 hover:border-ink-300 disabled:opacity-30" title="Move up for everyone" aria-label={`Move ${called} up for everyone`}>
                      <ArrowUp aria-hidden className="size-3" />
                    </button>
                    <button type="button" disabled={!down} onClick={() => down && save.mutate({ order: down })} className="rounded-sm border border-ink-600 px-1.5 py-0.5 hover:border-ink-300 disabled:opacity-30" title="Move down for everyone" aria-label={`Move ${called} down for everyone`}>
                      <ArrowDown aria-hidden className="size-3" />
                    </button>
                  </>
                )}
                <label className="ml-2 flex items-center gap-1" title="Everyone sees this section folded when they arrive">
                  <input type="checkbox" checked={layout.closed.includes(s)} onChange={(e) => startClosed(s, e.target.checked)} /> Starts closed
                </label>
              </div>
            )}
            <ul id={listId} hidden={!expanded} className="pb-1 pl-5">
              {offered.map((a) => (
                <ActionLine key={a.id} action={a} onRun={() => onRun(a)} />
              ))}
              {hidden.map((a) => (
                <HiddenLine key={a.id} action={a} why={whyHidden(a) ?? ''} />
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
