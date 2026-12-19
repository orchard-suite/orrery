import { describe, expect, it } from 'vitest'
import { PRINT_PAGE_WIDTH, printZoom } from './print.ts'

describe('printZoom', () => {
  it('scales a part wider than the page down to fit it, and never a narrower one up', () => {
    expect(printZoom(PRINT_PAGE_WIDTH * 2)).toBe(0.5)
    expect(printZoom(908)).toBe(720 / 908)
    expect(printZoom(356)).toBe(1)
    expect(printZoom(PRINT_PAGE_WIDTH)).toBe(1)
  })
})
