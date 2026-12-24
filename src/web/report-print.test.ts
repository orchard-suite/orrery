// A report printed by a real browser, read back from the PDF it made: which
// page each part's heading, its note, and what it heads land on, and the text
// a reader copies or searches. The page is the hub's own styles over an
// edition drawn as the report page draws it, printed as a reader's browser
// prints it (Letter, the page's own size, backgrounds on), with the app around
// it and a notice open over it, as a reader who has not read what is new sees it.

import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { type Browser, chromium } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { drawEdition } from '../shared/report-draw.ts'
import { buildContent, type DataSet, parseLayout } from '../shared/report.ts'
import { printZoom } from './print.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** A browser to print with: the one `ORRERY_CHROME` names, Playwright's own where it is installed, else Chrome. */
async function launch(): Promise<Browser> {
  const named = process.env.ORRERY_CHROME
  if (named) return chromium.launch({ executablePath: named })
  if (existsSync(chromium.executablePath())) return chromium.launch()
  const cached = join(process.env.HOME ?? '', 'Library/Caches/ms-playwright')
  const mac = existsSync(cached) ? readdirSync(cached).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse().map((d) => join(cached, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).find(existsSync) : undefined
  if (mac) return chromium.launch({ executablePath: mac })
  return chromium.launch({ channel: 'chrome' })
}

const set = (columns: string[], rows: unknown[][]): DataSet => ({ columns: columns.map((id) => ({ id, title: id })), rows, total: rows.length, truncated: false })
const teams = ['Alder', 'Birch', 'Cedar', 'Daphne', 'Elm', 'Fir', 'Gorse', 'Hazel']
const data = {
  weeks: set(['week', 'rate', 'other'], Array.from({ length: 20 }, (_v, i) => [new Date(Date.UTC(2026, 5, 1 + i * 7)).toISOString().slice(0, 10), 60 + (i % 7) * 3, 50 + (i % 5) * 4])),
  teams: set(['team', 'planned', 'unplanned', 'w1', 'w2', 'w3', 'w4'], teams.map((t, i) => [t, 200 + i * 37, 40 + i * 11, 3 + i, 5, 4 + (i % 3), 6])),
  log: set(['request', 'team', 'hours'], Array.from({ length: 140 }, (_v, i) => [`Rq${String(i).padStart(3, '0')}`, teams[i % teams.length], 2 + (i % 9)])),
}

/** What each kind of part heads, its picture or its first rows titled by its marker, so the PDF's text says where it landed. */
const HEADS: Record<string, (m: string) => string> = {
  trend: (m) => `\`\`\`chart\ntype: trend\ntitle: ${m}\ndata: weeks\nx: week\ny: [rate, other]\naxes: full\nlines:\n  - { y: 75, label: Tg${m.slice(2)} 75% }\n  - { x: "2026-08-03", label: In${m.slice(2)} intake }\n\`\`\``,
  bars: (m) => `\`\`\`chart\ntype: bars\ntitle: ${m}\ndata: teams\nx: team\ny: [planned, unplanned]\n\`\`\``,
  columns: (m) => `\`\`\`chart\ntype: bars\ndirection: columns\ntitle: ${m}\ndata: teams\nx: team\ny: [planned]\nlines:\n  - { y: 300, label: Cl${m.slice(2)} 300 }\n\`\`\``,
  flow: (m) => `\`\`\`flow\ntitle: ${m}\nlinks:\n  - { data: teams, from: "All hours", to: team, value: planned }\n\`\`\``,
  stats: (m) => `\`\`\`stats\ntitle: ${m}\ndata: teams\nitems:\n  - { name: p${m.toLowerCase()}, title: Planned, of: sum, column: planned, spark: planned }\n  - { name: u${m.toLowerCase()}, title: Unplanned, of: sum, column: unplanned }\n\`\`\``,
  table: (m) => `\`\`\`table\ntitle: ${m}\ndata: teams\ncolumns: [team, planned, unplanned]\n\`\`\``,
  scorecard: (m) => `\`\`\`scorecard\ntitle: ${m}\ndata: teams\nlabel: team\ncolumns: [planned, unplanned]\ncells:\n  planned: { as: bar, max: 600 }\ntrend: { columns: [w1, w2, w3, w4], title: Last four weeks, as: line }\n\`\`\``,
}
const KINDS = Object.keys(HEADS)

/** A sentence of a part's closing prose, repeated to give each part its own length, so the parts' headings fall at many places on a page. */
const SAY = 'The crews held their hours to plan through the month and the share used rose again. '

/** Each part: a heading, a one-line note, what it heads, and closing prose of its own length. */
const PARTS = Array.from({ length: 28 }, (_v, i) => ({ n: String(i).padStart(2, '0'), kind: KINDS[i % KINDS.length]!, closing: (i * 7) % 11 }))

function layoutText(): string {
  const parts = PARTS.map((p) => `## Hd${p.n}\n\nNt${p.n} says what this part shows, in a line.\n\n${HEADS[p.kind]!(`Fx${p.n}`)}\n\nTl${p.n} ${SAY.repeat(p.closing)}`)
  const long = `## HdLong\n\nNtLong lists every request.\n\n\`\`\`table\ntitle: FxLong\ndata: log\ncolumns: [request, team, hours]\nlimit: 200\n\`\`\``
  return `---\ndata:\n  weeks: { query: w }\n  teams: { query: t }\n  log: { query: l }\n---\n# Crew fit\n\n${parts.join('\n\n')}\n\n${long}\n`
}

/** The width the report page's reading column stands at on a desk 1280 wide, which the print scales to the page. */
const COLUMN = 784

let browser: Browser
let dir: string
let css: string
let pages: string[]
/** How far down each page its words reach, as a share of the room inside its margins. */
let filled: number[]
/** What the open notice's layers and the report under it are, with print's styles on. */
let printed: { shown: string[]; dimmed: string[] }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orrery-print-'))
  const { build } = await import('vite')
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'silent', build: { outDir: join(dir, 'web'), emptyOutDir: true } })
  css = readdirSync(join(dir, 'web', 'assets')).find((f) => f.endsWith('.css'))!
  browser = await launch()
  const { layout, issues } = parseLayout(layoutText())
  expect(issues).toEqual([])
  const content = buildContent(layout!, data, new Map(), null, { title: 'Crew fit', number: 1, publishedAt: '2026-11-30T12:00:00Z' })
  const drawn = drawEdition(content, 'web', undefined, undefined, false, COLUMN)
  // The report as the app holds it, a notice it sets beside the page, and the release notice open over all of it as `Overlay` in Tour.tsx draws it.
  const report = `<div class="rr" data-print-fit style="--print-width:${COLUMN}px;--print-zoom:${printZoom(COLUMN)}"><div class="rr-grid"><div class="rr-doc" data-print-column style="width:${COLUMN}px"><div class="rr-drawn"><div>${drawn}</div></div></div></div></div>`
  const app = `<div id="root" inert><div><nav class="fixed top-0 left-0">Railwords</nav><div class="flex min-w-0 flex-col"><main id="main">${report}</main></div></div><div role="status" class="fixed right-4 bottom-4 z-40 rounded-md bg-ink-800 p-3">Toastwords saved</div></div>`
  const notice = `<div class="fixed inset-0 z-50"><div class="absolute inset-0 bg-ink-950/70" aria-hidden="true" data-dim></div><div role="dialog" aria-modal="true" class="absolute rounded-xl border border-ink-600 bg-ink-900 p-4 elevate-pop" style="top:120px;left:420px;width:420px"><h2>What’s new</h2><p>Noticewords about the release.</p></div></div>`
  const html = `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="web/assets/${css}"></head><body>${app}${notice}</body></html>`
  writeFileSync(join(dir, 'print.html'), html)
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await page.goto(pathToFileURL(join(dir, 'print.html')).href)
  await page.evaluate(() => document.fonts.ready)
  await page.emulateMedia({ media: 'print' })
  printed = await page.evaluate(() => {
    const report = document.querySelector('[data-print-fit]')!
    // Everything that is neither the report, inside it, nor holds it, and is drawn at all.
    const outside = [...document.body.querySelectorAll<HTMLElement>('*')].filter((el) => !report.contains(el) && !el.contains(report) && getComputedStyle(el).display !== 'none')
    // What would fade or tint the report: a see-through or filtered ancestor.
    const dimmed: string[] = []
    for (let el: Element | null = report; el; el = el.parentElement) { const s = getComputedStyle(el); if (s.opacity !== '1' || s.filter !== 'none') dimmed.push(el.tagName) }
    return { shown: outside.map((el) => el.outerHTML.slice(0, 60)), dimmed }
  })
  await page.emulateMedia({ media: null })
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
  writeFileSync(join(dir, 'print.pdf'), pdf)
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: false }).promise
  pages = []
  filled = []
  for (let i = 1; i <= doc.numPages; i++) {
    const one = await doc.getPage(i)
    const text = await one.getTextContent()
    pages.push(text.items.map((t) => ('str' in t ? t.str : '')).join(' ').replace(/\s+/g, ' '))
    // The PDF counts up from the foot in points; the half-inch margins hold the page's foot and nothing else.
    const height = one.view[3]!
    const margin = 36
    const lowest = Math.min(...text.items.flatMap((t) => ('transform' in t && t.transform[5] > margin ? [t.transform[5] as number] : [])))
    filled.push((height - margin - lowest) / (height - margin * 2))
  }
}, 120_000)

