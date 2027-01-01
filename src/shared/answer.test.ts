import { describe, expect, it } from 'vitest'
import type { QueryColumn, QueryRow } from './api.ts'
import { cellMeets, columnBudget, columnColors, columnFormat, columnKind, columnLight, columnLink, kindIn, keptRows, metaIn, pathColumn, pathEnd, shape, spread, viewProblem, type ColumnKind, type Readable } from './answer.ts'

const team: Readable = { id: 'team', fields: { name: { type: 'string' } }, relations: { department: { target: 'department', many: false } } }
const department: Readable = { id: 'department', fields: { cost: { type: 'number' } }, relations: {} }
const service: Readable = { id: 'service', fields: { alerts: { type: 'number' }, tags: { type: 'array' } }, relations: { team: { target: 'team', many: false } } }
const repo: Readable = { id: 'repo', fields: { alerts: { type: 'number' } }, relations: { team: { target: 'team', many: false } } }
const all = [team, department, service, repo]

const columns: QueryColumn[] = [
  { id: 'title', title: 'Title', from: { service: 'title', repo: 'title' } },
  { id: 'alerts', title: 'Alerts', from: { service: 'alerts', repo: 'alerts' } },
  { id: 'team', title: 'Team', from: { service: 'r:team', repo: 'r:team' } },
  { id: 'tags', title: 'Tags', from: { service: 'tags' } },
]
const kinds: ColumnKind[] = columns.map((c) => columnKind(c, all))
const row = (key: string, values: unknown[], blueprint = 'service'): QueryRow => ({ blueprint, key, values })
const rows: QueryRow[] = [
  row('a', ['api', 4, ['core'], ['web', 'edge']]),
  row('b', ['batch', null, ['core'], null]),
  row('c', ['cron', 9, null, ['edge']]),
  row('d', ['db', 1, ['data'], null], 'repo'),
]
const keys = (list: readonly QueryRow[]) => list.map((r) => r.key)

describe('a path column', () => {
  it('names a path, and a field at its end', () => {
    expect(pathColumn('r:team')).toEqual({ path: 'team', field: null })
    expect(pathColumn('r:team.department@cost')).toEqual({ path: 'team.department', field: 'cost' })
    expect(pathColumn('alerts')).toBeNull()
  })

  it('ends at the blueprint its hops reach, out and in', () => {
    expect(pathEnd(service, 'team.department', all)?.id).toBe('department')
    expect(pathEnd(team, '<-service:team', all)?.id).toBe('service')
    expect(pathEnd(team, '<-repo:team', all)?.id).toBe('repo')
    expect(pathEnd(service, 'nothing', all)).toBeUndefined()
    expect(pathEnd(department, '<-service:team', all)).toBeUndefined()
  })

  it('holds what its end holds', () => {
    expect(kindIn(service, 'r:team.department@cost', all)).toBe('number')
    expect(kindIn(service, 'r:team.department', all)).toBe('relation')
    expect(kindIn(service, 'r:team@$status', all)).toBe('enum')
    expect(kinds).toEqual(['string', 'number', 'relation', 'array'])
  })
})

