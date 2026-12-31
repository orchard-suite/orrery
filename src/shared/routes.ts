import type { GridClause } from './api.ts'
import { readClauses } from './clauses.ts'
import { periodKindOf } from './period.ts'

/**
 * The pages of the web app, as their addresses read: `parseRoute` reads an
 * address into the page it shows, and `href` writes one back. The web app
 * moves between pages through them, and an agent given a link to the hub
 * reads it through them (`open_link`), so a link means one page on both sides.
 */
export type Route =
  /** Self-service: what waits on the reader, what is under way, what finished, and the actions beside them (ORY-5015, ORY-5027). */
  | { page: 'desk' }
  /** The estate as it stands now: the verdict and the sky. */
  | { page: 'now' }
  | { page: 'wall' }
  /** One blueprint's grid; `q` opens it searched for those words, as a search's mentions do, and `filter` narrowed by those conditions in place of the ones it opens with. */
  | { page: 'inventory'; blueprint: string | null; q?: string; filter?: GridClause[] }
  | { page: 'entity'; blueprint: string; key: string }
  | { page: 'activity' }
  /** The Query page, on a saved query; `period` reads it for a report's period, as a report's Open query link opens it. */
  | { page: 'query'; id: string | null; period?: string }
  | { page: 'load' }
  | { page: 'access' }
  | { page: 'security' }
  /** One source, or with none, a shelf of the keys no source holds (`access`: access and personal keys) or the check secrets. */
  | { page: 'sources'; id: string | null; shelf?: 'access' | 'secrets' }
  | { page: 'model'; id: string | null; focus?: string }
  /** `fix` opens a scorecard on one rule of one kind: the entities that fail it, at the level it holds them back from. `lens` asks for the reader's own or everything they may see, over the page's own choice. */
  | { page: 'scorecards'; id: string | null; fix?: { kind: string; rule: string }; lens?: 'yours' | 'wide' }
  /** One action's own page. */
  | { page: 'actions'; id: string }
  | { page: 'action-run'; id: string }
  /** One batch: every entity it ran on, how each stands, and what each showed. */
  | { page: 'action-batch'; id: string }
  /** One change set: every run it holds, grouped by action and inputs, how each stands, and its one decision. */
  | { page: 'action-set'; id: string }
  /** The schedules the reader may see; `id` opens one of them, with every firing it made. */
  | { page: 'action-schedules'; id?: string | null }
  | { page: 'action-insights' }
  | { page: 'search' }
  /** Everything the reader starred, across every blueprint, as one table. */
  | { page: 'favorites' }
  /** The ground under a blueprint's planet: its entities, each with its numbers and budgets. `key` opens one of them. */
  | { page: 'ground'; blueprint: string | null; key?: string }
  /**
   * The map of an entity that holds others: a program, its parts, the places its things are in, and its plots. With no
   * blueprint, every entity a map can be drawn of. `at` narrows it to one place, and null to what is placed nowhere;
   * `plot` then opens one plot there, or `kind` the things of one blueprint that lie open there.
   */
  | { page: 'map'; blueprint: string | null; key?: string; at?: string | null; plot?: string; kind?: string }
  /** Home: the reports the reader may see, the newest editions, and their own (ORY-5027). */
  | { page: 'reports' }
  /** One report: its newest edition, or `edition`, or the newest revision of `period`, beside `compare` or `comparePeriod`; or the preview a run drew. */
  | { page: 'report'; key: string; edition?: number; compare?: number; period?: string; comparePeriod?: string; preview?: string; /** The headline number whose drill is open, by its name. */ number?: string }
  /** A report's layout changed on a page of its own beside the edition it would draw; with no key, a new report. */
  /** A report's editor; a new one may start from a saved query (`from`). */
  | { page: 'report-edit'; key: string | null; from?: string }
  /** An address that names no page. It is said to be wrong, never answered with another page. */
  | { page: 'unknown'; path: string }

