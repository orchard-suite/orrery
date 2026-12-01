import { describe, expect, it } from 'vitest'
import { reasonOf, reasonText } from './approvals.ts'

describe('the reason of an approval record', () => {
  const plan = '\nTerraform will perform the following actions:\n\n  + resource "x" "y" {\n      + id = (known after apply)\n    }\n\nPlan: 1 to add, 0 to change, 1 to destroy.\n'
  const parts = reasonOf({ plan: { type: 'text', title: 'The whole plan' }, env: { type: 'string', title: 'Environment' }, brief: { type: 'markdown', title: 'The brief' } }, { inputs: { env: 'prod_1 *now*', plan, brief: '**Stopped.** Try again.' } })

  it('keeps a value of several lines as a part of its own', () => {
    expect(parts).toEqual(['Environment: prod_1 *now*', { title: 'The whole plan', text: plan.trim() }, 'The brief: **Stopped.** Try again.'])
  })

  it('is Markdown that shows each line as written and a plan as code, for a Markdown field', () => {
    expect(reasonText(parts, true)).toBe(`Environment: prod\\_1 \\*now\\*\n\nThe whole plan:\n\n\`\`\`\n${plan.trim()}\n\`\`\`\n\nThe brief: \\*\\*Stopped.\\*\\* Try again.`)
    expect(reasonText(['- not a list', '1. nor this'], true)).toBe('\\- not a list\n\n1\\. nor this')
    expect(reasonText([{ title: 'Script', text: 'a ```b``` c\nd' }], true)).toBe('Script:\n\n````\na ```b``` c\nd\n````')
  })

  it('is a line a part for a plain text field, and nothing when it says nothing', () => {
    expect(reasonText(parts, false)).toBe(`Environment: prod_1 *now*\nThe whole plan:\n${plan.trim()}\nThe brief: **Stopped.** Try again.`)
    expect(reasonText([], true)).toBeNull()
  })
})
