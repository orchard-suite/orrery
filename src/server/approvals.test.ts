import { describe, expect, it } from 'vitest'
import { reasonOf, reasonText } from './approvals.ts'

describe('the reason of an approval record', () => {
  const plan = '\nTerraform will perform the following actions:\n\n  + resource "x" "y" {\n      + id = (known after apply)\n    }\n\nPlan: 1 to add, 0 to change, 1 to destroy.\n'
  const parts = reasonOf({ plan: { type: 'text', title: 'The whole plan' }, env: { type: 'string', title: 'Environment' }, brief: { type: 'markdown', title: 'The brief' } }, { inputs: { env: 'prod_1 *now*', plan, brief: '**Stopped.** Try again.' } })

  it('keeps a value of several lines as a part of its own', () => {
    expect(parts).toEqual([{ title: 'The whole plan', text: plan.trim() }, { title: 'Environment', value: 'prod_1 *now*' }, { title: 'The brief', value: '**Stopped.** Try again.' }])
  })

  it('is in the order the action declares its inputs, a plan thing by thing stays whole, and other values read as their kind says', () => {
    const planned = { items: [{ act: 'add', kind: 'azurerm_key_vault', name: 'shop' }, { act: 'remove', name: 'old' }] }
    const got = reasonOf(
      { environment: { type: 'string', title: 'Environment' }, planned: { type: 'planned', title: 'Planned' }, statement: { type: 'change', title: 'Statement' } },
      { inputs: { statement: { key: 'shop/prod/plan-1' }, extra: { a: 1 }, planned, environment: 'prod' } },
    )
    expect(got).toEqual([{ title: 'Environment', value: 'prod' }, { title: 'Planned', planned }, { title: 'Statement', value: 'change shop/prod/plan-1' }, { title: 'extra', value: '{"a":1}' }])
    expect(reasonText(got, true)).toBe('Environment: prod\n\nPlanned: Removes 1 and adds 1.\n\nStatement: change shop/prod/plan-1\n\nextra: {"a":1}')
  })

  it('is Markdown that shows each line as written and a plan as code, for a Markdown field', () => {
    expect(reasonText(parts, true)).toBe(`The whole plan:\n\n\`\`\`\n${plan.trim()}\n\`\`\`\n\nEnvironment: prod\\_1 \\*now\\*\n\nThe brief: \\*\\*Stopped.\\*\\* Try again.`)
    expect(reasonText(['- not a list', '1. nor this'], true)).toBe('\\- not a list\n\n1\\. nor this')
    expect(reasonText([{ title: 'Script', text: 'a ```b``` c\nd' }], true)).toBe('Script:\n\n````\na ```b``` c\nd\n````')
  })

  it('is a line a part for a plain text field, and nothing when it says nothing', () => {
    expect(reasonText(parts, false)).toBe(`The whole plan:\n${plan.trim()}\nEnvironment: prod_1 *now*\nThe brief: **Stopped.** Try again.`)
    expect(reasonText([], true)).toBeNull()
  })
})
