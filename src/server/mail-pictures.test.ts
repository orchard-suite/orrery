import { describe, expect, it } from 'vitest'
import { mailPictures, PICTURES_MAX } from './mail-pictures.ts'

const svg = (words: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40" viewBox="0 0 100 40" font-family="Geist"><rect width="100" height="40" fill="#ffffff"/><text x="4" y="24" font-size="11" font-weight="600">${words}</text></svg>`
const size = (png: Buffer) => ({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) })

describe('a mail\'s pictures', () => {
  it('makes each a PNG at twice the size the mail shows it, named by content id, the same picture once', async () => {
    const { add, pictures } = await mailPictures('cid')
    const first = add(svg('Score 45 → 47'), 100, 40)
    expect(first).toMatch(/^cid:p1-[0-9a-f]{16}@orrery$/)
    expect(add(svg('Score 45 → 47'), 100, 40)).toBe(first)
    expect(pictures).toHaveLength(1)
    const [p] = pictures
    expect(p!.type).toBe('image/png')
    expect(p!.data.subarray(1, 4).toString()).toBe('PNG')
    expect(size(p!.data)).toEqual({ w: 200, h: 80 })
    expect(`cid:${p!.id}`).toBe(first)
  })

  it('writes each into its address for a page the hub serves', async () => {
    const { add } = await mailPictures('data')
    expect(add(svg('Read 77'), 100, 40)).toMatch(/^data:image\/png;base64,iVBOR/)
  })

  it('carries no more than one mail holds: past that, the drawer draws table cells', async () => {
    const { add, pictures } = await mailPictures('cid')
    for (let i = 0; i < PICTURES_MAX; i++) expect(add(svg(String(i)), 20, 10)).not.toBeNull()
    expect(add(svg('one more'), 20, 10)).toBeNull()
    expect(pictures).toHaveLength(PICTURES_MAX)
  })
})
