import { describe, expect, it } from 'vitest'
import { asked, closed, lastClosed, PERIOD_ASKED, parsePeriod, periodKindOf, periodOf, periodValues, periodWords, previousPeriod } from './period.ts'

const CHI = 'America/Chicago'

describe('a period', () => {
  it('names a month, a quarter, and an ISO week by its key, and nothing else', () => {
    expect(periodKindOf('2026-03')).toBe('month')
    expect(periodKindOf('2026-Q1')).toBe('quarter')
    expect(periodKindOf('2026-W10')).toBe('week')
    expect(periodKindOf('2026-3')).toBeNull()
    expect(parsePeriod('2026-13', 'UTC')).toBeNull()
    expect(parsePeriod('2026-W54', 'UTC')).toBeNull()
    expect(parsePeriod('2026-W53', 'UTC')).not.toBeNull()
    expect(parsePeriod('2025-W53', 'UTC')).toBeNull()
  })

  it('starts and ends at midnight on its zone clock, across a clock change', () => {
    const march = parsePeriod('2026-03', CHI)!
    expect(march.start.toISOString()).toBe('2026-03-01T06:00:00.000Z')
    // Daylight saving began on March 8th, so April starts an hour earlier in UTC.
    expect(march.end.toISOString()).toBe('2026-04-01T05:00:00.000Z')
    const december = parsePeriod('2026-12', 'UTC')!
    expect(december.end.toISOString()).toBe('2027-01-01T00:00:00.000Z')
    const q4 = parsePeriod('2026-Q4', 'Asia/Tokyo')!
    expect(q4.start.toISOString()).toBe('2026-09-30T15:00:00.000Z')
    expect(q4.end.toISOString()).toBe('2026-12-31T15:00:00.000Z')
  })

  it('reads a day by its date, midnight to midnight on its zone clock, the day a clock changes included', () => {
    expect(periodKindOf('2026-12-05')).toBe('day')
    expect(parsePeriod('2026-02-30', 'UTC')).toBeNull()
    const day = parsePeriod('2026-12-05', CHI)!
    expect([day.start.toISOString(), day.end.toISOString()]).toEqual(['2026-12-05T06:00:00.000Z', '2026-12-06T06:00:00.000Z'])
    // Daylight saving began on March 8th: that day is 23 hours long.
    const short = parsePeriod('2026-03-08', CHI)!
    expect(short.end.getTime() - short.start.getTime()).toBe(23 * 3_600_000)
    // Just after midnight UTC on December 6th is still December 5th in Chicago: the day before it is the 4th.
    expect(periodOf('day', new Date('2026-12-06T02:00:00Z'), CHI).key).toBe('2026-12-05')
    expect(lastClosed('day', new Date('2026-12-06T13:00:00Z'), CHI).key).toBe('2026-12-05')
    expect(previousPeriod(parsePeriod('2026-01-01', CHI)!, CHI).key).toBe('2025-12-31')
    expect(periodWords('2026-12-05')).toBe('December 5, 2026')
  })

  it('reads ISO weeks Monday first, a week of the year before included', () => {
    const w1 = parsePeriod('2026-W01', 'UTC')!
    expect(w1.start.toISOString()).toBe('2025-12-29T00:00:00.000Z')
    expect(w1.end.toISOString()).toBe('2026-01-05T00:00:00.000Z')
    expect(periodOf('week', new Date('2027-01-01T12:00:00Z'), 'UTC').key).toBe('2026-W53')
    expect(periodOf('week', new Date('2026-03-04T12:00:00Z'), 'UTC').key).toBe('2026-W10')
  })

  it('finds the period a moment falls in on the zone clock, the one before, and the last closed', () => {
    // Just after midnight UTC on April 1st is still March 31st in Chicago.
    const at = new Date('2026-04-01T02:00:00Z')
    expect(periodOf('month', at, CHI).key).toBe('2026-03')
    expect(periodOf('month', at, 'UTC').key).toBe('2026-04')
    expect(lastClosed('month', at, CHI).key).toBe('2026-02')
    expect(lastClosed('quarter', new Date('2026-04-15T12:00:00Z'), CHI).key).toBe('2026-Q1')
    expect(previousPeriod(parsePeriod('2026-01', CHI)!, CHI).key).toBe('2025-12')
    expect(previousPeriod(parsePeriod('2026-W01', CHI)!, CHI).key).toBe('2025-W52')
    expect(closed(parsePeriod('2026-03', CHI)!, at)).toBe(false)
    expect(closed(parsePeriod('2026-02', CHI)!, at)).toBe(true)
  })

  it('says itself in words, and fills the names a query uses', () => {
    expect(periodWords('2026-03')).toBe('March 2026')
    expect(periodWords('2026-Q1')).toBe('Q1 2026')
    expect(periodWords('2026-W10')).toBe('Week 10 of 2026')
    expect(periodValues(parsePeriod('2026-03', 'UTC')!)).toEqual({ '@period': '2026-03', '@periodStart': '2026-03-01T00:00:00.000Z', '@periodEnd': '2026-04-01T00:00:00.000Z' })
  })

  it('reads what a report\'s run asks for on the clock of the moment it was asked', () => {
    // A Monday morning in Chicago that is still Sunday night nowhere, and a Sunday night that is Monday in UTC.
    const monday = new Date('2026-12-14T13:00:00Z')
    expect((asked('current', 'month', monday, CHI) as { key: string }).key).toBe('2026-12')
    expect((asked(' current ', 'week', monday, CHI) as { key: string }).key).toBe('2026-W51')
    expect((asked('', 'month', monday, CHI) as { key: string }).key).toBe('2026-11')
    expect((asked('2026-03', 'month', monday, CHI) as { key: string }).key).toBe('2026-03')
    const lateLastDay = new Date('2027-01-01T03:00:00Z')
    expect((asked('current', 'month', lateLastDay, CHI) as { key: string }).key).toBe('2026-12')
    expect((asked('current', 'month', lateLastDay, 'UTC') as { key: string }).key).toBe('2027-01')
    expect(asked('', null, monday, CHI)).toBeNull()
    expect(asked('current', null, monday, CHI)).toContain('covers no kind of period')
    expect(asked('2026-13', 'month', monday, CHI)).toContain('names no period')
    expect(PERIOD_ASKED.test('current')).toBe(true)
    expect(PERIOD_ASKED.test('2026-W10')).toBe(true)
    expect(PERIOD_ASKED.test('currently')).toBe(false)
    expect(PERIOD_ASKED.test('last')).toBe(false)
  })
})
