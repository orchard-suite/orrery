import { describe, expect, it } from 'vitest'
import { awaitTold, keepTold, onTold, secretRows, stopAwaiting, toldOf, toldTable, toldText, waitingFor } from './told.ts'

describe('an answer revealed to a person', () => {
  it('lays a JSON answer out, and leaves any other as it came', () => {
    expect(toldText('{"a":1}')).toBe('{\n  "a": 1\n}')
    expect(toldText('"a secret"')).toBe('a secret')
    expect(toldText('not json')).toBe('not json')
  })

  it('reads columns and rows as a table, rows by name or by place', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ id: i, name: `item ${i}`, tags: ['a'], gone: null }))
    const table = toldTable(JSON.stringify({ columns: ['id', { name: 'name' }, 'tags', 'gone'], rows, rowCount: 300, hasMore: true }))
    expect(table).toMatchObject({ columns: ['id', 'name', 'tags', 'gone'], rowCount: 300, hasMore: true })
    expect(table!.rows).toHaveLength(300)
    expect(table!.rows[2]).toEqual(['2', 'item 2', '["a"]', ''])
    expect(toldTable('{"columns":["a","b"],"rows":[[1,2]]}')).toEqual({ columns: ['a', 'b'], rows: [['1', '2']], rowCount: null, hasMore: false })
  })

  it('reads nothing else as a table', () => {
    for (const answer of ['not json', '[1,2]', '{"rows":[]}', '{"columns":[],"rows":[]}', '{"columns":[1],"rows":[]}', '{"columns":["a"],"rows":[3]}']) expect(toldTable(answer)).toBeNull()
  })
})

describe('an answer that holds a secret', () => {
  it('hides the fields named a secret, and names each as a person reads it', () => {
    expect(secretRows('{"keyId":"k-1","recovery_key":"000-111","note":null}', ['recovery_key'])).toEqual([
      { name: 'Key ID', value: 'k-1', hidden: false },
      { name: 'Recovery key', value: '000-111', hidden: true },
      { name: 'Note', value: '', hidden: false },
    ])
  })

  it('hides all of it when the whole answer is a secret, lacks a field named one, or is no object', () => {
    expect(secretRows('{"a":"1","b":"2"}', true).every((r) => r.hidden)).toBe(true)
    expect(secretRows('{"a":"1"}', ['password']).every((r) => r.hidden)).toBe(true)
    expect(secretRows(JSON.stringify('Made.\nFirst password: 000'), true)).toEqual([{ name: 'Secret', value: 'Made.\nFirst password: 000', hidden: true }])
    for (const answer of ['000-111', '["000-111"]', '{"password":"cut of']) expect(secretRows(answer, ['password'])).toMatchObject([{ name: 'Secret', hidden: true }])
  })
})

describe('an answer still on its way', () => {
  it('is waited for with the last step told, until it comes or is lost', () => {
    let heard = 0
    const stop = onTold(() => void heard++)
    awaitTold('r1')
    expect(waitingFor('r1')).toEqual({ step: null, lost: false })
    awaitTold('r1', { message: 'Reading' })
    expect(waitingFor('r1')).toEqual({ step: { message: 'Reading' }, lost: false })
    keepTold('r1', '{"a":1}')
    expect(waitingFor('r1')).toBeUndefined()
    expect(toldOf('r1')).toEqual({ answer: '{"a":1}', cut: false })
    awaitTold('r2')
    stopAwaiting('r2', true)
    expect(waitingFor('r2')).toEqual({ step: null, lost: true })
    expect(toldOf('r2')).toBeUndefined()
    expect(heard).toBe(5)
    stop()
    stopAwaiting('r2')
    expect(heard).toBe(5)
  })
})
