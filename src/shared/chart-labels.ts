// Where a chart's dashed lines put their words: a place along the line, on
// either side of it, that covers no series, no point, and no other words.
// Where the plot holds no such place, the words stand above the plot, in a
// band of rows the chart makes room for. Pure geometry, in the picture's
// units, so the page and the mail place every label the same way.

/** A box in the picture's units: left, top, right, bottom. */
export interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** What a label may not cover: the lines drawn, as segments, and the marks, as boxes. */
export interface Marks {
  segments: readonly (readonly [number, number, number, number])[]
  boxes: readonly Box[]
}

/** The plot a label stands inside, and how wide the whole picture is, which a label above the plot stays within. */
export interface Plot {
  left: number
  right: number
  top: number
  bottom: number
  width: number
}

/** One dashed line's words to place: across at a height, or upright at a point, and how wide its words stand; above the plot, a line across says its value too, so `outside` is how wide they stand there. */
export type LabelAsk = { across: number; width: number; outside: number } | { upright: number; width: number; late: boolean }

/** Where a label's words stand: their baseline's start or end, inside the plot, or in the band above it, by row. */
export type LabelPlace = { x: number; y: number; anchor: 'start' | 'end'; inside: true } | { x: number; row: number; anchor: 'start' | 'end'; inside: false }

/** How tall a label stands, and how far its ground reaches above and below its baseline. */
export const LABEL_ABOVE = 10
export const LABEL_BELOW = 3
/** One row of the band above a plot. */
export const LABEL_ROW = 14
/** The baseline of a band's row, from the picture's top. */
export function bandBaseline(row: number): number {
  return LABEL_ABOVE + 1 + row * LABEL_ROW
}
/** The room kept between a label and anything it stands beside. */
const CLEAR = 2
/** How far a label moves along its line between one place it tries and the next. */
const STEP = 6

/** The box a label's ground covers, its words starting or ending at x on the baseline y. */
export function labelBox(x: number, y: number, width: number, anchor: 'start' | 'end'): Box {
  const x0 = anchor === 'end' ? x - width + 2 : x - 2
  return { x0, y0: y - LABEL_ABOVE, x1: x0 + width, y1: y + LABEL_BELOW }
}

function meets(a: Box, b: Box, gap: number): boolean {
  return a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap
}

/** Whether the segment from (x1, y1) to (x2, y2) passes through the box, by clipping it to the box's edges. */
export function crosses([x1, y1, x2, y2]: readonly [number, number, number, number], b: Box): boolean {
  let lo = 0
  let hi = 1
  const dx = x2 - x1
  const dy = y2 - y1
  for (const [p, q] of [[-dx, x1 - b.x0], [dx, b.x1 - x1], [-dy, y1 - b.y0], [dy, b.y1 - y1]] as const) {
    if (p === 0) {
      if (q < 0) return false
      continue
    }
    const t = q / p
    if (p < 0) lo = Math.max(lo, t)
    else hi = Math.min(hi, t)
    if (lo > hi) return false
  }
  return true
}

/** The places a label tries, in the order it prefers them. */
function tries(ask: LabelAsk, plot: Plot): { x: number; y: number; anchor: 'start' | 'end' }[] {
  const out: { x: number; y: number; anchor: 'start' | 'end' }[] = []
  if ('across' in ask) {
    // At the right end first, just above the line and then just below it, then step by step toward the left.
    for (let x = plot.right - 2; x - ask.width + 2 >= plot.left; x -= STEP) {
      out.push({ x, y: ask.across - 4, anchor: 'end' })
      out.push({ x, y: ask.across + LABEL_ABOVE + 3, anchor: 'end' })
    }
    return out
  }
  // At the top first, on the side with room (the left near the right edge), then the other side, then a row lower each time.
  const sides: ('start' | 'end')[] = ask.late ? ['end', 'start'] : ['start', 'end']
  for (let y = plot.top + LABEL_ABOVE; y + LABEL_BELOW <= plot.bottom; y += STEP) for (const anchor of sides) out.push({ x: anchor === 'end' ? ask.upright - 4 : ask.upright + 4, y, anchor })
  return out
}

/**
 * Places every label in turn, each where it covers nothing drawn and no label
 * placed before it. A label with no such place stands in the band above the
 * plot: across lines' words at the right, upright lines' words over their
 * line, each in the first row where it meets no other there.
 */
export function placeLabels(asks: readonly LabelAsk[], plot: Plot, marks: Marks): { places: LabelPlace[]; rows: number } {
  const taken: Box[] = []
  const free = (b: Box) =>
    b.x0 >= plot.left - CLEAR && b.x1 <= plot.right + CLEAR && b.y0 >= plot.top - CLEAR && b.y1 <= plot.bottom &&
    !marks.boxes.some((m) => meets(b, m, CLEAR)) &&
    !taken.some((t) => meets(b, t, CLEAR)) &&
    !marks.segments.some((s) => crosses(s, { x0: b.x0 - CLEAR, y0: b.y0 - CLEAR, x1: b.x1 + CLEAR, y1: b.y1 + CLEAR }))
  const band: { from: number; to: number; row: number }[] = []
  const places = asks.map((ask): LabelPlace => {
    for (const t of tries(ask, plot)) {
      const box = labelBox(t.x, t.y, ask.width, t.anchor)
      if (!free(box)) continue
      taken.push(box)
      return { ...t, inside: true }
    }
    const [wanted, anchor]: [number, 'start' | 'end'] = 'across' in ask ? [plot.right - 2, 'end'] : ask.late ? [ask.upright - 4, 'end'] : [ask.upright + 4, 'start']
    const box = labelBox(wanted, 0, 'across' in ask ? ask.outside : ask.width, anchor)
    // Moved in from an edge of the picture it would run past.
    const shift = box.x1 > plot.width - CLEAR ? plot.width - CLEAR - box.x1 : box.x0 < CLEAR ? CLEAR - box.x0 : 0
    const [x, from, to] = [wanted + shift, box.x0 + shift, box.x1 + shift]
    let row = 0
    while (band.some((p) => p.row === row && p.from < to + CLEAR && from < p.to + CLEAR)) row++
    band.push({ from, to, row })
    return { x, row, anchor, inside: false }
  })
  return { places, rows: band.length ? Math.max(...band.map((p) => p.row)) + 1 : 0 }
}
