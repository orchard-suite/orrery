import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import type { WhoAmIResponse } from '../../shared/api.ts'
import { EMBED, type ToEmbed } from '../../shared/embed.ts'
import type { ActionView } from '../../shared/model.ts'
import { keys } from '../api.ts'
import { ActionForm } from '../components/ActionForm.tsx'
import { handSignIn, signInApart } from '../session.ts'
import { bridgeTo } from './bridge.ts'
import { readFirst, standingWord, whoCan } from './EmbedRun.tsx'

const VANTAGE = 'https://vantage.example.org/'

/** A window in a frame, with what it posted to the page around it. */
function framed() {
  const sent: { message: unknown; to: string }[] = []
  const parent = { postMessage: (message: unknown, to: string) => void sent.push({ message, to }) }
  const here = Object.assign(new EventTarget(), { parent })
  const arrive = (data: unknown, origin: string, source: unknown = parent) => void here.dispatchEvent(Object.assign(new Event('message'), { data, origin, source }))
  return { window: here as unknown as Window, sent, arrive }
}

describe('the talk with the page around', () => {
  it('goes to Vantage alone, so no other page that held the frame could read what a form holds', () => {
    const f = framed()
    bridgeTo(VANTAGE, f.window).say({ type: 'holds', entity: null, inputs: { first: 'Ada' }, missing: [], wrong: [] })
    expect(f.sent).toEqual([{ message: { from: EMBED, type: 'holds', entity: null, inputs: { first: 'Ada' }, missing: [], wrong: [] }, to: 'https://vantage.example.org' }])
  })

  it('hears Vantage alone, and only the page that holds the frame', () => {
    const f = framed()
    const heard: ToEmbed[] = []
    const quiet = bridgeTo(VANTAGE, f.window).hear((m) => heard.push(m))
    const fill = { from: EMBED, type: 'fill', inputs: { first: 'Ada' } }
    f.arrive(fill, 'https://elsewhere.example')
    f.arrive(fill, 'https://vantage.example.org', {})
    expect(heard).toEqual([])
    f.arrive(fill, 'https://vantage.example.org')
    expect(heard).toEqual([{ type: 'fill', inputs: { first: 'Ada' } }])
    quiet()
    f.arrive(fill, 'https://vantage.example.org')
    expect(heard).toHaveLength(1)
  })
})

describe('a sign-in that ends inside a card', () => {
  afterEach(() => signInApart(null))

  it('opens apart and comes back to the page that says so, since the sign-in page refuses a frame', () => {
    const opened: string[] = []
    expect(handSignIn()).toBe(false)
    signInApart((href) => opened.push(href))
    expect(handSignIn()).toBe(true)
    expect(handSignIn('/oauth2/start')).toBe(true)
    expect(handSignIn('https://elsewhere.example/start')).toBe(true)
    expect(opened).toEqual(['/embed/signed-in', '/oauth2/start?rd=%2Fembed%2Fsigned-in', '/embed/signed-in'])
  })
})

const action: Omit<ActionView, 'iconShown' | 'stats'> = { id: 'new_employee', title: 'New employee', inputs: { first: { type: 'string', title: 'First name', required: true }, notes: { type: 'text', title: 'Notes' } }, backend: { type: 'webhook', url: 'https://hooks.example.com/run' }, origin: { kind: 'ui' }, updatedAt: '2026-01-05T15:00:00Z', canRun: true, lastRun: null }

function form(more: Partial<ActionView>, layout: 'chat' | 'page' = 'chat'): string {
  const client = new QueryClient()
  client.setQueryData(keys.whoami, { identity: { kind: 'user', name: 'user@example.com', admin: false, roles: [], permissions: [] }, version: '0.0.0', telemetry: false } satisfies WhoAmIResponse)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ActionForm, { action: { ...action, ...more }, layout, start: { inputs: { first: 'Ada' } }, onCancel: () => {} })))
}
const buttons = (html: string) => [...html.matchAll(/<button\b.*?<\/button>/gs)].map((m) => m[0].replace(/<[^>]*>/g, '').trim())

describe('the form in a chat', () => {
  it('is sent, put off, or discarded, and one that only waits for a yes is sent with no second look', () => {
    expect(buttons(form({}))).toEqual(['Submit', 'Run later…', 'Discard'])
    expect(buttons(form({ approval: true }))).toEqual(['Submit', 'Run later…', 'Discard'])
    expect(buttons(form({ approval: true }, 'page'))[0]).toBe('Review')
  })

  it('keeps the second look of an action that asks for one', () => {
    expect(buttons(form({ confirm: true }))[0]).toBe('Review')
  })

  it('starts from what it was given', () => {
    expect(form({})).toContain('value="Ada"')
  })
})

describe('a run in a chat', () => {
  it('says how it stands', () => {
    const at = (state: 'awaiting' | 'queued' | 'succeeded' | 'cancelled', more = {}) => standingWord({ state, retryAt: null, ...more })
    expect(at('awaiting')).toBe('Waiting for approval')
    expect(at('queued')).toBe('Starting')
    expect(at('queued', { readyAt: '2026-01-05T15:00:00Z' })).toBe('Ready to start')
    expect(at('queued', { startAt: '2026-01-05T15:00:00Z', retryAt: '2026-01-05T15:00:00Z' })).toMatch(/^Starts /)
    expect(at('succeeded')).toBe('Done')
    expect(at('cancelled')).toBe('Withdrawn')
  })

  it('says who can approve it', () => {
    const four = [{ values: ['a@example.com', 'b@example.com', 'c@example.com'] }, { values: ['d@example.com', 'a@example.com'] }]
    expect(whoCan({}, { approvers: four }, true)).toBe('Any one of the four people named')
    expect(whoCan({}, { approvers: [{ path: 'groups', values: ['leads'] }] }, true)).toBe('Anyone in the groups it names')
    expect(whoCan({ heldFor: 'self' }, {}, true)).toBe('You')
    expect(whoCan({ heldFor: 'others', askerDecides: true }, {}, true)).toBe('You, or anyone else who approves these')
    expect(whoCan({ heldFor: 'others', askerDecides: false }, {}, true)).toBe('Someone else who approves these')
  })

  it('sends a yes that needs reading or an answer to its own page', () => {
    expect(readFirst({}, action)).toBe(false)
    expect(readFirst({ changeSet: 's1' }, action)).toBe(true)
    expect(readFirst({}, { inputs: { stated: { type: 'change' } } })).toBe(true)
    expect(readFirst({}, { inputs: { code: { type: 'string', from: 'approver' } } })).toBe(true)
    expect(readFirst({}, undefined)).toBe(true)
  })
})
