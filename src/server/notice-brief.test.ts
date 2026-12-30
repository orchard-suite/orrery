import { describe, expect, it } from 'vitest'
import type { ChangeStatement } from '../shared/change.ts'
import { endedBrief, markdownLines, proseOf, runBrief, type RunAsked } from './notice-brief.ts'

const thing = (title: string) => ({ title, icon: 'kubernetes', about: 'workload' })
const svg = { type: 'image/svg+xml' as const, data: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="red"/></svg>'), sha256: '' }
const asked = (over: Partial<RunAsked> = {}): RunAsked => ({
  doing: 'Apply infrastructure',
  on: 'Beacon',
  by: 'ada@example.com',
  planned: {
    where: { name: 'east', live: true },
    items: [
      ...['Atlas', 'Beacon', 'Comet'].map((title) => ({ act: 'change', name: title, title, about: 'app registration', parts: [{ name: 'owners' }, { name: 'id', how: 'later' }] })),
      { act: 'remove', name: 'grant', access: { who: thing('worker'), can: 'sign in as', on: { title: 'beacon' }, wide: 'whole directory' } },
      { act: 'add', name: 'raw_name', kind: 'blob' },
    ],
  },
  statement: { unknown: [{ part: 'x', why: 'unread' }] } as unknown as ChangeStatement,
  routed: { judge: { name: 'trellis', version: '7.0.0', pack: 'gate' }, route: { to: 'people', grants: [{ values: ['lead'] }], quorum: 1, by: '2026-11-07T18:19:00Z' }, reasons: [{ part: 0, fence: 'unknown', says: 'x' }] },
  markdown: [],
  noun: (id) => id,
  icon: async (name) => (name === 'kubernetes' ? svg : null),
  ...over,
})

describe('the brief of a run that waits', () => {
  it('lays the plan out riskiest first, things changed alike as one, in words', async () => {
    const { brief, text } = (await runBrief(asked()))!
    expect(brief).toMatchObject({ over: [{ text: 'Apply infrastructure on' }, { text: 'Beacon', tone: 'strong' }], place: { name: 'east', live: true }, by: 'ada@example.com', due: '2026-11-07T18:19:00Z' })
    expect(brief.blocks!.map((b) => [b.kind, b.title])).toEqual([['callout', 'Why you are asked'], ['changes', 'Access taken away'], ['changes', 'Changed in place'], ['changes', 'New things']])
    const rows = brief.blocks!.flatMap((b) => (b.kind === 'changes' ? b.rows : []))
    expect(rows.map((r) => [r.act, r.line.map((s) => s.text).join(' '), r.under, r.count])).toEqual([
      ['remove', 'worker can no longer sign in as beacon ⚠ whole directory', undefined, undefined],
      ['change', '3 app registrations are changed owners', 'Atlas, and 2 more like it', 3],
      ['add', 'raw_name is made', undefined, undefined],
    ])
    expect(text).toBe(`${brief.headline}\nThe writer could not name what 1 part does, so people look.`)
  })

  it('says why, what one access reaches, and the edit behind it', async () => {
    const planned = {
      items: [{ act: 'add', name: 'g', detail: 'Reads every group.', access: { who: thing('worker'), can: 'use', on: { title: 'Ledger' }, in: 'Chat' } }],
      why: 'give the worker the ledger',
      asks: 'Who holds a tool is always a person\'s call.',
      edits: [{ title: 'tools.yaml', says: '1 tool added', code: '+ x' }],
    }
    const { brief, text } = (await runBrief(asked({ planned, statement: { unknown: [{ part: 'x', why: 'unnamed' }] } as unknown as ChangeStatement })))!
    expect(brief.headline).toBe('Lets worker use Ledger in Chat.')
    expect(brief.blocks).toMatchObject([
      { kind: 'prose', title: 'Why', lines: ['give the worker the ledger'] },
      { kind: 'callout', lines: ['Who holds a tool is always a person\'s call.'] },
      { kind: 'changes', title: 'Access given', count: 1, rows: [{ under: 'Reads every group.' }] },
      { kind: 'prose', title: 'The edit behind it', lines: ['tools.yaml: 1 tool added'] },
    ])
    expect(text).toBe('Lets worker use Ledger in Chat.\nWhy: give the worker the ledger\nWho holds a tool is always a person\'s call.')
  })

  it('carries each picture once, and names only the ones it carries', async () => {
    const { brief } = (await runBrief(asked()))!
    const carried = new Set(brief.pictures!.map((p) => p.id))
    const named = brief.blocks!.flatMap((b) => (b.kind === 'changes' ? b.rows : [])).flatMap((r) => r.line).flatMap((s) => [s.picture, s.dark]).filter((x): x is string => !!x)
    // The brand mark is one picture on both grounds; the box a bare thing wears is two.
    expect(new Set(named)).toEqual(carried)
    expect(carried.size).toBe(3)
    for (const p of brief.pictures!) expect(Buffer.from(p.data, 'base64').subarray(1, 4).toString()).toBe('PNG')
  })

  it('holds what the desk takes, and counts every thing it leaves out', async () => {
    const items = [...Array.from({ length: 200 }, (_, i) => ({ act: 'remove', name: `old ${i} ${'é'.repeat(400)}` })), { act: 'add', name: 'new' }]
    const { brief } = (await runBrief(asked({ planned: { items } })))!
    const changes = brief.blocks!.filter((b) => b.kind === 'changes')
    expect(changes.map((b) => [b.count, b.rows.length, b.more])).toEqual([[200, 59, 141], [1, 1, undefined]])
    for (const s of changes.flatMap((b) => b.rows).flatMap((r) => r.line)) expect(Buffer.byteLength(s.text)).toBeLessThanOrEqual(500)
  })

  it('says only by when, or nothing, of a run with no plan', async () => {
    expect(await runBrief(asked({ planned: null }))).toEqual({ brief: { due: '2026-11-07T18:19:00Z' } })
    expect(await runBrief(asked({ planned: null, routed: null }))).toBeNull()
  })
})

describe('what an asker wrote', () => {
  it('keeps each titled part, and leaves out the words that say the plan again', () => {
    const text = '**beacon** in east: 1 changed.\n\n- Changed `a.yaml`\n\nWhy, from the commits:\n- fix(beacon): name [the owner](https://example.com)\n\nDeclining it leaves what is live as it is.\n'
    expect(proseOf(text)).toEqual([
      { kind: 'prose', title: 'Why, from the commits', lines: ['fix(beacon): name the owner'] },
      { kind: 'prose', lines: ['Declining it leaves what is live as it is.'] },
    ])
    expect(proseOf('Clear a stuck reader.')).toEqual([{ kind: 'prose', lines: ['Clear a stuck reader.'] }])
  })

  it('reads as plain lines, code left out', () => {
    expect(markdownLines('# Plan\n\n```diff\n- a\n```\n- **One** `two`')).toEqual(['Plan', 'One two'])
  })
})

describe('what ended', () => {
  it('says how it went over its title', () => {
    expect(['action.failed', 'action.set_failed', 'action.unknown', 'action.succeeded', 'action.approved', 'report.published'].map((k) => endedBrief(k)?.over?.[0]?.text)).toEqual(['Failed', 'Failed', 'Not known', 'Worked', undefined, undefined])
  })
})
