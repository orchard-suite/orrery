// The catalog's kinds, in its areas, as the rail beside every page shows
// them: each with how many there are and, when it is not green, its lamp.

import { Eye, EyeOff, FolderOpen } from 'lucide-react'
import { type CSSProperties, type ReactNode } from 'react'
import { UNGROUPED } from '../../shared/api.ts'
import { groupMark, placed } from '../../shared/catalog-layout.ts'
import type { Blueprint, StatusLevel } from '../../shared/model.ts'
import { pinnedOf } from '../actions.ts'
import { useBlueprintName, useBlueprints, useCan, useMyApprovals, useOrderPins, usePins, useSetCatalogLayout, useViewingAs } from '../api.ts'
import { BlueprintIcon } from '../icons.tsx'
import { worse } from '../now.ts'
import { dropLook, Grip, useDrag, type DragList } from './Grip.tsx'
import { GroupHeading, SectionLine, useCatalogParts, useFolds, useReveals } from './GroupHeading.tsx'
import { PinStar } from './Star.tsx'
import { Lamp, Link, WaitingBadge } from './ui.tsx'

const areaLevel = (levels: StatusLevel[]): StatusLevel => levels.reduce(worse, 'green')

/**
 * The statuses a group heading shows. Hidden items are the architect's
 * background noise: while they are hidden, the heading's lamp is the worst of
 * what it lists, and theirs shows only as a faint outline. Once a person shows
 * them, they count like any other row.
 */
export function headingLevels(listed: Blueprint[], tucked: Blueprint[], levels: Record<string, StatusLevel>): { level: StatusLevel; tuckedLevel: StatusLevel } {
  const of = (list: Blueprint[]) => areaLevel(list.map((b) => levels[b.id] ?? 'green'))
  return { level: of(listed), tuckedLevel: of(tucked) }
}

/**
 * A group's order with `id` put just before or after `target` in `among`, the
 * list it sits in: the shown ones, or the hidden ones. Whatever is in the
 * other list keeps its place in the order. Null when nothing moves.
 */
export function moved(members: string[], among: string[], id: string, target: string, after: boolean): string[] | null {
  const next = placed(among, id, target, after)
  if (!next) return null
  const these = new Set(among)
  let at = 0
  return members.map((other) => (these.has(other) ? next[at++]! : other))
}

/** The drag of one list of a group's rows, the shown or the hidden, which moves them for everyone. */
function useRowDrag(group: string | null, away: boolean, members: Blueprint[], among: Blueprint[], name: (b: Blueprint) => string): DragList {
  const set = useSetCatalogLayout()
  const ids = among.map((b) => b.id)
  return useDrag(`rows:${away ? 'hidden' : 'shown'}:${group ?? UNGROUPED}`, ids, (id, target, after) => {
    const next = moved(members.map((b) => b.id), ids, id, target, after)
    if (next && !set.isPending) set.mutate({ blueprints: { [group ?? UNGROUPED]: next } })
  }, (id) => name(among.find((b) => b.id === id)!))
}

/**
 * The catalog's list of blueprints, in the layout everyone shares. What the
 * person starred comes first too, in the order they keep, and stays in
 * its group as well: a star is one more way in, theirs alone, and never moves
 * a thing from where everyone finds it. They drag a starred one by its handle,
 * for themselves, from its row under Starred. Under each heading come the
 * group's blueprints, and then the hidden ones in a folder of their own, once
 * this person asks for them or searches for one. The groups sit in the parts
 * the layout's lines make, each line drawn above its section. Whoever may
 * organize the catalog drags a group or a line among the others, and a
 * blueprint inside its group, and hides one, for everyone; a hidden one moves
 * among the hidden ones.
 */
