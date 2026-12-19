import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { drawEdition, GRID_DRAG_MIN } from '../shared/report-draw.ts'
import { buildContent, parseLayout, type DataSet } from '../shared/report.ts'
import { fitted, GRID_WRAP_FLOOR, moreAt, moveFrom, widthOf, type FitColumn, type Give } from './report-grid.ts'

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
    expect(fitted(cols([100, 320], ['keep', 'wrap']), 600)).toEqual([100, 320])
  })

  it('grows a text column its words would wrap with the room to spare, never past its whole width', () => {
    expect(fitted(cols([100, 320], ['keep', 'wrap'], [{}, { want: 500 }]), 600)).toEqual([100, 500])
    expect(fitted(cols([100, 320], ['keep', 'wrap'], [{}, { want: 900 }]), 600)).toEqual([100, 500])
  })

  it('takes what overflows from its text columns, the widest first', () => {
    expect(fitted(cols([300, 200, 100], ['wrap', 'wrap', 'wrap']), 500)).toEqual([200, 200, 100])
    expect(fitted(cols([300, 200, 100], ['wrap', 'wrap', 'wrap']), 440)).toEqual([170, 170, 100])
  })

  it('takes width from its drawn columns, down to their floors, before its text', () => {
    expect(fitted(cols([200, 200, 90], ['wrap', 'draw', 'keep'], [{ floor: 100 }, { floor: 120 }]), 450)).toEqual([200, 160, 90])
    expect(fitted(cols([200, 200, 90], ['wrap', 'draw', 'keep'], [{ floor: 100 }, { floor: 120 }]), 350)).toEqual([140, 120, 90])
  })

  it('fits a nine-column table of numbers, bars, a split, and a small line in a reading column', () => {
    const table = cols([182, 89, 158, 60, 67, 82, 82, 186, 84], ['wrap', 'keep', 'draw', 'keep', 'keep', 'keep', 'keep', 'draw', 'keep'], [{ want: 200, floor: 97 }, {}, { floor: 118 }, {}, {}, {}, {}, { floor: 146 }])
    const widths = fitted(table, 906)
    expect(widths.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(906)
    expect(widths[0]).toBeGreaterThan(97)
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
    expect(fitted(cols([90, 320, 140], ['keep', 'wrap', 'keep']), 400)).toEqual([90, 170, 140])
  })

  it('stops a text column that names no floor at the wrap floor, a drawn one at its own, and lets the table scroll past that', () => {
    expect(fitted(cols([90, 320, 200], ['keep', 'wrap', 'draw'], [{}, {}, { floor: 130 }]), 300)).toEqual([90, GRID_WRAP_FLOOR, 130])
  })

  describe('a scorecard with a label, a plain text column, a split, five numbers, and a trend line', () => {
    const teams: DataSet = {
      columns: ['team', 'department', 'build', 'run', 'n1', 'n2', 'n3', 'n4', 'n5', 'w1', 'w2', 'w3'].map((id) => ({ id, title: id === 'department' ? 'Department' : id })),
      rows: [
        ['Platform and delivery tooling', 'Information Technology', 3, 5, 12, 340, 7, 81.5, 1200, 4, 6, 5],
        ['Field operations north', 'Facilities and Grounds Maintenance', 6, 1, 4, 98, 2, 66.2, 310, 2, 3, 3],
      ],
      total: 2,
      truncated: false,
    }
    const layout = parseLayout('---\ndata:\n  teams: { query: q }\n---\n```scorecard\ndata: teams\nlabel: team\ncolumns: [department, build, n1, n2, n3, n4, n5]\ncells:\n  build: { as: split, from: [build, run] }\ntrend: { columns: [w1, w2, w3], as: line }\n```')
    const web = drawEdition(buildContent(layout.layout!, { teams }, new Map(), null, { title: 'Teams', number: 1, publishedAt: '2026-12-01T12:00:00Z' }), 'web')
    const heads = [...web.matchAll(/<th scope="col"[^>]*data-width="(\d+)" data-give="(\w+)"(?: data-floor="(\d+)")?(?: data-want="(\d+)")?[^>]*title="([^"]*)"/g)].map((m) => ({ width: Number(m[1]), give: m[2] as Give, ...(m[3] ? { floor: Number(m[3]) } : {}), ...(m[4] ? { want: Number(m[4]) } : {}), name: m[5]! }))
    const column = (name: string) => heads.findIndex((h) => h.name === name)
    // What the longest word of each text column takes, as the drawer measures a word: its letters and the cell's padding.
    const word = (texts: string[]) => Math.round(Math.max(...texts.flatMap((t) => t.split(/\s+/)).map((w) => w.length)) * 7.2) + 18

    it('wraps its text column as its label wraps, its floor its longest word, and cuts no cell', () => {
      expect(layout.issues).toEqual([])
      expect(heads[column('team')]).toMatchObject({ give: 'wrap' })
      expect(heads[column('Department')]).toMatchObject({ give: 'wrap' })
      expect(heads[column('Department')]!.floor).toBeGreaterThanOrEqual(word(['Information Technology', 'Facilities and Grounds Maintenance']))
      expect(heads.filter((h) => h.name.startsWith('n')).map((h) => h.give)).toEqual(['keep', 'keep', 'keep', 'keep', 'keep'])
      // Every text cell wraps whole; only a number or a picture carries its words in a tooltip, and neither is ever narrowed past them.
      expect(web).toContain('<td class="rp-wrap" tabindex="-1"><div class="rp-cut">Information Technology</div></td>')
      expect(web).toMatch(/<th scope="row" class="rp-wrap" tabindex="0"><div class="rp-cut">Platform and delivery tooling/)
    })

    it('fits a reading column at 1280 with no sideways scroll, each text column no narrower than its longest word', () => {
      const widths = fitted(heads, 906)
      expect(widths.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(906)
      expect(widths[column('Department')]).toBeGreaterThanOrEqual(heads[column('Department')]!.floor!)
      expect(widths[column('team')]).toBeGreaterThanOrEqual(heads[column('team')]!.floor!)
    })

    it('scrolls at 390 rather than cut: every number keeps its width, and every text column keeps a width to read at', () => {
      const widths = fitted(heads, 358)
      heads.forEach((h, k) => {
        if (h.give === 'keep') expect(widths[k]).toBe(h.width)
        if (h.give === 'wrap') expect(widths[k]).toBeGreaterThanOrEqual(Math.min(h.width, Math.max(h.floor ?? 0, GRID_WRAP_FLOOR)))
        if (h.give === 'draw') expect(widths[k]).toBeGreaterThanOrEqual(h.floor ?? h.width)
      })
    })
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
