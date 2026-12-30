import { describe, expect, it } from 'vitest'
import type { ActionRun } from '../shared/model.ts'
import { alike, changes, endedWords, finishedQuery, folded, foldWords, progressOf, tallyOf, timeline, whyEnded } from './desk.ts'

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

  it('come by when each ended, and under Changes are only what changed something', () => {
    expect(finishedQuery('everyone', 'user@example.com', 50, 'UTC').get('order')).toBe('ended')
    expect(finishedQuery('everyone', 'user@example.com', 50, 'UTC').has('changed')).toBe(false)
    const q = finishedQuery('changes', 'user@example.com', 50, 'UTC')
    expect(q.get('changed')).toBe('true')
    expect(q.get('state')).toBe('succeeded,failed,unknown')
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

describe('the lines of what finished', () => {
  let next = 0
  const run = (r: Partial<ActionRun>) => ({ id: String(++next), action: 'deploy', state: 'succeeded', steps: [], summary: null, label: null, note: null, startedAt: '2026-01-05T15:00:00Z', finishedAt: '2026-01-05T15:04:00Z', ...r }) as ActionRun
  const line = (r: ActionRun) => ({ kind: 'run' as const, run: r })
  const step = (name: string) => [{ name, at: '2026-01-05T15:01:00Z' }]
  const on = (r: ActionRun) => r.label

  it('fold three or more runs of one action, where the newest stood', () => {
    const [a, b, c, d] = [run({}), run({ action: 'sync' }), run({}), run({})]
    const lines = folded([a, b, c, d].map(line), (l) => l.run)
    expect(lines).toEqual([{ action: 'deploy', runs: [a, c, d] }, line(b!)])
    expect(folded([a, c].map(line), (l) => l.run)).toHaveLength(2)
  })

  it('never fold a run that changed something', () => {
    const plan = { counts: [['made', 1]] } as ActionRun['plan']
    expect(changes(run({ plan }))).toBe(true)
    expect(changes(run({ plan: { counts: [] } as ActionRun['plan'] }))).toBe(false)
    expect(folded([1, 2, 3, 4].map(() => line(run({ plan }))), (l) => l.run)).toHaveLength(4)
  })

  it('say how each ended, how long it took, and the step it broke on', () => {
    expect(endedWords(run({}))).toMatch(/^Done in 4m/)
    expect(endedWords(run({ state: 'cancelled' }))).toBe('Cancelled')
    expect(endedWords(run({ startedAt: null }))).toBe('Done')
    expect(whyEnded(run({ state: 'failed', steps: step('Migrate'), summary: 'x' }))).toBe('Migrate failed')
    expect(whyEnded(run({ state: 'failed', summary: 'No room.\nmore' }))).toBe('No room.')
    expect(whyEnded(run({}))).toBeNull()
  })

  it('join failures alike, and only those', () => {
    const [a, b, c] = [run({ state: 'failed', label: 'web', steps: step('Migrate') }), run({ state: 'failed', label: 'web', steps: step('Migrate') }), run({ state: 'failed', label: 'api', steps: step('Migrate') })]
    expect(alike([a!, b!, c!], on)).toEqual([[a, b], [c]])
  })

  it('sum a fold up: what broke, on what, and whether it worked later', () => {
    const later = { run: '9', at: '2026-01-05T16:00:00Z' }
    const good = run({ label: 'docs' })
    const web = run({ state: 'failed', label: 'web', workedLater: later })
    expect(foldWords([good, web], on)).toEqual({ word: '1 of 2 done', broken: 1, names: 'web', later: 'It worked later', settled: true })
    expect(foldWords([web, web, run({ state: 'failed', label: 'api' })], on)).toMatchObject({ broken: 3, names: 'web, api', later: '2 of 3 worked later', settled: false })
    expect(foldWords([1, 2, 3, 4, 5].map((n) => run({ label: `app${n}` })), on)).toMatchObject({ word: '5 done', names: 'app1, app2, app3 and 2 more', later: null, settled: true })
  })
})