export function KindList({ list, counts, levels, current }: { list: Blueprint[]; counts: Record<string, number>; levels: Record<string, StatusLevel>; current: string | undefined }) {
  const search = ''
  const layout = useBlueprints().data?.layout
  const allowed = useCan('catalog.organize') && !layout?.source
  const set = useSetCatalogLayout()
  const catalog = useCatalogParts(list)
  const hidden = new Set(layout?.hidden ?? [])
  const name = useBlueprintName()
  // The approvals blueprint says how many of its records wait for the reader's decision.
  const approvals = useMyApprovals()
  const starred = pinnedOf(usePins().data ?? [], list, 'blueprint')
  const order = useOrderPins()
  const viewing = useViewingAs()
  const starredIds = starred.map((b) => b.id)
  const stars = useDrag('starred', starredIds, (id, target, after) => {
    const next = placed(starredIds, id, target, after)
    if (next) order.mutate(next.map((b) => ({ kind: 'blueprint', id: b })))
  }, (id) => name(starred.find((b) => b.id === id)!))
  const starsMove = !viewing && starred.length > 1
  const found = (b: Blueprint) => !search || name(b).toLowerCase().includes(search)
  const button = '-my-1 grid size-6 shrink-0 place-items-center rounded-sm text-ink-500 hover:bg-ink-700 hover:text-ink-100 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-500'
  /**
   * The way into a blueprint's grid, with what it says of it: its lamp, what waits, how many there are. The count keeps a
   * column of its own at the row's end. `controls` is how many small buttons the row's controls hold beside its star:
   * while the row is pointed at or holds the focus they sit just before the count, and the count makes room for them.
   */
  const link = (b: Blueprint, away: boolean, controls: number) => (
    <Link start to={{ page: 'inventory', blueprint: b.id }} current={current === b.id} className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-[13px]" title={b.description} style={{ '--controls': `${1.75 + controls * 1.5 + 0.25}rem` } as CSSProperties}>
      <BlueprintIcon bp={b} className="size-4 shrink-0 text-ink-400" />
      <span className={`min-w-0 flex-1 break-words group-focus-within/row:truncate group-hover/row:truncate ${away ? 'text-ink-500' : ''}`}>{name(b)}</span>
      {levels[b.id] && levels[b.id] !== 'green' && <Lamp level={levels[b.id]!} calm />}
      {approvals?.blueprint === b.id && <WaitingBadge n={approvals.waiting} title={`${approvals.waiting} ${approvals.waiting === 1 ? 'approval waits' : 'approvals wait'} for your decision`} />}
      <span className="box-content w-12 shrink-0 text-right text-[12px] text-ink-400 tabular-nums group-focus-within/row:pl-(--controls) group-hover/row:pl-(--controls)">{(counts[b.id] ?? 0).toLocaleString('en-US')}</span>
    </Link>
  )
  const star = (b: Blueprint) => <PinStar pin={{ kind: 'blueprint', id: b.id }} name={name(b)} className="size-5 rounded-sm" />
  // A row's controls sit in the room its count makes before itself while the row is pointed at or holds the focus. They
  // are only faded out the rest of the time, never taken out of the page, so a handle a move was made with can take the
  // focus back once its row moves.
  const controlsLook = 'absolute inset-y-0 right-[calc(3rem+0.625rem)] flex items-center opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100'
  const rowLook = (b: Blueprint) => `group/row relative flex items-center rounded-lg ${current === b.id ? 'bg-ink-800 text-ink-50' : 'text-ink-200 hover:bg-ink-850'}`
  const kit: RowKit = { hidden, allowed, levels, found, link, star, rowLook, controlsLook, button }
  const groupBlock = (group: string | null) => {
    const members = list.filter((b) => (b.group ?? null) === group)
    if (!members.some(found)) return null
    return <GroupBlock key={group ?? UNGROUPED} group={group} members={members} kit={kit} />
  }
  return (
    <>
      {set.error && <div className="px-2 py-1 text-xs text-red">{set.error.message}</div>}
      {starred.some(found) && (
        <div>
          <div className="px-2.5 pt-1.5 pb-1 text-[12px] font-medium text-ink-400">Starred</div>
          <div className="space-y-px">
            {starred.filter(found).map((b) => (
              <div key={b.id} {...(starsMove ? stars.zone(b.id) : {})} className={`${rowLook(b)} ${dropLook(stars.mark(b.id))}`}>
                {link(b, false, starsMove ? 1 : 0)}
                <span className={controlsLook}>
                  {star(b)}
                  {starsMove && <Grip drag={stars} id={b.id} name={name(b)} whom="for you" />}
                </span>
              </div>
            ))}
          </div>
          <p aria-live="polite" className="sr-only">
            {stars.said}
          </p>
        </div>
      )}
      {catalog.parts.map((part) => (
        <div key={part.line ?? 'lead'}>
          {part.line !== null && (allowed || part.groups.some((g) => list.some((b) => b.group === g && found(b)))) && <SectionLine part={part} />}
          {part.groups.map(groupBlock)}
        </div>
      ))}
      {groupBlock(null)}
    </>
  )
}

