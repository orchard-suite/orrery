import { describe, expect, it } from 'vitest'
import { finishedQuery, timeline } from './desk.ts'

describe('the runs the desk asks for as finished', () => {
  it('are every ended state for everyone, grouped by origin in the reader’s zone', () => {
    const q = finishedQuery('everyone', 'user@example.com', 50, 'America/Chicago')
    expect(q.get('state')).toBe('succeeded,failed,unknown,declined,cancelled,returned')
    expect(q.get('group')).toBe('origin')
    expect(q.get('tz')).toBe('America/Chicago')
    expect(q.get('limit')).toBe('50')
    expect(q.has('by')).toBe(false)
  })

  it('are the reader’s own under Mine, and what failed or ended unknown under Failed', () => {
    expect(finishedQuery('mine', 'user@example.com', 50, 'UTC').get('by')).toBe('user@example.com')
    expect(finishedQuery('failed', 'user@example.com', 50, 'UTC').get('state')).toBe('failed,unknown')
  })
})

describe('the timeline of what finished', () => {
  const at = (iso: string) => ({ at: iso })

  it('lays lines under their day and hour, newest first', () => {
    // Two lines in the same hour, then one in an earlier hour, the newest given last.
    const top = new Date()
    top.setMinutes(30, 0, 0)
    const same = new Date(top.getTime() - 60_000)
    const earlier = new Date(top.getTime() - 2 * 3_600_000)
    const days = timeline([at(earlier.toISOString()), at(same.toISOString()), at(top.toISOString())])
    const hours = days.flatMap((d) => d.hours)
    expect(hours.flatMap((h) => h.lines.map((l) => l.at))).toEqual([top, same, earlier].map((d) => d.toISOString()))
    expect(hours[0]!.lines).toHaveLength(2)
    expect(hours.length).toBe(2)
  })

  it('starts a new day under its own heading', () => {
    const days = timeline([at('2026-01-05T15:00:00Z'), at('2026-01-03T15:00:00Z')])
    expect(days).toHaveLength(2)
    expect(days[0]!.day).not.toBe(days[1]!.day)
  })
})
