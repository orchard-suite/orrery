import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GRID_DRAG_MIN } from '../shared/report-draw.ts'
import { fitted, GRID_FIT_FLOOR, GRID_WRAP_FLOOR, moreAt, moveFrom, widthOf, type FitColumn, type Give } from './report-grid.ts'

describe('a report table on the page', () => {
  it('walks its cells by key and stops at its edges', () => {
    expect(moveFrom('ArrowDown', { row: 0, col: 1 }, 3, 4)).toEqual({ row: 1, col: 1 })
    expect(moveFrom('ArrowUp', { row: 0, col: 1 }, 3, 4)).toEqual({ row: 0, col: 1 })
    expect(moveFrom('ArrowRight', { row: 2, col: 3 }, 3, 4)).toEqual({ row: 2, col: 3 })
    expect(moveFrom('Home', { row: 2, col: 3 }, 3, 4)).toEqual({ row: 2, col: 0 })
    expect(moveFrom('End', { row: 2, col: 0 }, 3, 4)).toEqual({ row: 2, col: 3 })
    expect(moveFrom('PageDown', { row: 0, col: 0 }, 30, 4)).toEqual({ row: 10, col: 0 })
    expect(moveFrom('a', { row: 0, col: 0 }, 3, 4)).toBeNull()
  })

  it('never narrows a column past the least it may be', () => {
    expect(widthOf(5)).toBe(GRID_DRAG_MIN)
    expect(widthOf(400.4)).toBe(400)
  })

  const cols = (widths: number[], gives: Give[], more: Partial<FitColumn>[] = []): FitColumn[] => widths.map((width, k) => ({ width, give: gives[k]!, ...more[k] }))

  it('opens a table that fits as drawn', () => {
    expect(fitted(cols([100, 320], ['keep', 'cut']), 600)).toEqual([100, 320])
  })

  it('grows a text column its words would cut with the room to spare, never past its whole width', () => {
    expect(fitted(cols([100, 320], ['keep', 'cut'], [{}, { want: 500 }]), 600)).toEqual([100, 500])
    expect(fitted(cols([100, 320], ['keep', 'cut'], [{}, { want: 900 }]), 600)).toEqual([100, 500])
  })

  it('takes what overflows from its text columns, the widest first', () => {
    expect(fitted(cols([300, 200, 100], ['cut', 'cut', 'cut']), 500)).toEqual([200, 200, 100])
    expect(fitted(cols([300, 200, 100], ['cut', 'cut', 'cut']), 440)).toEqual([170, 170, 100])
  })

  it('takes width from its drawn columns, down to their floors, before its text', () => {
    expect(fitted(cols([200, 200, 90], ['cut', 'draw', 'keep'], [{}, { floor: 120 }]), 450)).toEqual([200, 160, 90])
    expect(fitted(cols([200, 200, 90], ['cut', 'draw', 'keep'], [{}, { floor: 120 }]), 350)).toEqual([140, 120, 90])
  })

  it('fits a nine-column table of numbers, bars, a split, and a small line in a reading column', () => {
    const table = cols([182, 89, 158, 60, 67, 82, 82, 186, 84], ['cut', 'keep', 'draw', 'keep', 'keep', 'keep', 'keep', 'draw', 'keep'], [{ want: 200 }, {}, { floor: 118 }, {}, {}, {}, {}, { floor: 146 }])
    const widths = fitted(table, 906)
    expect(widths.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(906)
    expect(widths[0]).toBeGreaterThan(GRID_FIT_FLOOR)
  })

  it('lets a wrapped text column give back to its longest word, so the nine columns fit the reading column', () => {
    const table = cols([160, 89, 142, 64, 72, 79, 82, 148, 82], ['wrap', 'keep', 'draw', 'keep', 'keep', 'keep', 'keep', 'draw', 'keep'], [{ floor: 97 }, {}, { floor: 142 }, {}, {}, {}, {}, { floor: 148 }])
    const widths = fitted(table, 906)
    expect(widths.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(906)
    expect(widths[0]).toBeGreaterThanOrEqual(97)
  })

  it('keeps a wrapped column at a width to read at once the table must scroll anyway', () => {
    // Its longest word would let it give back to 90; the table still cannot fit, so it reads at the wrap floor.
    expect(fitted(cols([300, 200], ['wrap', 'draw'], [{ floor: 90 }, { floor: 200 }]), 250)).toEqual([GRID_WRAP_FLOOR, 200])
  })

  it('never narrows a number or a column a person dragged', () => {
    expect(fitted(cols([90, 320, 140], ['keep', 'cut', 'keep']), 400)).toEqual([90, 170, 140])
  })

  it('stops a text column at its floor, a wrapping one higher, a drawn one at its own, and lets the table scroll past that', () => {
    expect(fitted(cols([90, 320, 320, 200], ['keep', 'cut', 'wrap', 'draw'], [{}, {}, {}, { floor: 130 }]), 300)).toEqual([90, GRID_FIT_FLOOR, GRID_WRAP_FLOOR, 130])
  })

  it('prints every value whole: nothing cut, no box to scroll', () => {
    const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
    const print = css.slice(css.indexOf('@media print {'))
    const block = print.slice(0, print.indexOf('\n}\n'))
    expect(block).toMatch(/\.rp-grid-box \{[^}]*max-height: none;[^}]*overflow: visible;/)
    expect(block).toMatch(/\.rp-grid \.rp-cut \{[^}]*white-space: normal;[^}]*overflow: visible;/)
    expect(block).toMatch(/\.rp-grid thead th \{[^}]*width: auto !important;/)
    expect(block).toMatch(/\.rp-resize \{ display: none; \}/)
  })
})

describe('moreAt', () => {
  it('names each edge with more beyond it', () => {
    expect(moreAt(0, 300, 300)).toBe('')
    expect(moreAt(0, 300, 600)).toBe('right')
    expect(moreAt(150, 300, 600)).toBe('left right')
    expect(moreAt(300, 300, 600)).toBe('left')
  })
})
