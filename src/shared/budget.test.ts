import { describe, expect, it } from 'vitest'
import { boundsOf, budgetLight, lightCalculation, lightOf, overBudget, type FieldBudget } from './budget.ts'
import { compile } from './expr.ts'

describe('a budget read on one entity', () => {
  const own: FieldBudget = { max: { field: 'budget_month_cents' }, look: { field: 'budget_look', default: 0.1 }, forecast: 'cost_forecast_cents' }

  it('reads each bound from the entity, so two entities hold their own', () => {
    expect(boundsOf(own, { budget_month_cents: 59000 })).toEqual({ max: 59000, look: 0.1 })
    expect(boundsOf(own, { budget_month_cents: 1000, budget_look: 0.25, cost_forecast_cents: 1200 })).toEqual({ max: 1000, look: 0.25, forecast: 1200 })
  })

  it('holds no bound where the entity holds no number and the budget names no default', () => {
    expect(boundsOf(own, {})).toBeNull()
    expect(boundsOf({ max: { field: 'budget_month_cents', default: 500 } }, {})).toEqual({ max: 500 })
  })

  it('keeps a constant bound the same for every entity, as a blueprint budget always did', () => {
    expect(boundsOf({ max: 15 }, {})).toEqual({ max: 15 })
    expect(overBudget(16, boundsOf({ max: 15 }, {}))).toBe(true)
    expect(overBudget(15, boundsOf({ max: 15 }, {}))).toBe(false)
  })

  it('takes a look band only as a share of the bound', () => {
    expect(boundsOf({ max: 10, look: { field: 'look', default: 0.2 } }, { look: 5 })).toEqual({ max: 10 })
  })
})

describe('a light', () => {
  it('is off track past the bound, look inside its band, and on track below it', () => {
    const b = { max: 1000, look: 0.1 }
    expect(lightOf(1001, b)).toBe('off_track')
    expect(lightOf(1000, b)).toBe('look')
    expect(lightOf(900, b)).toBe('look')
    expect(lightOf(899, b)).toBe('on_track')
  })

  it('is look when the forecast is past the bound, though the value is not', () => {
    expect(lightOf(400, { max: 1000, forecast: 1100 })).toBe('look')
    expect(lightOf(400, { max: 1000, forecast: 900 })).toBe('on_track')
  })

  it('reads a floor the same way from below', () => {
    expect(lightOf(79, { min: 80, look: 0.1 })).toBe('off_track')
    expect(lightOf(88, { min: 80, look: 0.1 })).toBe('look')
    expect(lightOf(89, { min: 80, look: 0.1 })).toBe('on_track')
  })

  it('is null where the number or the bound is missing', () => {
    expect(lightOf(null, { max: 10 })).toBeNull()
    expect(lightOf(5, null)).toBeNull()
    expect(lightOf(5, {})).toBeNull()
  })

  it('is worked out by the calculation a light field runs, the same as lightOf', () => {
    const budget: FieldBudget = { max: { field: 'budget_month_cents' }, look: { field: 'budget_look', default: 0.1 }, forecast: 'cost_forecast_cents' }
    const expr = compile(lightCalculation('cost_month_cents', budget))
    expect([...expr.reads].sort()).toEqual(['budget_look', 'budget_month_cents', 'cost_forecast_cents', 'cost_month_cents'])
    const cases: Record<string, unknown>[] = [
      { cost_month_cents: 100, budget_month_cents: 1000 },
      { cost_month_cents: 950, budget_month_cents: 1000 },
      { cost_month_cents: 950, budget_month_cents: 1000, budget_look: 0.01 },
      { cost_month_cents: 1200, budget_month_cents: 1000 },
      { cost_month_cents: 100, budget_month_cents: 1000, cost_forecast_cents: 1500 },
      { cost_month_cents: 100 },
    ]
    for (const fields of cases) expect(expr.evaluate({ budget_look: null, cost_forecast_cents: null, budget_month_cents: null, ...fields })).toBe(lightOf(fields.cost_month_cents, boundsOf(budget, fields)))
    expect(compile(lightCalculation('lag', { min: -5, max: 2.5 })).evaluate({ lag: -6 })).toBe('off_track')
    expect(budgetLight(5, null, null, null, null)).toBeNull()
  })
})
