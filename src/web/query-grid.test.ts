import { describe, expect, it } from 'vitest'
import type { QueryAnswer } from '@orchard-suite/ui'
import { withRows } from './components/QueryGrid.tsx'

const row = (key: string, team: string) => ({ blueprint: 'service', key, values: [team] })
const answer = (kept: number, rows: QueryAnswer['rows'], groups: QueryAnswer['groups']): QueryAnswer => ({ counts: { service: kept }, columns: [{ id: 'team', title: 'Team', from: { service: 'team' } }], kept, rows, ...(groups ? { groups } : {}) })

describe('an answer the hub added up over the rows the page read', () => {
  it('keeps the hub\'s counts and names the page\'s own rows under each group', () => {
    const whole = answer(9, [row('z', 'b')], [{ column: 'team', value: 'a', count: 5, totals: {}, rows: [] }, { column: 'team', value: 'b', count: 3, totals: {}, rows: [0] }, { column: 'team', value: null, count: 1, totals: {}, rows: [] }])
    const own = answer(3, [row('x', 'a'), row('y', 'b'), row('w', 'a')], [{ column: 'team', value: 'a', count: 2, totals: {}, rows: [0, 2] }, { column: 'team', value: 'b', count: 1, totals: {}, rows: [1] }])
    const drawn = withRows(whole, own)
    expect(drawn.kept).toBe(9)
    expect(drawn.rows).toBe(own.rows)
    expect(drawn.groups!.map((g) => [g.value, g.count, g.rows])).toEqual([['a', 5, [0, 2]], ['b', 3, [1]], [null, 1, []]])
  })
})
