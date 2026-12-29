import { describe, expect, it } from 'vitest'
import { diffParts } from './diff.ts'

describe('a diff inside a text', () => {
  it('reads a sign only in the first column, so a YAML list is not a removal', () => {
    const text = '@@ -1,3 +1,3 @@\n images:\n   - api\n-  - old\n+  - new\n'
    expect(diffParts(text)).toEqual([
      { tone: 'hunk', text: '@@ -1,3 +1,3 @@\n' },
      { tone: null, text: ' images:\n   - api\n' },
      { tone: 'remove', text: '-  - old\n' },
      { tone: 'add', text: '+  - new\n' },
    ])
  })

  it('leaves a list outside the fences alone, and loses no text', () => {
    const text = '# Files\n\n- change `a.yaml`\n\n```diff\n@@ -1 +1 @@\n-a\n+b\n```\n- and more'
    const parts = diffParts(text)!
    expect(parts.map((p) => p.tone)).toEqual([null, 'hunk', 'remove', 'add', null])
    expect(parts.map((p) => p.text).join('')).toBe(text)
  })

  it('is none for a text with no diff, such as a Terraform plan', () => {
    expect(diffParts('  + name = "api"\n  - old  = "x"\n')).toBeNull()
  })
})