export function parseRoute({ pathname, search }: { pathname: string; search: string }): Route {
  const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
  switch (parts[0]) {
    case 'inventory': {
      const asked = new URLSearchParams(search)
      const q = asked.get('q')
      const filter = readClauses(asked.get('filter'))
      return { page: 'inventory', blueprint: parts[1] ?? null, ...(q && parts[1] ? { q } : {}), ...(filter && parts[1] ? { filter } : {}) }
    }
    case 'entities':
      if (parts[1] && parts[2] !== undefined) return { page: 'entity', blueprint: parts[1], key: parts.slice(2).join('/') }
      return { page: 'inventory', blueprint: parts[1] ?? null }
    case 'activity':
    case 'timeline':
      return { page: 'activity' }
    case 'query': {
      const period = new URLSearchParams(search).get('period')
      return { page: 'query', id: parts[1] ?? null, ...(period && parts[1] ? { period } : {}) }
    }
    case 'load':
      return { page: 'load' }
    case 'access':
      return { page: 'access' }
    case 'security':
      return { page: 'security' }
    case 'blueprints':
      return { page: 'model', id: parts[1] ?? null }
    case 'sources': {
      const shelf = new URLSearchParams(search).get('shelf')
      return !parts[1] && (shelf === 'access' || shelf === 'secrets') ? { page: 'sources', id: null, shelf } : { page: 'sources', id: parts[1] ?? null }
    }
    case 'model': {
      const focus = new URLSearchParams(search).get('focus')
      return focus && !parts[1] ? { page: 'model', id: null, focus } : { page: 'model', id: parts[1] ?? null }
    }
    case 'scorecards': {
      const q = new URLSearchParams(search)
      const kind = q.get('kind')
      const rule = q.get('rule')
      const lens = q.get('lens')
      const asked: { lens?: 'yours' | 'wide' } = lens === 'yours' || lens === 'wide' ? { lens } : {}
      return parts[1] && kind && rule ? { page: 'scorecards', id: parts[1], fix: { kind, rule }, ...asked } : { page: 'scorecards', id: parts[1] ?? null, ...asked }
    }
    case 'actions':
      if (parts[1] === 'runs' && parts[2]) return { page: 'action-run', id: parts[2] }
      if (parts[1] === 'batches' && parts[2]) return { page: 'action-batch', id: parts[2] }
      if (parts[1] === 'sets' && parts[2]) return { page: 'action-set', id: parts[2] }
      if (parts[1] === 'schedules') return { page: 'action-schedules', id: parts[2] ?? null }
      if (parts[1] === 'insights') return { page: 'action-insights' }
      return parts[1] ? { page: 'actions', id: parts[1] } : { page: 'desk' }
    // A run's id straight after `runs`, as people and agents write it by hand from the API's own words.
    case 'runs':
      return parts[1] ? { page: 'action-run', id: parts[1] } : { page: 'desk' }
    case 'now':
      return { page: 'now' }
    case 'wall':
      return { page: 'wall' }
    case 'search':
      return { page: 'search' }
    case 'favorites':
      return { page: 'favorites' }
    case 'ground':
      if (parts[1] && parts[2] !== undefined) return { page: 'ground', blueprint: parts[1], key: parts.slice(2).join('/') }
      return { page: 'ground', blueprint: parts[1] ?? null }
    case 'reports': {
      const q = new URLSearchParams(search)
      if (!parts[1]) return q.has('new') ? { page: 'report-edit', key: null, ...(q.get('from') ? { from: q.get('from')! } : {}) } : { page: 'reports' }
      if (q.has('edit')) return { page: 'report-edit', key: parts.slice(1).join('/') }
      const number = (name: string) => (Number.isInteger(Number(q.get(name))) && Number(q.get(name)) > 0 ? { [name]: Number(q.get(name)) } : {})
      const key = (name: string, as: string) => (periodKindOf(q.get(name) ?? '') ? { [as]: q.get(name)! } : {})
      return { page: 'report', key: parts.slice(1).join('/'), ...number('edition'), ...number('compare'), ...key('period', 'period'), ...key('against', 'comparePeriod'), ...(q.get('preview') ? { preview: q.get('preview')! } : {}), ...(q.get('number') ? { number: q.get('number')! } : {}) }
    }
    case 'map': {
      if (!parts[1] || parts[2] === undefined) return { page: 'map', blueprint: null }
      const route: Route = { page: 'map', blueprint: parts[1], key: parts.slice(2).join('/') }
      const q = new URLSearchParams(search)
      const at = q.has('nowhere') ? null : (q.get('at') ?? '')
      if (at === '') return route
      const plot = q.get('plot')
      const kind = q.get('kind')
      return { ...route, at, ...(plot ? { plot } : kind ? { kind } : {}) }
    }
    case undefined:
      return { page: 'reports' }
    default:
      return { page: 'unknown', path: `${pathname}${search}` }
  }
}