afterAll(async () => {
  await browser?.close()
  if (dir && !process.env.ORRERY_KEEP_PRINT) rmSync(dir, { recursive: true, force: true })
})

/** The pages a marker's words are printed on, first to last. */
const on = (marker: string): number[] => pages.flatMap((text, i) => (new RegExp(`\\b${marker}\\b`).test(text) ? [i + 1] : []))

describe('a printed report', () => {
  it('runs to several pages, so its parts fall at every place on a page', () => {
    expect(pages.length).toBeGreaterThan(6)
  })

  it("starts each part's heading, its note, and what it heads on one page", () => {
    const apart = PARTS.filter((p) => new Set([...on(`Hd${p.n}`), ...on(`Nt${p.n}`), on(`Fx${p.n}`)[0]]).size !== 1).map((p) => `${p.kind} Hd${p.n} on ${on(`Hd${p.n}`)}, Nt${p.n} on ${on(`Nt${p.n}`)}, Fx${p.n} on ${on(`Fx${p.n}`)}`)
    expect(apart).toEqual([])
  })

  it('leaves no page but the last under half full', () => {
    const thin = filled.slice(0, -1).flatMap((f, i) => (f < 0.5 ? [`page ${i + 1}: ${Math.round(f * 100)}%`] : []))
    expect(thin).toEqual([])
  })

  it('never cuts a chart in two', () => {
    const cut = PARTS.flatMap((p) => (p.kind === 'trend' ? [`Tg${p.n}`, `In${p.n}`] : p.kind === 'columns' ? [`Cl${p.n}`] : []).filter((label) => on(label).join() !== on(`Fx${p.n}`).join()).map((label) => `${label} on ${on(label)}, its chart's title on ${on(`Fx${p.n}`)}`))
    expect(cut).toEqual([])
  })

  it('prints the report alone, whatever is open over it, at full strength', () => {
    expect(printed).toEqual({ shown: [], dimmed: [] })
    const all = pages.join(' ')
    for (const words of ['Noticewords', 'What’s new', 'Toastwords', 'Railwords']) expect(all).not.toContain(words)
  })

  it('runs a table longer than a page on, its header on every page and its heading with its first rows', () => {
    const rows = Array.from({ length: 140 }, (_v, i) => `Rq${String(i).padStart(3, '0')}`)
    const spans = [...new Set(rows.flatMap(on))]
    expect(spans.length).toBeGreaterThan(1)
    expect(on('HdLong')).toEqual([on('Rq000')[0]])
    for (const page of spans) expect(pages[page - 1]).toMatch(/request team hours/)
  })

  it("holds each chart label once in the PDF's text, however it is drawn", () => {
    const all = pages.join(' ')
    const count = (words: string) => all.split(words).length - 1
    for (const p of PARTS) {
      if (p.kind === 'trend') expect([count(`Tg${p.n} 75%`), count(`In${p.n} intake`)]).toEqual([1, 1])
      if (p.kind === 'columns') expect(count(`Cl${p.n} 300`)).toBe(1)
    }
    expect(all).not.toMatch(/TTgg|IInn|CCll/)
  })
})

