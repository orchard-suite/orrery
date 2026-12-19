// What the page does as it prints. A page that marks a part `data-print-fit`
// prints that part alone: whatever stands outside it, open or not, is out of
// the print (`styles.css`), and printing closes nothing and marks nothing read.
// Paper is light, so every page prints in
// the light palette whatever the screen shows, and puts the screen's theme
// back once the print is done. That part prints at the
// width it stands at on the screen, that of its `data-print-column` where it
// names one, scaled to fit the page: what was drawn for the reader's column
// (a chart, a table's widths) prints as it was drawn, never laid out again.

/** The width a Letter page leaves inside half-inch margins, in CSS pixels. */
export const PRINT_PAGE_WIDTH = 720

/** How much a part drawn at a width is scaled to fit the page: never up, so a narrow column prints at its own size. */
export function printZoom(width: number): number {
  return width > PRINT_PAGE_WIDTH ? PRINT_PAGE_WIDTH / width : 1
}

let shown: string | undefined

function before(): void {
  const root = document.documentElement
  shown = root.dataset.theme
  for (const el of document.querySelectorAll<HTMLElement>('[data-print-fit]')) {
    const width = (el.querySelector<HTMLElement>('[data-print-column]') ?? el).getBoundingClientRect().width
    if (!width) continue
    el.style.setProperty('--print-width', `${Math.round(width)}px`)
    el.style.setProperty('--print-zoom', String(printZoom(width)))
  }
  root.dataset.theme = 'light'
}

function after(): void {
  const root = document.documentElement
  if (shown === undefined) delete root.dataset.theme
  else root.dataset.theme = shown
  for (const el of document.querySelectorAll<HTMLElement>('[data-print-fit]')) {
    el.style.removeProperty('--print-width')
    el.style.removeProperty('--print-zoom')
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeprint', before)
  window.addEventListener('afterprint', after)
}
