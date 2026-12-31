import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ActionRunsResponse, ActionSchedule, AskersShown, ChangeSetSummary, ChangeSetsResponse, SchedulesResponse, WhoAmIResponse } from '../../shared/api.ts'
import { keys } from '../api.ts'
import { Desk } from './Desk.tsx'

const FACE = `photo:${'a'.repeat(64)}`
const asked: AskersShown = { people: { 'ada@example.org': { blueprint: 'person', key: 'ada', title: 'Ada Lovelace', icon: FACE } } }
const set: ChangeSetSummary = { id: 'c1', title: 'Two restarts', note: null, by: 'ada@example.org', byHand: true, through: null, ordered: false, open: false, retries: null, createdAt: '2026-01-05T15:00:00Z', decision: 'pending', decidedBy: null, decidedAt: null, decisionNote: null, size: 2, actions: [{ id: 'restart', title: 'Restart', runs: 2 }], counts: { awaiting: 2 }, done: false, endedAt: null, url: '/actions/sets/c1' }
const schedule = { id: 's1', title: 'Nightly restart', action: 'restart', owner: 'ada@example.org', byHand: true, state: 'awaiting', when: 'every day', createdAt: '2026-01-05T15:00:00Z' } as ActionSchedule

/** The desk of someone who decides, with no run waiting alone, so nothing but the lists given names who asked. */
function render(sets: ChangeSetsResponse, schedules: SchedulesResponse): string {
  const client = new QueryClient()
  client.setQueryData(keys.whoami, { identity: { kind: 'user', name: 'approver@example.com', admin: false, roles: [], permissions: ['actions.approve'] }, version: '0.0.0', telemetry: false, previews: [] } satisfies WhoAmIResponse)
  client.setQueryData(keys.actionRuns(new URLSearchParams({ state: 'awaiting', limit: '100', sets: 'apart' }).toString()), { runs: [], more: false } satisfies ActionRunsResponse)
  client.setQueryData(['change-sets', 'waiting=true'], sets)
  client.setQueryData(['schedules', 'awaiting'], schedules)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Desk)))
}

describe('what waits on the reader', () => {
  it('draws who asked for a change set by their name and picture', () => {
    const html = render({ sets: [set], ...asked }, { schedules: [] })
    expect(html).toContain('asked by Ada Lovelace')
    expect(html).toContain('a'.repeat(64))
  })

  it('draws who asked for a schedule by their name and picture', () => {
    const html = render({ sets: [] }, { schedules: [schedule], ...asked })
    expect(html).toContain('asked by Ada Lovelace')
    expect(html).toContain('a'.repeat(64))
  })
})
