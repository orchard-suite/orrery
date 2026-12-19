import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GRID_DRAG_MIN } from '../shared/report-draw.ts'
import { fitted, GRID_FIT_FLOOR, GRID_WRAP_FLOOR, moreAt, moveFrom, widthOf } from './report-grid.ts'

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

  it('opens a table that fits as drawn', () => {
    expect(fitted([100, 320], ['keep', 'cut'], 600)).toEqual([100, 320])
  })

  it('takes what overflows from its text columns, the widest first', () => {
    expect(fitted([300, 200, 100], ['cut', 'cut', 'cut'], 500)).toEqual([200, 200, 100])
    expect(fitted([300, 200, 100], ['cut', 'cut', 'cut'], 440)).toEqual([170, 170, 100])
  })

  it('never narrows a number, a drawn cell, or a column a person dragged', () => {
    expect(fitted([90, 320, 140], ['keep', 'cut', 'keep'], 400)).toEqual([90, 170, 140])
  })

  it('stops a text column at its floor, a wrapping one higher, and lets the table scroll past that', () => {
    expect(fitted([90, 320, 320], ['keep', 'cut', 'wrap'], 300)).toEqual([90, GRID_FIT_FLOOR, GRID_WRAP_FLOOR])
  })

  it('prints every value whole: nothing cut, no box to scroll', () => {
    const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
    const print = css.slice(css.indexOf('@media print {'))
    const block = print.slice(0, print.indexOf('\n}\n'))
    expect(block).toMatch(/\.rp-grid-box \{[^}]*max-height: none;[^}]*overflow: visible;/)
    expect(block).toMatch(/\.rp-grid \.rp-cut \{[^}]*white-space: normal;[^}]*overflow: visible;/)
    expect(block).toMatch(/\.rp-grid th \{[^}]*width: auto !important;/)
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
