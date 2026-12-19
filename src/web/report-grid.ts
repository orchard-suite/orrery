// What a report's table on the page does, over the markup `webGrid` in
// `src/shared/report-draw.ts` draws: a column widens by dragging its header's
// edge (or by the arrow keys on that edge), a cell opens whole in place on a
// click, Enter, or Space and closes again the same way, and the arrow keys walk
// the cells from one tab stop. It listens once on the element the markup is
// drawn into, so a table drawn again needs nothing wired again.

import { useEffect, useState, type RefObject } from 'react'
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
  for (const was of cell.closest('tbody')?.querySelectorAll<HTMLTableCellElement>('td[tabindex="0"], th[tabindex="0"]') ?? []) was.tabIndex = -1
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
    // A row's own name, as a scorecard's label, is a cell like the rest.
    const td = target.closest<HTMLTableCellElement>('.rp-grid td, .rp-grid tbody th')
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
      th.dataset.dragged = 'true'
      setWidth(th, (parseFloat(th.style.width) || th.offsetWidth) + step)
      return
    }
    if (!(target.tagName === 'TD' || (target.tagName === 'TH' && target.closest('tbody'))) || !target.closest('.rp-grid')) return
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
    const move = (m: PointerEvent) => {
      th.dataset.dragged = 'true'
      setWidth(th, start + m.clientX - from)
    }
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
    if (!th?.dataset.width) return
    // Put back, a column stands where the table's fit puts it.
    delete th.dataset.dragged
    fit(root)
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

/**
 * How a column meets a box too narrow for the table: a drawn cell gives back
 * width first, then a text column that cuts or one that wraps; a number and a
 * column a person dragged keep theirs.
 */
export type Give = 'keep' | 'draw' | 'cut' | 'wrap'

/** One column as the fit reads it: the width it opened at, how it gives, the least it gives back to, and the most it grows to. */
export interface FitColumn { width: number; give: Give; floor?: number; want?: number }

/** The least a text column that cuts gives back to, and the least one that wraps does, so neither is squeezed past reading. */
export const GRID_FIT_FLOOR = 120
export const GRID_WRAP_FLOOR = 160

/** The widest box a table wraps its cut text in, rather than cut it: a phone's. */
export const GRID_FOLD_BELOW = 560

const sum = (ws: readonly number[]) => ws.reduce((a, b) => a + b, 0)

/** The widest level that keeps `at(level)` inside `room`, between `lo` and `hi`. */
function level(at: (l: number) => number[], lo: number, hi: number, room: number): number[] {
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (sum(at(mid)) <= room) lo = mid
    else hi = mid
  }
  return at(lo)
}

/**
 * The widths columns stand at inside a box `room` wide. Where they fit, a
 * text column a value would cut grows toward its whole width with the room
 * to spare. Where they do not, the drawn columns give back width first, the
 * widest first, each down to its floor; then the text columns do. Where the
 * floors still do not fit, the table scrolls: every column stands at its
 * floor but one that wraps, which keeps a width to read at.
 */
export function fitted(columns: readonly FitColumn[], room: number): number[] {
  let widths = columns.map((c) => c.width)
  if (sum(widths) <= room) {
    const grows = (k: number) => (columns[k]!.give === 'cut' || columns[k]!.give === 'wrap') && (columns[k]!.want ?? 0) > widths[k]!
    if (!columns.some((_c, k) => grows(k))) return widths
    const open = widths
    return level((l) => open.map((w, k) => (grows(k) ? Math.min(columns[k]!.want!, Math.max(w, l)) : w)), 0, Math.max(...columns.map((c) => c.want ?? c.width)) + 1, room)
  }
  // A column says its own least where it knows it: a drawn cell's, a wrapped column's longest word, a code chip.
  const floorOf = (c: FitColumn) => c.floor ?? (c.give === 'draw' ? c.width : c.give === 'wrap' ? GRID_WRAP_FLOOR : GRID_FIT_FLOOR)
  for (const tier of [['draw'], ['cut', 'wrap']] as const) {
    const was = widths
    const at = (l: number) => was.map((w, k) => ((tier as readonly Give[]).includes(columns[k]!.give) && w > floorOf(columns[k]!) ? Math.min(w, Math.max(floorOf(columns[k]!), l)) : w))
    if (sum(at(0)) > room) {
      widths = at(0)
      continue
    }
    return level(at, 0, Math.max(...was) + 1, room)
  }
  // The table scrolls whatever it gives: a column that wraps then keeps a width to read at, never one word a line.
  return widths.map((w, k) => (columns[k]!.give === 'wrap' ? Math.max(w, Math.min(columns[k]!.width, GRID_WRAP_FLOOR)) : w))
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

let ruler: CanvasRenderingContext2D | null | undefined

/** The width a header's widest word takes in its own face, with the header's padding, so no word of a header is cut. */
function headLeast(th: HTMLTableCellElement): number {
  const words = th.querySelector<HTMLElement>('.rp-cut')
  if (!words) return 0
  ruler ??= document.createElement('canvas').getContext('2d')
  if (!ruler) return 0
  const face = getComputedStyle(words)
  ruler.font = `${face.fontWeight} ${face.fontSize} ${face.fontFamily}`
  const room = getComputedStyle(th)
  const widest = Math.max(0, ...(words.textContent ?? '').split(/\s+/).map((w) => ruler!.measureText(w).width))
  return Math.ceil(widest + parseFloat(room.paddingLeft) + parseFloat(room.paddingRight)) + 2
}

function fit(root: HTMLElement): void {
  for (const box of root.querySelectorAll<HTMLElement>('.rp-grid-box')) {
    const heads = [...box.querySelectorAll<HTMLTableCellElement>('thead th[data-width]')]
    const room = box.clientWidth - 2
    const columns = heads.map((th): FitColumn => {
      // A column a person dragged keeps the width they gave it.
      if (th.dataset.dragged) return { width: parseFloat(th.style.width) || th.offsetWidth, give: 'keep' }
      const give = th.dataset.give
      const least = headLeast(th)
      return { width: Math.max(Number(th.dataset.width), least), give: give === 'wrap' || give === 'draw' || give === 'keep' ? give : 'cut', ...(th.dataset.floor ? { floor: Math.max(Number(th.dataset.floor), least) } : {}), ...(th.dataset.want ? { want: Number(th.dataset.want) } : {}) }
    })
    const widths = fitted(columns, room)
    heads.forEach((th, k) => setWidth(th, widths[k]!))
    // On a phone a text column given less than its words wraps them, rather than cut them.
    const table = box.querySelector('table')
    if (table) heads.forEach((th, k) => {
      const fold = room < GRID_FOLD_BELOW && columns[k]!.give === 'cut' && widths[k]! < (columns[k]!.want ?? columns[k]!.width)
      for (const row of table.rows) if (row.parentElement?.tagName !== 'THEAD') row.cells[k]?.classList.toggle('rp-fold', fold)
    })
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
    // A box that changes width fits its table again.
    const sized = new ResizeObserver(() => fit(root))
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

/** How wide an element stands, in whole pixels, kept as it changes; undefined until it is laid out. */
export function useColumnWidth(ref: RefObject<HTMLElement | null>): number | undefined {
  const [width, setWidth] = useState<number>()
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const seen = new ResizeObserver(() => setWidth(Math.round(el.clientWidth) || undefined))
    seen.observe(el)
    return () => seen.disconnect()
  }, [ref])
  return width
}
