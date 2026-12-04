// A grab handle that moves a row within its own list: dragged to where it
// should go, or moved a place at a time with the arrow keys while it holds
// the focus. A list is named by its `scope`: a row is dropped only among the
// rows of its own scope, so a drag never carries a row into another list.

import { GripVertical } from 'lucide-react'
import { useEffect, useId, useRef, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent } from 'react'

interface Over {
  id: string
  after: boolean
}

// What is dragged right now, and where it would land: one drag at a time in a page.
let dragging: { scope: string; id: string } | null = null
let over: Over | null = null
let version = 0
const watchers = new Set<() => void>()
const watch = (fn: () => void) => (watchers.add(fn), () => void watchers.delete(fn))
const changed = () => {
  version++
  for (const fn of watchers) fn()
}

/** Where a drop on a row of a scope lands: just before it, or just after it, by the half of the row the pointer is over. */
export type DropMark = 'before' | 'after' | undefined

/** A list's drag: the props a drop target spreads, where a drop would land, and the handle of each row. */
export interface DragList {
  scope: string
  /** Spread on a row, or on the block that stands for it, to take a drop. */
  zone: (id: string) => { onDragOver: (e: DragEvent<HTMLElement>) => void; onDrop: (e: DragEvent<HTMLElement>) => void; 'data-drag-row': string }
  mark: (id: string) => DropMark
  /** Moves `id` a place earlier or later, as the keyboard does. */
  step: (id: string, by: -1 | 1) => void
  /** The handle's element id, so the focus comes back to it once its row is put back in the page. */
  control: (id: string) => string
  /** What the last move did, for a screen reader. */
  said: string
}

/**
 * The drag of one list, `ids` in the order shown. `move` puts `id` just before
 * or just after `target`; it is called once a drop lands somewhere new, or an
 * arrow key steps past a neighbour. `name` says a row in words.
 */
export function useDrag(scope: string, ids: string[], move: (id: string, target: string, after: boolean) => void, name: (id: string) => string): DragList {
  useSyncExternalStore(watch, () => version, () => version)
  const base = useId()
  const [said, setSaid] = useState('')
  const held = useRef<string | null>(null)
  const places = ids.join('\n')
  useEffect(() => {
    if (!held.current) return
    document.getElementById(held.current)?.focus()
    held.current = null
  }, [places])
  const control = (id: string) => `${base}-${id}-grip`
  const tell = (id: string, at: number) => setSaid(`${name(id)} is now ${at + 1} of ${ids.length}`)
  return {
    scope,
    zone: (id) => ({
      'data-drag-row': id,
      onDragOver: (e) => {
        if (dragging?.scope !== scope) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        const box = e.currentTarget.getBoundingClientRect()
        const after = e.clientY > box.top + box.height / 2
        if (over?.id !== id || over.after !== after) {
          over = { id, after }
          changed()
        }
      },
      onDrop: (e) => {
        if (dragging?.scope !== scope || !over) return
        e.preventDefault()
        e.stopPropagation()
        const from = dragging.id
        const { id: target, after } = over
        dragging = null
        over = null
        changed()
        if (from === target) return
        const rest = ids.filter((other) => other !== from)
        tell(from, rest.indexOf(target) + (after ? 1 : 0))
        move(from, target, after)
      },
    }),
    mark: (id) => (dragging?.scope === scope && over?.id === id && dragging.id !== id ? (over.after ? 'after' : 'before') : undefined),
    step: (id, by) => {
      const at = ids.indexOf(id)
      const neighbour = ids[at + by]
      if (at < 0 || neighbour === undefined) return
      held.current = control(id)
      tell(id, at + by)
      move(id, neighbour, by > 0)
    },
    control,
    said,
  }
}

/** The line a row shows where a drop would land: along its top edge, or its bottom one. */
export const dropLook = (mark: DropMark): string => (mark === 'before' ? 'shadow-[inset_0_2px_0_var(--color-orbit)]' : mark === 'after' ? 'shadow-[inset_0_-2px_0_var(--color-orbit)]' : '')

/**
 * The handle of one row. Dragged, it carries the row; with the focus, the up
 * and down arrows move it a place, and the focus stays on it as it moves.
 */
export function Grip({ drag, id, name, whom, className = '' }: { drag: DragList; id: string; name: string; /** Who the move is for, said on the handle: "for everyone", "for you". */ whom: string; className?: string }) {
  const keys = (e: KeyboardEvent<HTMLButtonElement>) => {
    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (!by) return
    e.preventDefault()
    drag.step(id, by)
  }
  return (
    <button
      type="button"
      id={drag.control(id)}
      draggable
      className={`-my-1 grid size-6 shrink-0 cursor-grab place-items-center rounded-sm text-ink-500 hover:bg-ink-700 hover:text-ink-100 active:cursor-grabbing ${className}`}
      aria-label={`Move ${name}, ${whom}: drag it, or press the up or down arrow`}
      title={`Drag to move, ${whom}. With the focus here, the up and down arrows move it a place`}
      onKeyDown={keys}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', name)
        const row = e.currentTarget.closest('[data-drag-row]')
        if (row) e.dataTransfer.setDragImage(row, 12, 12)
        dragging = { scope: drag.scope, id }
        changed()
      }}
      onDragEnd={() => {
        dragging = null
        over = null
        changed()
      }}
    >
      <GripVertical aria-hidden className="size-3" />
    </button>
  )
}
