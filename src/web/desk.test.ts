import { describe, expect, it } from 'vitest'
import type { ActionRun } from '../shared/model.ts'
import { finishedQuery, progressOf, tallyOf, timeline } from './desk.ts'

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

describe('how far a run under way is', () => {
  const now = Date.parse('2026-05-04T12:00:00Z')
  const ago = (s: number) => new Date(now - s * 1000).toISOString()
  const run = (r: Partial<ActionRun>) => ({ state: 'running' as const, steps: [], startedAt: ago(60), decidedAt: null, createdAt: ago(600), retryAt: null, attempt: 1, ...r })

  it('is its newest step and its time since it started against the usual', () => {
    const steps = [{ name: 'Initialize', at: ago(50) }, { name: 'Apply', at: ago(40), icon: 'terraform' }]
    expect(progressOf(run({ steps }), 240, now)).toMatchObject({ word: 'Apply', icon: 'terraform', waits: false, time: '1m of ~4m', share: 0.25, long: false })
  })

  it('guesses nothing where the hub does not know the usual', () => {
    expect(progressOf(run({}), null, now)).toMatchObject({ word: 'Running', time: '1m', share: null, long: false })
  })

  it('is long only well past the usual, since half of all runs pass it', () => {
    expect(progressOf(run({ startedAt: ago(220) }), 180, now)).toMatchObject({ share: 1, long: false })
    expect(progressOf(run({ startedAt: ago(360) }), 180, now)).toMatchObject({ share: 1, long: true, time: '6m of ~3m' })
    expect(progressOf(run({ startedAt: ago(20) }), 5, now).long).toBe(false)
  })

  it('says a run that has not started waits, from when it was approved, and when a later try is due', () => {
    expect(progressOf(run({ state: 'queued', startedAt: null, decidedAt: ago(40) }), 180, now)).toMatchObject({ word: 'Waiting its turn', waits: true, time: '40s', share: 0 })
    expect(progressOf(run({ state: 'queued', attempt: 2, retryAt: ago(-120) }), 180, now)).toMatchObject({ word: 'Will try again', waits: true, time: 'in 2m' })
  })

  it('counts many runs asked as one by what ended, and leaves what waits out of the bar', () => {
    expect(tallyOf({ queued: 27, running: 1, succeeded: 11, failed: 1 })).toEqual({
      ended: 12,
      total: 40,
      failed: 1,
      parts: [{ state: 'succeeded', share: 11 / 40 }, { state: 'failed', share: 1 / 40 }, { state: 'running', share: 1 / 40 }],
    })
  })
})
