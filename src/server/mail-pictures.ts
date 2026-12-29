// A mail's pictures made into images it carries. The drawer paints each
// picture as SVG; here each becomes a PNG at twice the size the mail shows it,
// in the hub's own face, so it reads sharp on a fine screen and the same in
// every client. A mail sent through the desk carries them as attachments its
// HTML names by content id, which every client shows without asking to load
// anything; a page the hub serves itself writes them into their addresses.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { initWasm, Resvg } from '@resvg/resvg-wasm'
import type { MailPictures } from '../shared/report-draw.ts'

/** One picture a mail carries: its content id, its type, and its bytes. */
export interface MailPicture {
  id: string
  type: 'image/png'
  data: Buffer
}

/** The most pictures one mail carries, and the most bytes they hold together: what the desk takes. Past either, a picture is drawn as table cells. */
export const PICTURES_MAX = 64
export const PICTURE_BYTES_MAX = 1 << 20

/** How many pixels a picture holds for each one the mail shows it at. */
const DENSITY = 2

const FONTS = ['Geist-Regular.ttf', 'Geist-SemiBold.ttf'].map((f) => new Uint8Array(readFileSync(join(import.meta.dirname, 'fonts', f))))

let ready: Promise<void> | null = null

/** The rasterizer, started once. */
function started(): Promise<void> {
  ready ??= initWasm(readFileSync(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')))
  return ready
}

/** One picture as a PNG `w` pixels wide as shown, at `DENSITY`. */
function png(svg: string, w: number): Buffer {
  const drawn = new Resvg(svg, { fitTo: { mode: 'width', value: Math.round(w * DENSITY) }, font: { fontBuffers: FONTS, defaultFontFamily: 'Geist', loadSystemFonts: false } })
  const image = drawn.render()
  const bytes = Buffer.from(image.asPng())
  image.free()
  drawn.free()
  return bytes
}

/**
 * Where a drawing's pictures go, and the pictures it made. `cid` names each
 * by content id, for a mail that carries them; `data` writes each into its
 * address, for a page the hub serves. The same picture drawn twice is made
 * once. Past what one mail carries, a picture is refused and drawn as cells.
 */
export async function mailPictures(as: 'cid' | 'data'): Promise<{ add: MailPictures; pictures: MailPicture[] }> {
  await started()
  const pictures: MailPicture[] = []
  const made = new Map<string, string>()
  let bytes = 0
  const add: MailPictures = (svg, w) => {
    const hash = createHash('sha256').update(`${w}\n${svg}`).digest('hex').slice(0, 16)
    const known = made.get(hash)
    if (known) return known
    if (pictures.length >= PICTURES_MAX) return null
    const data = png(svg, w)
    if (bytes + data.length > PICTURE_BYTES_MAX) return null
    bytes += data.length
    const id = `p${pictures.length + 1}-${hash}@orrery`
    pictures.push({ id, type: 'image/png', data })
    const src = as === 'cid' ? `cid:${id}` : `data:image/png;base64,${data.toString('base64')}`
    made.set(hash, src)
    return src
  }
  return { add, pictures }
}
