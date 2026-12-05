import { describe, expect, it } from 'vitest'
import { fitFacts } from './notices.ts'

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
