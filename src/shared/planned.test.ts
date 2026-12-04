import { describe, expect, it } from 'vitest'
import { INPUT_KINDS, withoutAttached } from './input-kinds.ts'
import { plannedCounts, plannedOrder, plannedText, readPlanned, type Planned } from './planned.ts'

const plan: Planned = {
  items: [
    { act: 'add', kind: 'blob_container', name: 'reports' },
    { act: 'remove', kind: 'app_registration', name: 'legacy-portal' },
    { act: 'replace', kind: 'federated_credential', name: 'deploy', parts: [{ name: 'issuer', how: 'replaces' }, { name: 'id', how: 'later' }] },
    { act: 'add', kind: 'blob_container', name: 'exports' },
  ],
}

describe('a plan of changes', () => {
  it('reads an object or JSON text of one, and keeps only what it names', () => {
    const read = readPlanned(JSON.stringify({ items: [{ act: 'change', name: 'web', kind: 'app', extra: 1, parts: [{ name: 'size', how: 'changed', note: 'x' }] }] }))
    expect(read).toEqual({ ok: true, planned: { items: [{ act: 'change', name: 'web', kind: 'app', parts: [{ name: 'size', how: 'changed' }] }] } })
  })

  it('refuses what is not a plan, naming the item', () => {
    expect(readPlanned('nope')).toMatchObject({ ok: false })
    expect(readPlanned({ items: [{ act: 'destroy', name: 'a' }] })).toMatchObject({ ok: false, error: expect.stringContaining('item 1: act') })
    expect(readPlanned({ items: [{ act: 'add', name: '' }] })).toMatchObject({ ok: false, error: expect.stringContaining('item 1') })
    expect(readPlanned({ items: [{ act: 'add', name: 'a', parts: [{ name: 'b', how: 'moved' }] }] })).toMatchObject({ ok: false })
  })

  it('counts and orders riskiest first, and says it in one sentence', () => {
    expect(plannedCounts(plan)).toEqual([['remove', 1], ['replace', 1], ['add', 2]])
    expect(plannedOrder(plan).map((i) => i.name)).toEqual(['legacy-portal', 'deploy', 'reports', 'exports'])
    expect(plannedText(plan)).toBe('Removes 1, replaces 1, and adds 2.')
    expect(plannedText({ items: [{ act: 'add', name: 'a' }, { act: 'change', name: 'b' }] })).toBe('Changes 1 and adds 1.')
    expect(plannedText({ items: [] })).toBe('Changes nothing.')
  })

  it('is an input kind whose value a list of runs says in one sentence', () => {
    expect(INPUT_KINDS.planned.check({}, plan, { today: '2026-12-04' })).toEqual({ ok: true, value: plan })
    expect(withoutAttached({ planned: { type: 'planned' } }, { planned: plan })).toEqual({ planned: 'Removes 1, replaces 1, and adds 2.' })
  })
})
