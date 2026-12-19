// What a report's table on the page does, over the markup `webGrid` in
// `src/shared/report-draw.ts` draws: a column widens by dragging its header's
// edge (or by the arrow keys on that edge), a cell opens whole in place on a
// click, Enter, or Space and closes again the same way, and the arrow keys walk
// the cells from one tab stop. It listens once on the element the markup is
// drawn into, so a table drawn again needs nothing wired again.

import { useEffect, type RefObject } from 'react'
import { GRID_DRAG_MIN } from '../shared/report-draw.ts'

/** Where a cell sits among a table's body rows. */
export interface At { row: number; col: number }

/** How far one press of an arrow key on a column's edge moves it. */
export const GRID_STEP = 16

/** The cell a key moves to from `at` in a body of `rows` by `cols`, or null when the key moves nothing. */
export function moveFrom(key: string, at: At, rows: number, cols: number, page = 10): At | null {
  const to = (row: number, col: number): At => ({ row: Math.min(rows - 1, Math.max(0, row)), col: Math.min(cols - 1, Math.max(0, col)) })
  switch (key) {
    case 'ArrowUp': return to(at.row - 1, at.col)
    case 'ArrowDown': return to(at.row + 1, at.col)
    case 'ArrowLeft': return to(at.row, at.col - 1)
    case 'ArrowRight': return to(at.row, at.col + 1)
    case 'Home': return to(at.row, 0)
    case 'End': return to(at.row, cols - 1)
    case 'PageUp': return to(at.row - page, at.col)
    case 'PageDown': return to(at.row + page, at.col)
    default: return null
  }
}

/** A column's width once dragged or stepped to `want`, never under `GRID_DRAG_MIN`. */
export function widthOf(want: number): number {
  return Math.max(GRID_DRAG_MIN, Math.round(want))
}

function setWidth(th: HTMLTableCellElement, width: number): void {
  const w = widthOf(width)
  th.style.width = `${w}px`
  th.querySelector('.rp-resize')?.setAttribute('aria-valuenow', String(w))
  const table = th.closest('table')
  if (!table) return
  const sum = [...table.querySelectorAll<HTMLTableCellElement>('thead th[data-width]')].reduce((a, h) => a + (parseFloat(h.style.width) || h.offsetWidth), 0)
  table.style.width = `${sum}px`
}

function toggle(td: HTMLTableCellElement): void {
  if (!td.hasAttribute('aria-expanded')) return
  const open = td.getAttribute('aria-expanded') !== 'true'
  td.setAttribute('aria-expanded', String(open))
}

/** Makes `cell` its table's one tab stop. */
function rove(cell: HTMLTableCellElement): void {
  for (const was of cell.closest('tbody')?.querySelectorAll<HTMLTableCellElement>('td[tabindex="0"]') ?? []) was.tabIndex = -1
  cell.tabIndex = 0
}

function focusCell(table: HTMLTableElement, to: At): void {
  const cell = table.tBodies[0]?.rows[to.row]?.cells[to.col]
  if (!cell) return
  rove(cell)
  cell.focus()
}

