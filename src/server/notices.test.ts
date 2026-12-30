import { describe, expect, it } from 'vitest'
import { fitFacts, outputFacts } from './notices.ts'

describe('the facts of a notice', () => {
  it('are cut to what the desk takes, so one long value never has the whole event refused', () => {
    const fit = fitFacts([{ name: 'n'.repeat(120), value: 'v'.repeat(900) }, { name: 'Short', value: 'as it is' }, { name: '', value: 'nameless' }])
    expect(fit.map((f) => [Buffer.byteLength(f.name), Buffer.byteLength(f.value)])).toEqual([[80, 500], [5, 8]])
    expect(fit[0]!.value.endsWith('…')).toBe(true)
    expect(fit[1]).toEqual({ name: 'Short', value: 'as it is' })
  })

  it('are measured in bytes, as the desk counts them, and never cut inside a letter', () => {
    // 500 letters of two bytes each is 1,000 bytes, though only 500 letters.
    const fit = fitFacts([{ name: 'Ä'.repeat(80), value: 'é'.repeat(500) }, { name: 'Emoji', value: '🚀'.repeat(200) }])
    for (const f of fit) {
      expect(Buffer.byteLength(f.name)).toBeLessThanOrEqual(80)
      expect(Buffer.byteLength(f.value)).toBeLessThanOrEqual(500)
      expect(f.value.endsWith('…')).toBe(true)
      expect(f.value).not.toMatch(/\uFFFD/)
    }
    expect(fit[1]!.value.slice(0, -1)).toBe('🚀'.repeat(124))
  })
})

describe('what a run reported, in a notice', () => {
  const said = [{ name: 'Commit', value: 'abc123' }, { name: 'Environment', value: 'prod' }]

  it('repeats no input the run handed back, and says the rest in plain words', () => {
    expect(outputFacts({ commit: 'abc123', environment: 'staging', image_tag: '1.4.0' }, said, false)).toEqual([
      { name: 'Environment', value: 'staging' },
      { name: 'Image tag', value: '1.4.0' },
    ])
  })

  it('says the check of a statement only where one was made and did not match', () => {
    expect(outputFacts({ statement_check: 'unchecked' }, said, false)).toEqual([])
    expect(outputFacts({ statement_check: 'matched' }, said, true)).toEqual([])
    expect(outputFacts({ statement_check: 'differed', statement_differs: 'artifact' }, said, true)).toEqual([
      { name: 'Statement check', value: 'differed' },
      { name: 'Statement differs', value: 'artifact' },
    ])
  })
})
