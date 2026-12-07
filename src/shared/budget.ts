// A field's budget and the light it gives each entity (ORC-1015). The one
// reading of both: the hub derives a light field through it, and the ground
// and the map judge a number with it.

/**
 * An amount a budget reads: a number, the same for every entity of the
 * blueprint, or a `number` field of the same entity, so each entity holds its
 * own. `default` stands where the entity's field holds no number.
 */
export type BudgetAmount = number | { field: string; default?: number }

/**
 * The range an estate wants a `number` kept in, and how near its edge looks
 * worth a look. A value past `max` or under `min` is off track. A value inside
 * the look band (`look`, a share of the bound, such as 0.1 for the last tenth
 * before it) is worth a look, and so is a value whose `forecast` (a `number`
 * field of the same entity, such as the cost forecast to period end) is past
 * the bound. Everything else is on track. Nothing is refused for it.
 */
export interface FieldBudget {
  max?: BudgetAmount
  min?: BudgetAmount
  look?: BudgetAmount
  forecast?: string
}

/** A budget read on one entity: every amount a number, or left out where it has none. */
export interface Bounds {
  max?: number
  min?: number
  look?: number
  forecast?: number
}

/** The three lights, best first. A field marked `light` holds one, or null where its number or its bound is missing. */
export const LIGHTS = ['on_track', 'look', 'off_track'] as const
export type Light = (typeof LIGHTS)[number]

/** How each light is said. */
export const LIGHT_TITLES: Record<Light, string> = { on_track: 'On track', look: 'Look', off_track: 'Off track' }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** An amount read on an entity's fields. */
export function amountOf(amount: BudgetAmount | undefined, fields: Record<string, unknown>): number | undefined {
  if (amount === undefined) return undefined
  if (typeof amount === 'number') return amount
  const v = fields[amount.field]
  return finite(v) ? v : amount.default
}

/** A look band is a share of the bound, more than nothing and less than all of it. */
export const isShare = (v: number | undefined): v is number => v !== undefined && v > 0 && v < 1

/** A budget read on one entity, or null where it holds no bound. */
export function boundsOf(budget: FieldBudget | null | undefined, fields: Record<string, unknown>): Bounds | null {
  if (!budget) return null
  const max = amountOf(budget.max, fields)
  const min = amountOf(budget.min, fields)
  if (max === undefined && min === undefined) return null
  const look = amountOf(budget.look, fields)
  const forecast = budget.forecast ? fields[budget.forecast] : undefined
  return {
    ...(max !== undefined ? { max } : {}),
    ...(min !== undefined ? { min } : {}),
    ...(isShare(look) ? { look } : {}),
    ...(finite(forecast) ? { forecast } : {}),
  }
}

/** Whether a value is past its bounds. A value that is not a number is not judged. */
export function overBudget(value: unknown, bounds: Pick<Bounds, 'max' | 'min'> | null | undefined): boolean {
  if (!bounds || !finite(value)) return false
  return (bounds.max !== undefined && value > bounds.max) || (bounds.min !== undefined && value < bounds.min)
}

/** The light of a value against its bounds: null when the value is not a number or there is no bound. */
export function lightOf(value: unknown, bounds: Bounds | null | undefined): Light | null {
  if (!bounds || !finite(value) || (bounds.max === undefined && bounds.min === undefined)) return null
  if (overBudget(value, bounds)) return 'off_track'
  if (bounds.forecast !== undefined && overBudget(bounds.forecast, bounds)) return 'look'
  if (bounds.look !== undefined) {
    if (bounds.max !== undefined && value >= bounds.max - bounds.look * Math.abs(bounds.max)) return 'look'
    if (bounds.min !== undefined && value <= bounds.min + bounds.look * Math.abs(bounds.min)) return 'look'
  }
  return 'on_track'
}

/** Every field of the entity a budget reads: its bounds, its look band, and its forecast. */
export function budgetReads(budget: FieldBudget): string[] {
  const of = (a: BudgetAmount | undefined) => (a !== undefined && typeof a === 'object' ? [a.field] : [])
  return [...of(budget.max), ...of(budget.min), ...of(budget.look), ...(budget.forecast ? [budget.forecast] : [])]
}

/**
 * The calculation a light field runs: `budget_light` over the value, each
 * bound, the look band, and the forecast, as the entity holds them. So a light
 * is derived, stored, filtered, sorted, and withheld as every calculation is.
 */
export function lightCalculation(of: string, budget: FieldBudget): string {
  const amount = (a: BudgetAmount | undefined) => (a === undefined ? 'null' : typeof a === 'number' ? String(a) : a.default !== undefined ? `coalesce(${a.field}, ${a.default})` : a.field)
  return `budget_light(${of}, ${amount(budget.max)}, ${amount(budget.min)}, ${amount(budget.look)}, ${budget.forecast ?? 'null'})`
}

/** `budget_light` in a calculation: the light of a value against bounds already read. */
export function budgetLight(value: unknown, max: unknown, min: unknown, look: unknown, forecast: unknown): Light | null {
  return lightOf(value, {
    ...(finite(max) ? { max } : {}),
    ...(finite(min) ? { min } : {}),
    ...(finite(look) && isShare(look) ? { look } : {}),
    ...(finite(forecast) ? { forecast } : {}),
  })
}
