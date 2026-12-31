// What each page of the app tells Sprout, in one place: the thing it shows,
// how its lists narrow, and which addresses take the person further. Sprout
// reads the thing itself with Orrery's own tools, as the person, so a page
// says only what is on it and never what it holds. The panel adds what it
// finds drawn: the headings, the parts that open, and the words selected.
// A page with no line here does not compile.

import type { PageDecl, PageThing } from '@orchard-suite/ui/sprout'
import type { ActionView } from '../shared/api.ts'
import { REPORT_BLUEPRINT, type BlueprintNamer } from '../shared/model.ts'
import { href, type Route } from '../shared/routes.ts'

/** What a page's line may name beside its address. */
export interface SproutPageWords {
  /** The hub's address for people. */
  web: string
  name: BlueprintNamer
  /** What the page is called on the trail. */
  title: string
  /** The action whose form the page shows, once it is read. */
  action?: Pick<ActionView, 'id' | 'inputs' | 'blueprint' | 'canRun'> | undefined
}

/** The address Vantage knows a thing of the catalog by. */
export const thingAddress = (blueprint: string, key: string): string => `catalog/${encodeURIComponent(blueprint)}/${encodeURIComponent(key)}`
/** The address people open a run on, which is how Vantage knows it. */
export const runAddress = (web: string, id: string): string => `${web}${href({ page: 'action-run', id })}`

/** The addresses Sprout may open from any page. */
export const OPENS = '/entities/<kind>/<key> a thing; /inventory/<kind>?q=<words>&filter=[{"field":"team","op":"eq","value":"x"}] a list; /actions/<id>?entity=<kind>:<key>&input.<name>=<value> a form filled in'

/** The hub's own pages, which Sprout may open from any other. */
export const PLACES = ['/reports', '/actions', '/actions/schedules', '/actions/insights', '/now', '/ground', '/map', '/scorecards', '/model', '/inventory', '/query', '/activity', '/favorites', '/load', '/sources', '/access', '/security'] as const

/** The same form, filled in: its own address, and the names its inputs go by. */
function formOpens(action: NonNullable<SproutPageWords['action']>): string {
  const target = action.blueprint ? 'entity=<kind>:<key>&' : ''
  const names = Object.keys(action.inputs)
  return `/actions/${action.id}?${target}input.<name>=<value> this form, filled in${names.length ? `. Names: ${names.join(', ')}` : ''}`
}

type Declared = { things?: (Omit<PageThing, 'title'> & { title?: string })[]; filters?: Record<string, string>; opens?: string }
type Declare<P extends Route['page']> = (route: Extract<Route, { page: P }>, words: SproutPageWords) => Declared

/** A page that is one thing known by its own address, such as a saved query. */
const one = (kind: string): ((route: Route, words: SproutPageWords) => Declared) => (route, { web }) => ({ things: [{ kind, address: `${web}${href(route)}` }] })
const plain = (): Declared => ({})

const DECLARED: { [P in Route['page']]: Declare<P> } = {
  desk: plain,
  now: plain,
  wall: plain,
  activity: plain,
  load: plain,
  access: plain,
  security: plain,
  search: plain,
  favorites: plain,
  reports: plain,
  unknown: plain,
  'action-insights': plain,
  inventory: (route) => (route.blueprint ? { things: [{ kind: 'list' }], filters: { Everything: href({ page: 'inventory', blueprint: route.blueprint, filter: [] }) } } : {}),
  entity: (route, { name }) => ({ things: [{ kind: name(route.blueprint), address: thingAddress(route.blueprint, route.key) }] }),
  ground: (route, { name }) => (route.blueprint && route.key !== undefined ? { things: [{ kind: name(route.blueprint), address: thingAddress(route.blueprint, route.key) }] } : {}),
  map: (route, { name }) => (route.blueprint && route.key !== undefined ? { things: [{ kind: name(route.blueprint), address: thingAddress(route.blueprint, route.key) }] } : {}),
  query: (route, words) => (route.id ? one('saved query')(route, words) : {}),
  sources: (route, words) => (route.id ? one('source')(route, words) : {}),
  model: (route) => (route.id ? { things: [{ kind: 'kind of thing' }] } : {}),
  scorecards: (route, words) => ({
    ...(route.id ? one('scorecard')({ page: 'scorecards', id: route.id }, words) : {}),
    filters: { Yours: href({ ...route, lens: 'yours' }), 'Everything you may see': href({ ...route, lens: 'wide' }) },
  }),
  actions: (route, words) => ({ ...one('self-service form')(route, words), ...(words.action?.canRun ? { opens: formOpens(words.action) } : {}) }),
  'action-run': one('run'),
  'action-batch': one('batch of runs'),
  'action-set': one('change set'),
  'action-schedules': (route, words) => (route.id ? one('schedule')(route, words) : {}),
  report: (route) => ({ things: [{ kind: 'report', address: thingAddress(REPORT_BLUEPRINT, route.key) }] }),
  'report-edit': (route) => (route.key ? { things: [{ kind: 'report', address: thingAddress(REPORT_BLUEPRINT, route.key) }] } : {}),
}

/** What the page tells Sprout. */
export function declOf(route: Route, words: SproutPageWords): PageDecl {
  // The table holds one line for every page, each for that page's own route.
  const declare = DECLARED[route.page] as Declare<Route['page']>
  const { things = [], filters = {}, opens = OPENS } = declare(route, words)
  return { things: things.map((t) => ({ ...t, title: t.title ?? words.title })), acts: ['go', 'mark', 'panel', 'filter', 'open'], filters, opens, places: PLACES }
}