/** What a group's block draws its rows with, from the list it sits in. */
interface RowKit {
  hidden: Set<string>
  allowed: boolean
  levels: Record<string, StatusLevel>
  found: (b: Blueprint) => boolean
  link: (b: Blueprint, away: boolean, controls: number) => ReactNode
  star: (b: Blueprint) => ReactNode
  rowLook: (b: Blueprint) => string
  controlsLook: string
  button: string
}

/** A group's heading and its rows. Its whole block takes a dropped group, so a long open group is easy to drop past. */
function GroupBlock({ group, members, kit }: { group: string | null; members: Blueprint[]; kit: RowKit }) {
  const { hidden, allowed, levels, found, link, star, rowLook, controlsLook, button } = kit
  const search = ''
  const set = useSetCatalogLayout()
  const catalog = useCatalogParts()
  const folds = useFolds()
  const reveals = useReveals()
  const name = useBlueprintName()
  const shown = members.filter((b) => !hidden.has(b.id))
  const tucked = members.filter((b) => hidden.has(b.id))
  const revealing = tucked.length > 0 && (search ? tucked.some(found) : reveals.shown(group))
  const drags = { shown: useRowDrag(group, false, members, shown, name), tucked: useRowDrag(group, true, members, tucked, name) }
  const row = (b: Blueprint) => {
    const away = hidden.has(b.id)
    const drag = away ? drags.tucked : drags.shown
    return (
      <div key={b.id} {...(allowed ? drag.zone(b.id) : {})} className={`${rowLook(b)} ${away ? 'pl-4' : ''} ${dropLook(drag.mark(b.id))}`}>
        {link(b, away, allowed ? 2 : 0)}
        <span className={controlsLook}>
          {star(b)}
          {allowed && <Grip drag={drag} id={b.id} name={name(b)} whom="for everyone" />}
          {allowed && (away ? (
              <button type="button" className={button} disabled={set.isPending} title="Show in the list again, for everyone" onClick={() => set.mutate({ hidden: [...hidden].filter((id) => id !== b.id) })}>
                <Eye className="size-3" />
              </button>
            ) : (
              <button type="button" className={button} disabled={set.isPending} title="Hide from the list, for everyone. It stays in the group's hidden items" onClick={() => set.mutate({ hidden: [...hidden, b.id] })}>
                <EyeOff className="size-3" />
              </button>
            ))}
        </span>
      </div>
    )
  }
  const mark = group === null ? null : groupMark(group)
  return (
    <div {...(mark && allowed ? catalog.drag.zone(mark) : {})} className={`rounded-lg ${mark ? dropLook(catalog.drag.mark(mark)) : ''}`}>
      <GroupHeading heading={group} hides zone={false} {...headingLevels(revealing ? members : shown, revealing ? [] : tucked, levels)} />
      {(search || !folds.shut(group)) && (
        <div className="space-y-px">
          {shown.filter(found).map(row)}
          {revealing && (
            <>
              <button type="button" className="flex w-full items-center gap-2 px-2 pt-1.5 pb-0.5 text-left text-xs text-ink-500 hover:text-ink-200 disabled:hover:text-ink-500" disabled={!!search} title={search ? 'Hidden items that match what you typed' : 'Stop showing the hidden items'} onClick={() => reveals.toggle(group)}>
                <FolderOpen className="size-3.5 shrink-0" />
                <span>Hidden items</span>
                <span className="ml-auto text-[12px] tabular-nums">{tucked.length}</span>
              </button>
              {tucked.filter(found).map(row)}
            </>
          )}
        </div>
      )}
      <p aria-live="polite" className="sr-only">
        {drags.shown.said || drags.tucked.said}
      </p>
    </div>
  )
}