/** Charts whose axis reaches 2,000,000, as a real browser draws them on the page at a desk's width and a phone's, in each theme. */
describe("a chart's axis", () => {
  const big = set(['month', 'value'], ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((m, i) => [m, 400_000 + i * 300_000]))
  const charts = `---\ndata:\n  big: { query: b }\n---\n# Axis\n\n\`\`\`chart\ntype: trend\ntitle: Trend\ndata: big\nx: month\ny: value\naxes: full\n\`\`\`\n\n\`\`\`chart\ntype: bars\ndirection: columns\ntitle: Columns\ndata: big\nx: month\ny: [value]\n\`\`\`\n`

  it('keeps every value along it inside the drawing, 2,000,000 included', async () => {
    const { layout, issues } = parseLayout(charts)
    expect(issues).toEqual([])
    const content = buildContent(layout!, { big }, new Map(), null, { title: 'Axis', number: 1, publishedAt: '2026-11-30T12:00:00Z' })
    const outside: string[] = []
    const seen = new Set<string>()
    for (const [width, column] of [[1280, COLUMN], [390, 342]] as const) {
      for (const theme of ['dark', 'light']) {
        const drawn = drawEdition(content, 'web', undefined, undefined, false, column)
        const html = `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><link rel="stylesheet" href="web/assets/${css}"></head><body><div class="rr-drawn" style="width:${column}px">${drawn}</div></body></html>`
        writeFileSync(join(dir, 'axis.html'), html)
        const page = await browser.newPage({ viewport: { width, height: 900 } })
        await page.goto(pathToFileURL(join(dir, 'axis.html')).href)
        await page.evaluate(() => document.fonts.ready)
        const labels = await page.evaluate(() => [...document.querySelectorAll<SVGSVGElement>('svg.rp-chart')].flatMap((svg) => {
          const box = svg.getBoundingClientRect()
          return [...svg.querySelectorAll<SVGTextElement>('text.rp-axis')].map((t) => { const r = t.getBoundingClientRect(); return { words: t.textContent ?? '', left: r.left - box.left, right: box.right - r.right } })
        }))
        await page.close()
        for (const l of labels) {
          seen.add(l.words)
          if (l.left < 0 || l.right < 0) outside.push(`${l.words} at ${width} wide in ${theme}: ${l.left.toFixed(1)} left, ${l.right.toFixed(1)} right`)
        }
      }
    }
    expect(seen).toContain('2,000,000')
    expect(outside).toEqual([])
  })
})
