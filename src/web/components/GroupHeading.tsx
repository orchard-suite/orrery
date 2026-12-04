import { ArrowDownAZ, ChevronDown, ChevronRight, Eye, EyeOff, Folder, FolderOpen, SeparatorHorizontal, Trash2 } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import type { CatalogSection } from '../../shared/api.ts'
import { groupMark, laidOut, lineMark, marksOf, partsOf, placed, type CatalogPart } from '../../shared/catalog-layout.ts'
import { useBlueprints, useCan, useSetCatalogLayout } from '../api.ts'
import type { Blueprint, StatusLevel } from '../../shared/model.ts'
import { worse } from '../now.ts'
import { dropLook, Grip, useDrag } from './Grip.tsx'
import { Popover } from './Popover.tsx'
import { input, Kicker, Lamp, LEVEL_NAME } from './ui.tsx'

// What this person opened or closed for themselves. It lives as long as the page: a reload goes back to what everyone shares.
const mine = new Map<string, boolean>()
// The groups this person asked to see the hidden blueprints of, kept the same way.
const revealed = new Set<string>()
const watchers = new Set<() => void>()
let version = 0
const watch = (fn: () => void) => (watchers.add(fn), () => void watchers.delete(fn))
const UNGROUPED = '\0'
const changed = () => {
  version++
  for (const fn of watchers) fn()
}

/** Whether a group is folded shut right now: this person's own choice, or else the shared default. `group` null is the blueprints with no group. */
export function useFolds(): { shut: (group: string | null) => boolean; toggle: (group: string | null) => void } {
  useSyncExternalStore(watch, () => version, () => version)
  const closed = useBlueprints().data?.layout.closed ?? []
  const shut = (group: string | null) => mine.get(group ?? UNGROUPED) ?? (group !== null && closed.includes(group))
  return {
    shut,
    toggle: (group) => {
      mine.set(group ?? UNGROUPED, !shut(group))
      changed()
    },
  }
}

/** Whether this person is looking at a group's hidden blueprints right now. Nobody is until they ask, and a reload forgets it. */
export function useReveals(): { shown: (group: string | null) => boolean; toggle: (group: string | null) => void } {
  useSyncExternalStore(watch, () => version, () => version)
  const shown = (group: string | null) => revealed.has(group ?? UNGROUPED)
  return {
    shown,
    toggle: (group) => {
      if (!revealed.delete(group ?? UNGROUPED)) revealed.add(group ?? UNGROUPED)
      changed()
    },
  }
}

/**
 * The catalog's groups and the lines between them, as everyone shares them:
 * the parts they sit in, one drag over the lines and groups together, and how
 * a line is drawn, renamed, sorted, or taken away. `why` says why the reader
 * may change none of it, or is empty when they may. `list` is the blueprints
 * whose groups are laid out, where a page holds its own; else every one.
 */
export function useCatalogParts(list?: Blueprint[]) {
  const blueprints = useBlueprints()
  const allowed = useCan('catalog.organize')
  const set = useSetCatalogLayout()
  const layout = blueprints.data?.layout
  const all = list ?? blueprints.data?.blueprints ?? []
  const sections = layout?.sections ?? []
  const parts = partsOf({ order: layout?.order ?? [], sections }, new Set(all.flatMap((b) => (b.group ? [b.group] : []))))
  const marks = marksOf(parts)
  const why = layout?.source ? `The layout of the catalog is declared in git by source "${layout.source}"; change it there` : !allowed ? 'The layout of the catalog is shared by everyone. Changing it needs the "catalog.organize" permission' : ''
  const save = (next: string[], with_: CatalogSection[] = sections) => set.mutate(laidOut(next, with_))
  const drag = useDrag('catalog', marks, (id, target, after) => {
    const next = placed(marks, id, target, after)
    if (next && !set.isPending) save(next)
  }, (id) => (id.startsWith('group:') ? id.slice('group:'.length) : lineName(sections[Number(id.slice('line:'.length))])))
  return {
    parts,
    drag,
    why,
    set,
    /** The part a line above `group` starts, when one does. */
    lineAbove: (group: string): CatalogPart | undefined => parts.find((p) => p.line !== null && p.groups[0] === group),
    /** A new line, with no title, just above `group`. */
    drawAbove: (group: string) => {
      const at = marks.indexOf(groupMark(group))
      if (at < 0) return
      save([...marks.slice(0, at), lineMark(sections.length), ...marks.slice(at)], [...sections, { title: '', sort: 'curated', groups: [] }])
    },
    /** The line at `at` with its title or its sort changed. */
    change: (at: number, change: Partial<Pick<CatalogSection, 'title' | 'sort'>>) => save(marks, sections.map((s, i) => (i === at ? { ...s, ...change } : s))),
    /** The line at `at` taken away: its groups join the part above. */
    remove: (at: number) => save(marks.filter((m) => m !== lineMark(at))),
  }
}

