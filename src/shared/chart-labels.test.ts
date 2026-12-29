import { describe, expect, it } from 'vitest'
import { crosses, labelBox, placeLabels, type Box } from './chart-labels.ts'
import { buildContent, parseLayout, type DataSet } from './report.ts'
import { drawEdition } from './report-draw.ts'

const head = { title: 'T', number: 1, publishedAt: '2026-03-20T12:00:00Z' }
const plot = { left: 40, right: 400, top: 12, bottom: 172, width: 420 }

describe('where a dashed line puts its words', () => {
  it('takes the right end just above its line where nothing is drawn there', () => {
    const { places, rows } = placeLabels([{ across: 100, width: 60, outside: 80 }], plot, { segments: [], boxes: [] })
    expect(places).toEqual([{ x: 398, y: 96, anchor: 'end', inside: true }])
    expect(rows).toBe(0)
  })

  it('goes under its line, then along it, where a series runs over the place it wants', () => {
    // A flat series just above the line covers the place above it.
    const above = placeLabels([{ across: 100, width: 60, outside: 80 }], plot, { segments: [[40, 92, 400, 92]], boxes: [] })
    expect(above.places[0]).toMatchObject({ y: 113, inside: true })
    // A series on both sides near the right end moves it left, to where they no longer reach.
    const both = placeLabels([{ across: 100, width: 60, outside: 80 }], plot, { segments: [[300, 92, 400, 92], [300, 108, 400, 108]], boxes: [] })
    expect(both.places[0]).toMatchObject({ anchor: 'end', inside: true })
    const at = both.places[0] as { x: number; y: number }
    expect(labelBox(at.x, at.y, 60, 'end').x1).toBeLessThan(300)
  })

  it('keeps two labels apart, and stands one above the plot where nowhere along its line is free', () => {
    const both = placeLabels([{ across: 100, width: 60, outside: 80 }, { across: 102, width: 60, outside: 80 }], plot, { segments: [], boxes: [] })
    const [a, b] = both.places.map((p) => (p.inside ? labelBox(p.x, p.y, 60, p.anchor) : null))
    expect(a && b && (a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0)).toBe(true)
    // Marks over the whole plot leave it no place inside.
    const full = placeLabels([{ across: 100, width: 60, outside: 80 }, { upright: 380, width: 50, late: true }], plot, { segments: [], boxes: [{ x0: 40, y0: 12, x1: 400, y1: 172 }] })
    expect(full.places[0]).toEqual({ x: 398, row: 0, anchor: 'end', inside: false })
    expect(full.places[1]).toEqual({ x: 376, row: 1, anchor: 'end', inside: false })
    expect(full.rows).toBe(2)
    // Words too long for the room right of their line stand moved in from the picture's edge.
    const long = placeLabels([{ upright: 300, width: 200, late: false }], plot, { segments: [], boxes: [{ x0: 40, y0: 12, x1: 400, y1: 172 }] })
    expect(long.places[0]).toEqual({ x: 220, row: 0, anchor: 'start', inside: false })
  })

  it('knows a segment that passes through a box from one that passes by it', () => {
    const box = { x0: 10, y0: 10, x1: 20, y1: 20 }
    expect(crosses([0, 15, 30, 15], box)).toBe(true)
    expect(crosses([0, 0, 30, 30], box)).toBe(true)
    expect(crosses([0, 25, 30, 25], box)).toBe(false)
    expect(crosses([0, 0, 30, 5], box)).toBe(false)
  })
})

/** The boxes of a picture's label grounds, points, and series segments, read back from its SVG. */
function drawnOf(svg: string): { labels: Box[]; points: Box[]; segments: [number, number, number, number][] } {
  const num = (s: string, name: string) => Number(new RegExp(`${name}="(-?[\\d.]+)"`).exec(s)![1])
  const labels = [...svg.matchAll(/<rect [^>]*rx="2"[^>]*\/>/g)].map(([r]) => ({ x0: num(r, 'x'), y0: num(r, 'y'), x1: num(r, 'x') + num(r, 'width'), y1: num(r, 'y') + num(r, 'height') }))
  const points = [...svg.matchAll(/<circle [^>]*>/g)].map(([c]) => ({ x0: num(c, 'cx') - num(c, 'r'), y0: num(c, 'cy') - num(c, 'r'), x1: num(c, 'cx') + num(c, 'r'), y1: num(c, 'cy') + num(c, 'r') }))
  const segments = [...svg.matchAll(/<path d="([^"]+)" fill="none"/g)].flatMap(([, d]) => {
    const pts = [...d!.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const)
    return pts.slice(1).map((p, i) => [pts[i]![0], pts[i]![1], p[0], p[1]] as [number, number, number, number])
  })
  return { labels, points, segments }
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

function expectClear(svg: string, labels: number): void {
  const d = drawnOf(svg)
  expect(d.labels).toHaveLength(labels)
  const [, , width, height] = /viewBox="([\d. ]+)"/.exec(svg)![1]!.split(' ').map(Number)
  for (const [i, l] of d.labels.entries()) {
    expect(l.x0 >= 0 && l.y0 >= 0 && l.x1 <= width! && l.y1 <= height!, `label ${i} stands inside the picture`).toBe(true)
    for (const p of d.points) expect(overlaps(l, p), `label ${i} covers a point`).toBe(false)
    for (const s of d.segments) expect(crosses(s, l), `label ${i} covers a series`).toBe(false)
    for (const o of d.labels.slice(i + 1)) expect(overlaps(l, o), `label ${i} covers another label`).toBe(false)
  }
}

describe('a trend\'s dashed lines over its series', () => {
  // A series flat near one line and another rising under the second, with a version change between them.
  const days: DataSet = {
    columns: [{ id: 'day', title: 'Day' }, { id: 'read', title: 'Read' }, { id: 'score', title: 'Score' }, { id: 'version', title: 'Version' }],
    rows: [
      ['2026-03-14', 78, 50, 1], ['2026-03-15', 78.2, 50.5, 1], ['2026-03-16', 77.9, 51, 1], ['2026-03-17', 78, 52, 2],
      ['2026-03-18', 78.1, 52.6, 2], ['2026-03-19', 78, 53.4, 2], ['2026-03-20', 78.2, 54, 2],
    ],
    total: 7,
    truncated: false,
  }
  const layout = ['```chart', 'type: trend', 'data: days', 'x: day', 'y: [read, score]', 'max: 100', 'axes: full', 'ends: true', 'lines:', '  - { y: 80, label: Provisional below }', '  - { y: 70, label: Top five fixed }', '  - { changes: version, label: "Version {{ to }}" }', '```'].join('\n')
  const { layout: parsed, issues } = parseLayout(`---\ndata:\n  days: { tool: rubric_days }\n---\n${layout}`)
  const content = () => {
    expect(issues).toEqual([])
    return buildContent(parsed!, { days }, new Map(), null, head)
  }

  it('covers no series, no point, and no other label on the page, at its full and a narrow width', () => {
    for (const width of [undefined, 520]) {
      const page = drawEdition(content(), 'web', undefined, undefined, false, width)
      const svg = /<svg class="rp-chart"[\s\S]*?<\/svg>/.exec(page)![0]
      expectClear(svg, 3)
    }
  })

  it('covers no series, no point, and no other label in the mail\'s picture', () => {
    const pictures: string[] = []
    drawEdition(content(), 'email', undefined, undefined, false, undefined, (svg) => { pictures.push(svg); return 'cid:trend@orrery' })
    expect(pictures).toHaveLength(1)
    expectClear(pictures[0]!, 3)
  })
})