describe('a condition on a column', () => {
  it('reads a list cell by any of its values, and none of them turned round', () => {
    expect(cellMeets(['web', 'edge'], { field: 'tags', op: 'eq', value: 'edge' }, 'array')).toBe(true)
    expect(cellMeets(['web', 'edge'], { field: 'tags', op: 'neq', value: 'edge' }, 'array')).toBe(false)
    expect(cellMeets(['web'], { field: 'tags', op: 'contains', value: 'web' }, 'array')).toBe(true)
    expect(cellMeets(['web'], { field: 'tags', op: 'eq', value: 'edge', not: true }, 'array')).toBe(true)
  })

  it('asks whether a cell holds anything', () => {
    expect(cellMeets(null, { field: 'x', op: 'exists', value: '' }, 'string')).toBe(false)
    expect(cellMeets([], { field: 'x', op: 'exists', value: '' }, 'array')).toBe(false)
    expect(cellMeets(null, { field: 'x', op: 'exists', value: '', not: true }, 'string')).toBe(true)
    expect(cellMeets(0, { field: 'x', op: 'exists', value: '' }, 'number')).toBe(true)
  })

  it('compares numbers as numbers and text as text', () => {
    expect(cellMeets(9, { field: 'alerts', op: 'gt', value: '4' }, 'number')).toBe(true)
    expect(cellMeets('10', { field: 'v', op: 'eq', value: '10' }, 'string')).toBe(true)
  })

  it('keeps the rows meeting every condition, across sources, and passes over a column the answer lacks', () => {
    expect(keys(keptRows(rows, { where: [{ field: 'alerts', op: 'gte', value: '1' }] }, columns, kinds))).toEqual(['a', 'c', 'd'])
    expect(keys(keptRows(rows, { where: [{ field: 'team', op: 'eq', value: 'core' }, { field: 'alerts', op: 'exists', value: '', not: true }] }, columns, kinds))).toEqual(['b'])
    expect(keys(keptRows(rows, { where: [{ field: 'gone', op: 'eq', value: 'x' }] }, columns, kinds))).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('a view sent to be judged', () => {
  it('is refused where it names no column, or orders a time or a number against what is neither', () => {
    const when: QueryColumn[] = [...columns, { id: 'decided', title: 'Decided', from: { service: '$updatedAt' } }]
    const at = when.map((c) => columnKind(c, all))
    expect(viewProblem({ where: [{ field: 'alerts', op: 'gte', value: '3' }], sort: [{ column: 'title' }] }, when, at)).toBeNull()
    expect(viewProblem({ where: [{ field: 'decided', op: 'gte', value: '2026-11-16T06:00:00.000Z' }] }, when, at)).toBeNull()
    expect(viewProblem({ where: [{ field: 'decided', op: 'gte', value: '@yesterday' }] }, when, at)).toMatch(/no time/)
    expect(viewProblem({ where: [{ field: 'alerts', op: 'lt', value: 'many' }] }, when, at)).toMatch(/no number/)
    expect(viewProblem({ where: [{ field: 'owner', op: 'eq', value: 'x' }] }, when, at)).toMatch(/"owner", which is not a column/)
    expect(viewProblem({ group: ['nope'] }, when, at)).toMatch(/"nope"/)
  })
})

describe('the order', () => {
  it('puts an empty cell last, either way round, and keeps ties as they came', () => {
    expect(keys(keptRows(rows, { sort: [{ column: 'alerts' }] }, columns, kinds))).toEqual(['d', 'a', 'c', 'b'])
    expect(keys(keptRows(rows, { sort: [{ column: 'alerts', desc: true }] }, columns, kinds))).toEqual(['c', 'a', 'd', 'b'])
    expect(keys(keptRows(rows, { sort: [{ column: 'team' }, { column: 'title', desc: true }] }, columns, kinds))).toEqual(['b', 'a', 'd', 'c'])
  })
})

describe('groups', () => {
  it('nest two deep, add up each, and put the group with no value last', () => {
    const out = shape(rows, { group: ['team', 'title'], totals: { alerts: 'sum', title: 'count' } }, columns, kinds)
    expect(out.groups!.map((g) => [g.path, g.count, g.totals])).toEqual([
      [['"core"'], 2, { alerts: 4, title: 2 }],
      [['"data"'], 1, { alerts: 1, title: 1 }],
      [[null], 1, { alerts: 9, title: 1 }],
    ])
    expect(out.groups![0]!.groups!.map((g) => [g.path, g.count])).toEqual([
      [['"core"', '"api"'], 1],
      [['"core"', '"batch"'], 1],
    ])
    expect(out.totals).toEqual({ alerts: 14, title: 4 })
  })

  it('follow the column’s own order when the view sorts by it', () => {
    const out = shape(rows, { group: ['team'], sort: [{ column: 'team', desc: true }] }, columns, kinds)
    expect(out.groups!.map((g) => g.path[0])).toEqual(['"data"', '"core"', null])
  })

  it('follow what each adds up to on another column the view sorts by, its rows in that order inside', () => {
    const more = [...rows, row('e', ['edge', 2, ['data'], null]), row('f', ['feed', 3, ['data'], null])]
    const out = shape(more, { group: ['team'], sort: [{ column: 'alerts', desc: true }], totals: { alerts: 'sum' } }, columns, kinds)
    expect(out.groups!.map((g) => [g.path[0], g.totals.alerts])).toEqual([['"data"', 6], ['"core"', 4], [null, 9]])
    expect(keys(out.groups![0]!.rows)).toEqual(['f', 'e', 'd'])
    const up = shape(more, { group: ['team'], sort: [{ column: 'alerts' }], totals: { alerts: 'sum' } }, columns, kinds)
    expect(up.groups!.map((g) => g.path[0])).toEqual(['"core"', '"data"', null])
  })

  it('follow their leading row on a sorted column the view adds nothing up on', () => {
    const more = [...rows, row('e', ['edge', 2, ['data'], null]), row('f', ['feed', 3, ['data'], null])]
    const out = shape(more, { group: ['team'], sort: [{ column: 'alerts', desc: true }] }, columns, kinds)
    expect(out.groups!.map((g) => g.path[0])).toEqual(['"core"', '"data"', null])
    const up = shape(more, { group: ['team'], sort: [{ column: 'alerts' }] }, columns, kinds)
    expect(up.groups!.map((g) => g.path[0])).toEqual(['"data"', '"core"', null])
  })
})

describe('a spread', () => {
  it('counts each value once a row, the rows with none apart, the most common first and none after its equals', () => {
    const s = spread(rows, 3, 'array')
    expect(s.buckets.map((b) => [b.label, b.count])).toEqual([
      ['edge', 2],
      ['No value', 2],
      ['web', 1],
    ])
    expect(spread(rows, 3, 'array', 1).other).toBe(3)
  })

  it('lays numbers on a range', () => {
    const s = spread(rows, 1, 'number')
    expect(s.range).toMatchObject({ min: 1, max: 9 })
    expect(s.range!.bins.reduce((a, b) => a + b, 0)).toBe(3)
    expect(s.range!.bins[0]).toBe(1)
    expect(s.range!.bins.at(-1)).toBe(1)
    expect(spread(rows, 0, 'string').range).toBeNull()
  })

  it('knows a column of days from a column of moments, so its bounds never read as the evening before', () => {
    const at = (v: string) => ({ blueprint: '$data:w', key: v, values: [v] })
    expect(spread([at('2026-09-07'), at('2026-11-23')], 0, 'datetime').range?.days).toBe(true)
    expect(spread([at('2026-09-07'), at('2026-11-23T15:00:00Z')], 0, 'datetime').range?.days).toBeUndefined()
  })
})

describe('a column that holds a light', () => {
  const app: Readable = { id: 'app', fields: { cost: { type: 'number' }, cost_light: { type: 'enum', light: 'cost' }, tier: { type: 'enum' } }, relations: { team: { target: 'team', many: false } } }
  const db: Readable = { id: 'db', fields: { spend: { type: 'number' }, spend_light: { type: 'enum', light: 'spend' } }, relations: {} }
  const team: Readable = { id: 'team', fields: { budget: { type: 'number' }, budget_light: { type: 'enum', light: 'budget' } }, relations: {} }
  const blueprints = [app, db, team]
  const columns: { id: string; from: Record<string, string> }[] = [{ id: 'c', from: { app: 'cost', db: 'spend' } }, { id: 'l', from: { app: 'cost_light', db: 'spend_light' } }, { id: 'tb', from: { app: 'r:team@budget' } }, { id: 'tl', from: { app: 'r:team@budget_light' } }]

  it('names the column of the number it judges, for every blueprint that fills it, and through a path', () => {
    expect(columnLight(columns[1]!, columns, blueprints)).toEqual({ of: 'c' })
    expect(columnLight(columns[3]!, columns, blueprints)).toEqual({ of: 'tb' })
  })

  it('is a light with no number where the answer leaves its number out, and none where one blueprint fills it with a plain field', () => {
    expect(columnLight(columns[1]!, [columns[1]!], blueprints)).toEqual({})
    expect(columnLight({ from: { app: 'cost_light', db: 'spend' } }, columns, blueprints)).toBeUndefined()
    expect(columnLight({ from: { app: 'tier' } }, columns, blueprints)).toBeUndefined()
  })
})

describe('a number held to a budget', () => {
  const app: Readable = { id: 'app', fields: { cost: { type: 'number', budget: { max: { field: 'cap' } } }, cap: { type: 'number' }, flat: { type: 'number', budget: { max: 500, min: 10 } }, plain: { type: 'number' } }, relations: {} }
  const db: Readable = { id: 'db', fields: { spend: { type: 'number', budget: { max: { field: 'limit' } } }, limit: { type: 'number' }, flat: { type: 'number', budget: { max: 500 } } }, relations: {} }
  const blueprints = [app, db]
  const columns: { id: string; from: Record<string, string> }[] = [{ id: 'c', from: { app: 'cost', db: 'spend' } }, { id: 'b', from: { app: 'cap', db: 'limit' } }]

  it("names the column that holds each row's own bound, and the one amount every blueprint shares", () => {
    expect(columnBudget(columns[0]!, columns, blueprints)).toEqual({ max: { column: 'b' } })
    expect(columnBudget({ from: { app: 'flat' } }, columns, blueprints)).toEqual({ max: 500, min: 10 })
    // The min only one of them sets is left out.
    expect(columnBudget({ from: { app: 'flat', db: 'flat' } }, columns, blueprints)).toEqual({ max: 500 })
  })

  it('is none where a blueprint gives no budget, or the answer leaves out the field a bound reads', () => {
    expect(columnBudget({ from: { app: 'plain' } }, columns, blueprints)).toBeUndefined()
    expect(columnBudget(columns[0]!, [columns[0]!], blueprints)).toBeUndefined()
  })
})

describe('a column shown as money', () => {
  const usd = { kind: 'currency', currency: 'USD', minor: true } as const
  const eur = { kind: 'currency', currency: 'EUR', minor: true } as const
  const app: Readable = { id: 'app', fields: { cost: { type: 'number', format: usd }, plain: { type: 'number' } }, relations: { team: { target: 'budget', many: false } } }
  const db: Readable = { id: 'db', fields: { cents: { type: 'number', format: usd }, euros: { type: 'number', format: eur } }, relations: {} }
  const budget: Readable = { id: 'budget', fields: { spend: { type: 'number', format: usd } }, relations: {} }
  const blueprints = [app, db, budget]

  it('is shown as money when every blueprint that fills it shows its field the same way, whatever the field is called', () => {
    expect(columnFormat({ from: { app: 'cost', db: 'cents' } }, blueprints)).toEqual(usd)
  })

  it('is not, when one blueprint fills it with a plain number or another currency', () => {
    expect(columnFormat({ from: { app: 'plain', db: 'cents' } }, blueprints)).toBeUndefined()
    expect(columnFormat({ from: { app: 'cost', db: 'euros' } }, blueprints)).toBeUndefined()
    expect(columnFormat({ from: { app: 'title' } }, blueprints)).toBeUndefined()
  })

  it('reads the field at the end of a path', () => {
    expect(columnFormat({ from: { app: 'r:team@spend' } }, blueprints)).toEqual(usd)
    expect(columnFormat({ from: { app: 'r:team' } }, blueprints)).toBeUndefined()
  })
})

describe('a column whose field colours its values', () => {
  const deploy: Readable = { id: 'deploy', fields: { failed: { type: 'boolean', colors: { true: 'red', false: 'green' } }, note: { type: 'string' } }, relations: {} }
  const job: Readable = { id: 'job', fields: { failed: { type: 'boolean', colors: { true: 'red', false: 'grey' } } }, relations: {} }

  it('says each value\'s colour, and leaves out one two blueprints colour differently', () => {
    expect(columnColors({ from: { deploy: 'failed' } }, [deploy, job])).toEqual({ true: 'red', false: 'green' })
    expect(columnColors({ from: { deploy: 'failed', job: 'failed' } }, [deploy, job])).toEqual({ true: 'red' })
    expect(columnColors({ from: { deploy: 'note' } }, [deploy, job])).toBeUndefined()
  })
})

describe('a column of links', () => {
  const run: Readable = { id: 'run', fields: { item: { type: 'url' }, log: { type: 'url', icon: 'dashboard' }, note: { type: 'string' } }, relations: {} }
  const job: Readable = { id: 'job', fields: { item: { type: 'url', icon: false } }, relations: {} }

  it('is one where every blueprint that fills it gives it a url field, wearing the first one\'s icon', () => {
    expect(columnLink({ from: { run: 'item' } }, [run, job])).toEqual({})
    expect(columnLink({ from: { run: 'log' } }, [run, job])).toEqual({ icon: 'dashboard' })
    expect(columnLink({ from: { job: 'item', run: 'item' } }, [run, job])).toEqual({ icon: false })
  })

  it('is not, where one fills it with anything else', () => {
    expect(columnLink({ from: { run: 'note' } }, [run])).toBeUndefined()
    expect(columnLink({ from: { run: 'item', job: 'missing' } }, [run, job])).toBeUndefined()
  })
})

describe('a column every entity has', () => {
  const issue: Readable = { id: 'issue', fields: { state: { type: 'enum', values: ['open', 'closed'] } }, relations: {} }

  it('answers to its $ name whatever the blueprint defines', () => {
    expect(metaIn(issue, '$state')?.title).toBe('State')
    expect(kindIn(issue, '$updatedAt', [issue])).toBe('datetime')
  })

  it('gives way to a field of its bare name, and answers to that name where no field has it', () => {
    expect(metaIn(issue, 'state')).toBeUndefined()
    expect(metaIn(team, 'state')?.id).toBe('$state')
    expect(metaIn(team, 'status')).toBeUndefined()
  })
})