export function href(route: Route): string {
  switch (route.page) {
    case 'desk':
      return '/actions'
    case 'now':
      return '/now'
    case 'wall':
      return '/wall'
    case 'inventory': {
      if (!route.blueprint) return '/inventory'
      const q = [...(route.q ? [`q=${encodeURIComponent(route.q)}`] : []), ...(route.filter ? [`filter=${encodeURIComponent(JSON.stringify(route.filter))}`] : [])]
      return `/inventory/${encodeURIComponent(route.blueprint)}${q.length ? `?${q.join('&')}` : ''}`
    }
    case 'entity':
      return `/entities/${encodeURIComponent(route.blueprint)}/${route.key.split('/').map(encodeURIComponent).join('/')}`
    case 'activity':
      return '/activity'
    case 'query':
      if (!route.id) return '/query'
      return `/query/${encodeURIComponent(route.id)}${route.period ? `?period=${encodeURIComponent(route.period)}` : ''}`
    case 'load':
      return '/load'
    case 'access':
      return '/access'
    case 'security':
      return '/security'
    case 'sources':
      if (route.id) return `/sources/${encodeURIComponent(route.id)}`
      return route.shelf ? `/sources?shelf=${route.shelf}` : '/sources'
    case 'model':
      if (route.id) return `/model/${encodeURIComponent(route.id)}`
      return route.focus ? `/model?focus=${encodeURIComponent(route.focus)}` : '/model'
    case 'scorecards': {
      const q = new URLSearchParams(route.id && route.fix ? route.fix : {})
      if (route.lens) q.set('lens', route.lens)
      const path = route.id ? `/scorecards/${encodeURIComponent(route.id)}` : '/scorecards'
      return q.size ? `${path}?${q}` : path
    }
    case 'actions':
      return `/actions/${encodeURIComponent(route.id)}`
    case 'action-run':
      return `/actions/runs/${encodeURIComponent(route.id)}`
    case 'action-batch':
      return `/actions/batches/${encodeURIComponent(route.id)}`
    case 'action-set':
      return `/actions/sets/${encodeURIComponent(route.id)}`
    case 'action-schedules':
      return route.id ? `/actions/schedules/${encodeURIComponent(route.id)}` : '/actions/schedules'
    case 'action-insights':
      return '/actions/insights'
    case 'search':
      return '/search'
    case 'favorites':
      return '/favorites'
    case 'ground':
      if (!route.blueprint) return '/ground'
      return `/ground/${encodeURIComponent(route.blueprint)}${route.key ? `/${route.key.split('/').map(encodeURIComponent).join('/')}` : ''}`
    case 'reports':
      return '/'
    case 'unknown':
      return route.path
    case 'report-edit':
      return route.key ? `/reports/${encodeURIComponent(route.key)}?edit` : `/reports?new${route.from ? `&from=${encodeURIComponent(route.from)}` : ''}`
    case 'report': {
      const q = new URLSearchParams()
      if (route.preview) q.set('preview', route.preview)
      if (route.edition) q.set('edition', String(route.edition))
      if (route.compare) q.set('compare', String(route.compare))
      if (route.period) q.set('period', route.period)
      if (route.comparePeriod) q.set('against', route.comparePeriod)
      if (route.number) q.set('number', route.number)
      return `/reports/${encodeURIComponent(route.key)}${q.size ? `?${q}` : ''}`
    }
    case 'map': {
      if (!route.blueprint || route.key === undefined) return '/map'
      const path = `/map/${encodeURIComponent(route.blueprint)}/${route.key.split('/').map(encodeURIComponent).join('/')}`
      if (route.at === undefined) return path
      const q = new URLSearchParams()
      if (route.at === null) q.set('nowhere', '')
      else q.set('at', route.at)
      if (route.plot) q.set('plot', route.plot)
      else if (route.kind) q.set('kind', route.kind)
      return `${path}?${q.toString().replace(/^nowhere=(&|$)/, 'nowhere$1')}`
    }
  }
}
