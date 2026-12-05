import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionRunsResponse } from '../shared/api.ts'
import type { ActionRun } from '../shared/model.ts'
import { call, CallError, decidable, keepRun, keys, markStale, RUN_LISTS_MS, runMoves, single, UNANSWERED } from './api.ts'

/** A client and the queries the Self-service page holds open, each counting how often the hub was asked for it. */
function selfService() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: false } } })
  client.mount()
  const asked = new Map<string, number>()
  const stops: (() => void)[] = []
  const watch = (name: string, queryKey: readonly unknown[]) => {
    asked.set(name, 0)
    const observer = new QueryObserver(client, { queryKey, queryFn: async () => (asked.set(name, asked.get(name)! + 1), { runs: [], more: false }) })
    stops.push(observer.subscribe(() => {}))
  }
  watch('actions', keys.actions)
  watch('awaiting', keys.actionRuns('state=awaiting&limit=100&sets=apart'))
  watch('own', keys.actionRuns('limit=50&by=me&scheduled=false'))
  watch('sets', ['change-sets', 'waiting=true'])
  watch('run', keys.actionRun('r1'))
  return { client, asked: (name: string) => asked.get(name)!, stop: () => (stops.forEach((s) => s()), client.unmount()) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('a run that moves while the Self-service page is open', () => {
  it('reads only its own page again while it only adds lines to its log', async () => {
    const page = selfService()
    await vi.advanceTimersByTimeAsync(0)
    const moves = runMoves(page.client)
    // A job that prints a line a second, for a minute.
    for (let s = 0; s < 60; s++) {
      moves.moved({ id: 'r1', log: true })
      await vi.advanceTimersByTimeAsync(1_000)
    }
    for (const list of ['actions', 'awaiting', 'own', 'sets']) expect(page.asked(list)).toBe(1)
    expect(page.asked('run')).toBe(61)
    moves.stop()
    page.stop()
  })

  it('reads the lists again at most once each few seconds, however often it moves', async () => {
    const page = selfService()
    await vi.advanceTimersByTimeAsync(0)
    const moves = runMoves(page.client)
    // A run whose summary moves every second, for a minute: the lists are read once at once, then once each wait.
    for (let s = 0; s < 60; s++) {
      moves.moved({ id: 'r1' })
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await vi.advanceTimersByTimeAsync(RUN_LISTS_MS)
    const most = 1 + Math.ceil(60_000 / RUN_LISTS_MS) + 1
    for (const list of ['actions', 'awaiting', 'own', 'sets']) {
      expect(page.asked(list)).toBeGreaterThan(1)
      expect(page.asked(list)).toBeLessThanOrEqual(most)
    }
    moves.stop()
    page.stop()
  })
})

describe('a read slower than the marks that ask for it', () => {
  it('lands, and what moved meanwhile is read once more after it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.mount()
    let asked = 0
    // Each answer takes two seconds to arrive, as on a weak phone network, and names the read that asked for it.
    const observer = new QueryObserver(client, { queryKey: ['action-runs', 'awaiting'], queryFn: () => new Promise<number>((resolve) => { const n = ++asked; setTimeout(() => resolve(n), 2_000) }) })
    const stop = observer.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(2_000)
    expect(observer.getCurrentResult().data).toBe(1)
    // The hub says something moved once a second, for ten seconds.
    for (let s = 0; s < 10; s++) {
      void markStale(client, { queryKey: ['action-runs'] })
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await vi.advanceTimersByTimeAsync(4_000)
    // Every read landed: none was thrown away for a newer one, and one at most was under way at a time.
    expect(observer.getCurrentResult().data).toBe(asked)
    expect(asked).toBeLessThanOrEqual(1 + 10 / 2 + 1)
    expect(asked).toBeGreaterThan(2)
    stop()
    client.unmount()
  })
})

const waiting = (id: string): ActionRun => ({ id, action: 'deploy', state: 'awaiting', canDecide: true, by: 'asker@example.com', createdAt: '2026-12-05T10:00:00Z' }) as ActionRun

describe('a run the reader approves', () => {
  it('leaves what waits for them at once, before the lists are read again', () => {
    const client = new QueryClient()
    const key = keys.actionRuns('state=awaiting&limit=100&sets=apart')
    client.setQueryData<ActionRunsResponse>(key, { runs: [waiting('r1'), waiting('r2')], more: false })
    // The hub's answer may still say the reader decides it: what leaves the list is that it no longer waits.
    keepRun(client, { ...waiting('r1'), state: 'queued' })
    expect(client.getQueryData<ActionRunsResponse>(key)!.runs.filter(decidable).map((r) => r.id)).toEqual(['r2'])
    expect(client.getQueryData<ActionRun>(keys.actionRun('r1'))!.state).toBe('queued')
  })

  it('is asked for once, however quickly Approve is tapped again', async () => {
    vi.useRealTimers()
    const client = new QueryClient()
    let posted = 0
    const observer = new MutationObserver(client, { mutationFn: async () => ++posted })
    const held = { current: false }
    const approve = single(held, () => void observer.mutate())
    // Two taps before the page redraws the button as busy.
    approve()
    approve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(posted).toBe(1)
    // Once it settles the button is let go, and a new tap asks again.
    held.current = false
    approve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(posted).toBe(2)
  })
})

describe('a call that never got an answer', () => {
  it('says so in words a person reads, not the browser\'s "Load failed"', async () => {
    vi.useRealTimers()
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Load failed')))
    try {
      const failed = await call('/v1/action-runs/r1/approve', { method: 'POST' }).catch((error: unknown) => error)
      expect(failed).toBeInstanceOf(CallError)
      expect((failed as CallError).message).toBe(UNANSWERED)
      expect((failed as CallError).status).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