const lineName = (s: CatalogSection | undefined) => (s?.title ? `the line ${s.title}` : 'the line')

/**
 * A line across the catalog's list, with its title when it has one: the
 * groups under it, down to the next line, are its section. A section kept by
 * name says so. Whoever may organize the catalog drags it, and opens it to
 * name it, choose how it keeps its groups, or take it away, for everyone.
 */
export function SectionLine({ part }: { part: CatalogPart }) {
  const { drag, why, change, remove } = useCatalogParts()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const at = part.line!
  const id = lineMark(at)
  const name = part.title || 'Line'
  const rule = <span aria-hidden className="h-px min-w-3 flex-1 bg-ink-700" />
  const body = (
    <>
      {rule}
      {part.title && <span className="label min-w-0 truncate text-ink-400">{part.title}</span>}
      {part.sort === 'name' && <ArrowDownAZ aria-label="Its groups go by name" className="size-3 shrink-0 text-ink-500" />}
      {part.title && rule}
    </>
  )
  return (
    <div {...(why ? {} : drag.zone(id))} className={`group/line flex items-center gap-1 px-2 pt-3 pb-1 ${dropLook(drag.mark(id))}`}>
      {why ? (
        <div role="separator" aria-label={part.title || undefined} className="flex min-w-0 flex-1 items-center gap-1.5 py-1">
          {body}
        </div>
      ) : (
        <>
          <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm py-1 hover:bg-ink-850" title={`${part.title ? `${part.title}: ` : ''}a line between the groups, for everyone. Click to name it, sort what is under it, or take it away`} aria-label={`${name}: change it`} onClick={(e) => setAnchor(e.currentTarget)}>
            {body}
          </button>
          <Grip drag={drag} id={id} name={name} whom="for everyone" className="opacity-0 group-hover/line:opacity-100 group-focus-within/line:opacity-100" />
        </>
      )}
      {anchor && <LineEditor part={part} anchor={anchor} onClose={() => setAnchor(null)} onChange={(c) => change(at, c)} onRemove={() => (remove(at), setAnchor(null))} />}
    </div>
  )
}

/** A line's title, how its section keeps its groups, and the way to take it away. The title is kept as it is typed, once the person leaves it. */
function LineEditor({ part, anchor, onClose, onChange, onRemove }: { part: CatalogPart; anchor: HTMLElement; onClose: () => void; onChange: (c: Partial<Pick<CatalogSection, 'title' | 'sort'>>) => void; onRemove: () => void }) {
  const [title, setTitle] = useState(part.title)
  const keep = () => {
    if (title.trim() !== part.title) onChange({ title: title.trim() })
  }
  return (
    <Popover anchor={anchor} width={260} label="A line in the catalog" onClose={() => (keep(), onClose())} className="space-y-2 p-3">
      <label className="block text-xs text-ink-400">
        Title, shown on the line
        <input
          className={`${input} mt-1 w-full`}
          value={title}
          maxLength={80}
          placeholder="None: just a line"
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
          onBlur={keep}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (keep(), onClose())
          }}
        />
      </label>
      <div role="radiogroup" aria-label="How its groups go" className="space-y-1">
        <div className="label pt-1">Its groups go</div>
        {(['curated', 'name'] as const).map((sort) => (
          <button key={sort} type="button" role="radio" aria-checked={part.sort === sort} className={`flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-ink-700 ${part.sort === sort ? 'bg-ink-800 text-ink-50' : 'text-ink-300'}`} onClick={() => onChange({ sort })}>
            <span aria-hidden className={`size-2 rounded-full border border-edge ${part.sort === sort ? 'bg-orbit' : ''}`} />
            {sort === 'curated' ? 'In the order you set' : 'By name'}
          </button>
        ))}
      </div>
      <button type="button" className="btn btn-danger w-full justify-center" onClick={onRemove}>
        <Trash2 aria-hidden className="size-3.5" /> Take the line away
      </button>
    </Popover>
  )
}

/**
 * A group heading in a blueprint sidebar. A click folds the group shut or
 * open for this person, until they reload. The order of the headings and
 * which start closed are one shared view: whoever may organize the catalog
 * changes them from here, for everyone. `heading` null is the blueprints with
 * no group, which come last. With `hides`, the list under the heading leaves
 * the hidden blueprints out, and the heading is where a person asks to see
 * them.
 */