function wire(root: HTMLElement): () => void {
  const click = (e: MouseEvent) => {
    const target = e.target as HTMLElement
    if (target.closest('a, .rp-resize')) return
    const td = target.closest<HTMLTableCellElement>('.rp-grid td')
    if (!td || !root.contains(td)) return
    // A reader selecting text to copy it is not asking the cell to open.
    if (window.getSelection()?.toString()) return
    rove(td)
    toggle(td)
  }
  const key = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement
    if (target.classList.contains('rp-resize')) {
      const step = e.key === 'ArrowRight' ? GRID_STEP : e.key === 'ArrowLeft' ? -GRID_STEP : 0
      const th = target.closest('th')
      if (!step || !th) return
      e.preventDefault()
      setWidth(th, (parseFloat(th.style.width) || th.offsetWidth) + step)
      return
    }
    if (target.tagName !== 'TD' || !target.closest('.rp-grid')) return
    const td = target as HTMLTableCellElement
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      toggle(td)
      return
    }
    const table = td.closest('table')!
    const row = td.parentElement as HTMLTableRowElement
    const to = moveFrom(e.key, { row: row.sectionRowIndex, col: td.cellIndex }, table.tBodies[0]?.rows.length ?? 0, row.cells.length)
    if (!to) return
    e.preventDefault()
    focusCell(table, to)
  }
  const down = (e: PointerEvent) => {
    const handle = (e.target as HTMLElement).closest<HTMLElement>('.rp-grid .rp-resize')
    const th = handle?.closest('th')
    if (!handle || !th || e.button !== 0) return
    e.preventDefault()
    const from = e.clientX
    const start = parseFloat(th.style.width) || th.offsetWidth
    handle.setPointerCapture(e.pointerId)
    const move = (m: PointerEvent) => setWidth(th, start + m.clientX - from)
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const reset = (e: MouseEvent) => {
    const th = (e.target as HTMLElement).closest('.rp-grid .rp-resize')?.closest('th')
    if (th?.dataset.width) setWidth(th, Number(th.dataset.width))
  }
  root.addEventListener('click', click)
  root.addEventListener('keydown', key)
  root.addEventListener('pointerdown', down)
  root.addEventListener('dblclick', reset)
  return () => {
    root.removeEventListener('click', click)
    root.removeEventListener('keydown', key)
    root.removeEventListener('pointerdown', down)
    root.removeEventListener('dblclick', reset)
  }
}

/** The least a long column gives up to so the whole table fits its box as it opens. */
export const GRID_FIT_FLOOR = 160

/**
 * The widths columns open at inside a box `room` wide: as drawn when they
 * fit, else each column wider than `GRID_FIT_FLOOR` gives up its share of
 * what overflows, by how far it is over the floor, and never goes under it.
 */
export function fitted(widths: readonly number[], room: number): number[] {
  const over = widths.reduce((a, b) => a + b, 0) - room
  const slack = widths.reduce((a, w) => a + Math.max(0, w - GRID_FIT_FLOOR), 0)
  if (over <= 0 || slack <= 0) return [...widths]
  const give = Math.min(1, over / slack)
  return widths.map((w) => Math.floor(w - Math.max(0, w - GRID_FIT_FLOOR) * give))
}

/** Which edges of a box `width` wide, scrolled `left` along `full`, have more beyond them. */
export function moreAt(left: number, width: number, full: number): string {
  return [...(left > 1 ? ['left'] : []), ...(left + width < full - 1 ? ['right'] : [])].join(' ')
}

/** Marks a table's box with the edges that have more beyond them, which fade so the reader knows to scroll. */
function mark(box: HTMLElement): void {
  const more = moreAt(box.scrollLeft, box.clientWidth, box.scrollWidth)
  if (box.dataset.more !== more) box.dataset.more = more
}

function fit(root: HTMLElement): void {
  for (const box of root.querySelectorAll<HTMLElement>('.rp-grid-box')) {
    const heads = [...box.querySelectorAll<HTMLTableCellElement>('thead th[data-width]')]
    const widths = fitted(heads.map((th) => Number(th.dataset.width)), box.clientWidth - 2)
    heads.forEach((th, k) => setWidth(th, widths[k]!))
    mark(box)
  }
}

/** Makes the report tables drawn inside `ref` fit their box, widen, open, and walk by key; `html` is what was drawn there. */
export function useReportGrids(ref: RefObject<HTMLElement | null>, html: string): void {
  useEffect(() => {
    const root = ref.current
    if (!root) return undefined
    const unwire = wire(root)
    const scrolled = (e: Event) => {
      const box = e.target instanceof HTMLElement && e.target.classList.contains('rp-grid-box') ? e.target : null
      if (box) mark(box)
    }
    const sized = new ResizeObserver(() => { for (const box of root.querySelectorAll<HTMLElement>('.rp-grid-box')) mark(box) })
    sized.observe(root)
    root.addEventListener('scroll', scrolled, true)
    return () => {
      unwire()
      sized.disconnect()
      root.removeEventListener('scroll', scrolled, true)
    }
  }, [ref])
  useEffect(() => {
    if (ref.current) fit(ref.current)
  }, [ref, html])
}
