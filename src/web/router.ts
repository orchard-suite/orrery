import { useEffect, useMemo, useRef } from 'react'
import { kindOf } from '../shared/input-kinds.ts'
import { entityIdFor } from '../shared/model.ts'
import { useShownHref, visit } from './trail.ts'
import { href, parseRoute, type Route } from '../shared/routes.ts'

/**
 * What an action's form starts from when its link says so:
 * `/actions/{id}?entity=<blueprint>:<key>&input.<name>=<value>`. A number or
 * a boolean input takes its value as typed; a many input takes the name more
 * than once. An entity, the action's or an input's, may be named by its bare
 * key when it holds no colon; a person input's bare key is of the blueprint
 * the estate says a person is. Nothing runs until the person presses Run.
 */
export function startFromSearch(search: string, inputs: Record<string, { type: string; many?: boolean; blueprint?: string | string[] }>, blueprint?: string | string[], person?: string | null): { entity?: string; inputs: Record<string, unknown> } {
  const q = new URLSearchParams(search)
  const inputsGiven = Object.fromEntries(Object.entries(inputs).map(([name]) => [name, q.getAll(`input.${name}`).filter((v) => v !== '')]))
  return startFrom({ entity: q.get('entity'), inputs: inputsGiven }, inputs, blueprint, person)
}

/**
 * What a form starts from, out of values given as text or as the input holds
 * them: a number or a boolean may be typed out, one value may stand for a
 * list, and an entity may be its bare key. A value an input cannot be read
 * from is left out, and so is an input the action does not have.
 */
export function startFrom(given: { entity?: string | null; inputs: Record<string, unknown> }, inputs: Record<string, { type: string; many?: boolean; blueprint?: string | string[] }>, blueprint?: string | string[], person?: string | null): { entity?: string; inputs: Record<string, unknown> } {
  const out: { entity?: string; inputs: Record<string, unknown> } = { inputs: {} }
  // A bare key names an entity only where one blueprint is meant.
  const one = (b: string | string[] | undefined) => (typeof b === 'string' ? b : b?.length === 1 ? b[0] : undefined)
  const entity = given.entity
  const target = one(blueprint)
  if (entity) out.entity = (target && entityIdFor(entity, target)) || entity
  for (const [name, def] of Object.entries(inputs)) {
    const held = given.inputs[name]
    const values = (Array.isArray(held) ? held : [held]).filter((v) => v !== undefined && v !== null && v !== '')
    if (!values.length) continue
    const kind = kindOf(def.type)
    // The one blueprint a bare key is of: the one the input names, or for a person, the one the estate says a person is.
    const of = kind.picks === 'entity' ? (kind.person ? (person ?? undefined) : one(def.blueprint)) : undefined
    const typed = values
      .map((v) => (typeof v !== 'string' ? v : kind.defaultAs === 'number' ? Number(v) : kind.defaultAs === 'toggle' ? v === 'true' : of ? (entityIdFor(v, of) ?? v) : v))
      .filter((v) => typeof v !== 'number' || Number.isFinite(v))
    if (typed.length) out.inputs[name] = def.many ? typed : typed[0]
  }
  return out
}

/**
 * Goes to a route. `replace` takes the place of the one shown, so Back skips
 * it: stepping from one record to the next is one visit. `start` begins a new
 * path for the breadcrumb: the main menu and a jump from the command bar go
 * there, and a link inside a page never does.
 */
export function navigate(route: Route, how: { replace?: boolean; start?: boolean } = {}): void {
  goTo(href(route), route, how)
}

/** Goes to an address of the app as it is written, with all it carries, such as a form filled in. */
export const navigateTo = (address: string): void => goTo(address, parseRoute(new URL(address, location.origin)), {})

function goTo(address: string, route: Route, { replace = false, start = false }: { replace?: boolean; start?: boolean }): void {
  for (const ask of guards) {
    const question = ask(route)
    if (question && !confirm(question)) return
  }
  visit(address, { replace, start })
  dispatchEvent(new PopStateEvent('popstate'))
}

/** The route shown: the trail's step, so a page never draws on a step that is not its own. */
export function useRoute(): Route {
  const shown = useShownHref()
  return useMemo(() => parseRoute(shown ? new URL(shown, location.origin) : location), [shown])
}

export function onLinkClick(event: React.MouseEvent<HTMLAnchorElement>, { start = false }: { start?: boolean } = {}): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
  event.preventDefault()
  navigate(parseRoute(new URL(event.currentTarget.href)), { start })
}

/** What a page asks before a visit takes the person elsewhere: the question, or null to let them go. Null for `to` is the tab closing or reloading. */
type Guard = (to: Route | null) => string | null
const guards = new Set<Guard>()

/**
 * Holds a person on a page that holds changes they have not saved: a visit
 * through `navigate` asks first, and so does the browser before the tab
 * closes or reloads. The browser's own Back is never held.
 */
export function useLeaveGuard(ask: Guard): void {
  const latest = useRef(ask)
  useEffect(() => {
    latest.current = ask
  })
  useEffect(() => {
    const guard: Guard = (to) => latest.current(to)
    const unload = (event: BeforeUnloadEvent) => void (guard(null) && event.preventDefault())
    guards.add(guard)
    addEventListener('beforeunload', unload)
    return () => {
      guards.delete(guard)
      removeEventListener('beforeunload', unload)
    }
  }, [])
}
