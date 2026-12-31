import { describe, expect, it } from 'vitest'
import { layoutsBelow, pageWidth, RAIL, railRoom } from './sprout.ts'

const beside = (window: number, panel: number) => ({ panel, left: window - panel, crowded: false })

describe('the room a page has beside Sprout', () => {
  it('changes nothing about a page while the panel is shut', () => {
    for (const width of [1100, 1300, 1440, 1700]) {
      const room = beside(width, 0)
      expect(railRoom(false, room)).toBe(RAIL.open)
      expect(pageWidth(RAIL.open, room)).toBe(width)
      expect(pageWidth(RAIL.folded, room)).toBe(width)
    }
  })

  it('lays the page out as the window that would give it this much with the rail open', () => {
    const room = beside(1440, 400)
    expect(pageWidth(railRoom(true, room), room)).toBe(1440 - 400 - RAIL.folded + RAIL.open)
    expect(layoutsBelow(pageWidth(RAIL.folded, room))).toEqual(['strip', '2xl'])
  })

  it('opens the rail over the page where the page would be left too little', () => {
    expect(railRoom(false, beside(1700, 400))).toBe(RAIL.open)
    expect(railRoom(false, beside(1200, 400))).toBe(RAIL.folded)
  })
})
