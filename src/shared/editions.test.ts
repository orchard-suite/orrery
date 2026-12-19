import { describe, expect, it } from 'vitest'
import { byPeriod, inOrder, standing, standingOfPeriods } from './editions.ts'

const e = (number: number, period?: string, revision?: number, publishedAt = `2026-12-${String(number).padStart(2, '0')}T09:00:00Z`) => ({ number, publishedAt, ...(period ? { period, revision: revision ?? 1 } : {}) })

describe('the edition that stands for a report', () => {
  it('is the highest number where no edition covers a period', () => {
    expect(standing([e(1), e(3), e(2)])?.number).toBe(3)
    expect(inOrder([e(1), e(3), e(2)]).map((x) => x.number)).toEqual([3, 2, 1])
    expect(standing([])).toBeUndefined()
  })

  it('is the newest revision of the newest period, however late an older period was published', () => {
    // Week 50 first, then week 49, then week 48 for the first time: 48 takes the highest number.
    const editions = [e(1, '2026-W50'), e(2, '2026-W49'), e(3, '2026-W50', 2), e(4, '2026-W48')]
    expect(standing(editions)?.number).toBe(3)
    expect(inOrder(editions).map((x) => [x.period, x.number])).toEqual([['2026-W50', 3], ['2026-W50', 1], ['2026-W49', 2], ['2026-W48', 4]])
    expect([...standingOfPeriods(editions)].map(([p, x]) => [p, x.number])).toEqual([['2026-W50', 3], ['2026-W49', 2], ['2026-W48', 4]])
  })

  it('orders periods by where they lie, not by their text, and a quarter beside months by its start', () => {
    const editions = [e(1, '2026-12'), e(2, '2026-Q4'), e(3, '2026-11')]
    expect(inOrder(editions).map((x) => x.period)).toEqual(['2026-12', '2026-11', '2026-Q4'])
  })

  it('places an edition that covers no period where it was published, beside ones that do', () => {
    const editions = [e(1, '2026-11', 1, '2026-12-01T09:00:00Z'), e(2, undefined, undefined, '2026-12-10T09:00:00Z')]
    expect(standing(editions)?.number).toBe(2)
  })

  it('groups each period under the revision that stands, its older revisions under it', () => {
    const groups = byPeriod([e(1, '2026-03'), e(2, '2026-04'), e(3, '2026-03', 2), e(4, '2026-03', 3)])
    expect(groups.map((g) => [g.stands.number, g.older.map((x) => x.number)])).toEqual([[2, []], [4, [3, 1]]])
  })
})
