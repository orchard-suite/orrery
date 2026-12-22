import { describe, expect, it } from 'vitest'
import { toldTable, toldText } from './told.ts'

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