export function GroupHeading({ heading, hides = false, level, tuckedLevel, zone = true }: { heading: string | null; hides?: boolean; /** The worst status of what the group lists, shown beside its name when it is not green. */ level?: StatusLevel; /** The worst status of the hidden items not listed, shown faint when it is worse than `level`. */ tuckedLevel?: StatusLevel; /** Whether the heading takes a dropped group itself. Off where the whole group's block takes it. */ zone?: boolean }) {
  const blueprints = useBlueprints()
  const { drag, why, set, drawAbove } = useCatalogParts()
  const folds = useFolds()
  const reveals = useReveals()
  const all = blueprints.data?.blueprints ?? []
  const layout = blueprints.data?.layout
  const shut = folds.shut(heading)
  const members = all.filter((b) => (b.group ?? null) === heading)
  const tucked = hides ? members.filter((b) => layout?.hidden.includes(b.id)).length : 0
  const inside = members.length - tucked
  const button = '-my-1 grid size-6 shrink-0 place-items-center rounded-sm text-ink-500 hover:bg-ink-700 hover:text-ink-100 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-500'
  const revealing = reveals.shown(heading)
  const reveal = tucked > 0 && (
    <button
      type="button"
      className={`${button} ${revealing ? 'text-ink-300' : 'hidden group-focus-within/heading:inline-grid group-hover/heading:inline-grid'}`}
      title={revealing ? 'Stop showing the hidden items. It is yours alone' : `Show hidden items: ${tucked} in this group. It is yours alone: they are hidden again when you reload`}
      onClick={() => {
        // The hidden items are listed inside the group, so a closed group opens to show them.
        if (!revealing && shut) folds.toggle(heading)
        reveals.toggle(heading)
      }}
    >
      {revealing ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
    </button>
  )
  const name = (
    <button type="button" className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-ink-200" title={shut ? 'Open this group. It is yours alone: it goes back to how it starts when you reload' : 'Close this group. It is yours alone: it goes back to how it starts when you reload'} onClick={() => folds.toggle(heading)}>
      {shut ? <ChevronRight className="size-3 shrink-0" /> : <ChevronDown className="size-3 shrink-0" />}
      <span className="min-w-0 break-words group-focus-within/heading:truncate group-hover/heading:truncate">{heading ?? 'Other'}</span>
      {/* With some kinds hidden from the list, the heading says how many it shows of how many there are. */}
      {tucked > 0 ? <span className="shrink-0 whitespace-nowrap text-ink-400" title={`${tucked} hidden from the list`}>{inside} of {members.length}</span> : shut && <span className="text-ink-400">{inside}</span>}
      {level && level !== 'green' && <Lamp level={level} className="ml-1" calm />}
      {tuckedLevel && tuckedLevel !== 'green' && worse(level ?? 'green', tuckedLevel) !== (level ?? 'green') && <Lamp level={tuckedLevel} faint calm className="ml-1" title={`A hidden item is ${LEVEL_NAME[tuckedLevel]}`} />}
    </button>
  )
  if (heading === null) return <Kicker className="group/heading flex items-center gap-0.5 px-2 pt-3 pb-1">{name}{reveal}</Kicker>
  const startsShut = layout?.closed.includes(heading) ?? false
  const mark = groupMark(heading)
  const startShut = () => set.mutate({ closed: startsShut ? (layout?.closed ?? []).filter((g) => g !== heading) : [...(layout?.closed ?? []), heading] })
  return (
    <Kicker {...(zone && !why ? drag.zone(mark) : {})} className={`group/heading flex items-center gap-0.5 px-2 pt-3 pb-1 ${zone ? dropLook(drag.mark(mark)) : ''}`}>
      {name}
      {reveal}
      {set.error && <span className="normal-case tracking-normal text-red" title={set.error.message}>!</span>}
      {why ? (
        startsShut && (
          <span className="p-0.5 text-ink-500" title={`Starts closed for everyone. ${why}`}>
            <Folder className="size-3" />
          </span>
        )
      ) : (
        <>
          <span className="hidden group-focus-within/heading:flex group-hover/heading:flex">
            <button type="button" className={button} disabled={set.isPending} title="Draw a line above this group, for everyone: the groups under it, to the next line, are a section of their own" aria-label={`Draw a line above ${heading}`} onClick={() => drawAbove(heading)}>
              <SeparatorHorizontal className="size-3" />
            </button>
            <Grip drag={drag} id={mark} name={heading} whom="for everyone" />
          </span>
          <button type="button" className={`${button} ${startsShut ? 'text-ink-300' : 'hidden group-focus-within/heading:inline-grid group-hover/heading:inline-grid'}`} disabled={set.isPending} title={startsShut ? 'Starts closed for everyone. Click to make it start open' : 'Starts open for everyone. Click to make it start closed'} onClick={startShut}>
            {startsShut ? <Folder className="size-3" /> : <FolderOpen className="size-3" />}
          </button>
        </>
      )}
    </Kicker>
  )
}
