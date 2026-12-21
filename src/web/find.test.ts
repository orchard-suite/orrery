import { describe, expect, it } from 'vitest'
import type { Entity } from '../shared/model.ts'
import { alsoLine } from './find.ts'

const thing = (blueprint: string, key: string) => ({ id: `${blueprint}:${key}`, blueprint, key }) as Entity

describe('alsoLine', () => {
  it('names each kind once, in the order it came, with how many where there are several', () => {
    const name = (bp: string) => ({ mailbox: 'Mailbox', drive: 'OneDrive', account: 'Entra user' })[bp] ?? bp
    expect(alsoLine([thing('mailbox', 'a'), thing('drive', 'b'), thing('account', 'c'), thing('drive', 'd')], name)).toBe('Mailbox, OneDrive (2), Entra user')
  })
  it('says nothing of nothing', () => {
    expect(alsoLine([], (bp) => bp)).toBe('')
  })
})
