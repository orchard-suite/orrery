import { describe, expect, it } from 'vitest'
import { askOf, carriedInputs } from './same-ask.ts'

describe('whether two runs asked for the same work', () => {
  const ask = (i: Record<string, unknown>) => askOf(i, [])

  it('holds when only the version moved: a commit, or an image digest', () => {
    const digest = (c: string) => `registry.example.com/web@sha256:${`${c}1`.repeat(32)}`
    expect(ask({ place: 'prod', commit: '56de5d46add8', image: digest('a') })).toBe(ask({ image: digest('b'), commit: '2dc37de5c0fd', place: 'prod', user: null }))
  })

  it('does not hold for another place, date, or thing named by a GUID', () => {
    expect(ask({ place: 'prod' })).not.toBe(ask({ place: 'test' }))
    expect(ask({ day: '20260504' })).not.toBe(ask({ day: '20260505' }))
    expect(ask({ id: '0fba8e1a-011e-4820-a225-cf57d5c53070' })).not.toBe(ask({ id: '5d37658c-011e-4820-a225-cf57d5c53070' }))
  })

  it('leaves out what a run carries: its plan, its attachment, and its statement', () => {
    expect(carriedInputs({ place: { type: 'string' }, plan: { type: 'planned' }, text: { type: 'attachment' }, says: { type: 'change' } })).toEqual(['plan', 'text', 'says'])
    expect(askOf({ place: 'prod', plan: 'one' }, ['plan'])).toBe(askOf({ place: 'prod', plan: 'two' }, ['plan']))
  })
})
