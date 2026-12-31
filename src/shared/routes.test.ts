import { describe, expect, it } from 'vitest'
import { href, parseRoute, type Route } from './routes.ts'

const at = (url: string) => parseRoute(new URL(url, 'http://hub'))

describe('the model route', () => {
  it('carries the blueprint to open on the graph', () => {
    expect(at('/model?focus=k8s_pod')).toEqual({ page: 'model', id: null, focus: 'k8s_pod' })
    expect(href({ page: 'model', id: null, focus: 'k8s_pod' })).toBe('/model?focus=k8s_pod')
  })

  it('browses a catalog when the path names one, whatever the query says', () => {
    expect(at('/model/service?focus=team')).toEqual({ page: 'model', id: 'service' })
    expect(href({ page: 'model', id: 'service', focus: 'team' })).toBe('/model/service')
  })

  it('is the whole model with neither', () => {
    expect(at('/model')).toEqual({ page: 'model', id: null })
    expect(href({ page: 'model', id: null })).toBe('/model')
  })
})

describe('the ground route', () => {
  it('lists the grounds, opens one blueprint\'s, and opens one entity on it', () => {
    expect(at('/ground')).toEqual({ page: 'ground', blueprint: null })
    expect(at('/ground/repository')).toEqual({ page: 'ground', blueprint: 'repository' })
    expect(at('/ground/repository/billing')).toEqual({ page: 'ground', blueprint: 'repository', key: 'billing' })
  })

  it('round-trips a key that holds a slash', () => {
    const route = { page: 'ground' as const, blueprint: 'repository', key: 'acme/billing api' }
    expect(href(route)).toBe('/ground/repository/acme/billing%20api')
    expect(at(href(route))).toEqual(route)
    expect(href({ page: 'ground', blueprint: null })).toBe('/ground')
  })
})

describe('the map route', () => {
  it('lists the maps, and opens a holder\'s planet', () => {
    expect(at('/map')).toEqual({ page: 'map', blueprint: null })
    expect(at('/map/program/803')).toEqual({ page: 'map', blueprint: 'program', key: '803' })
  })

  it('round-trips a place, a plot on it, and a kind of open ground on it', () => {
    for (const route of [
      { page: 'map' as const, blueprint: 'program', key: 'acme/one', at: 'Prod' },
      { page: 'map' as const, blueprint: 'program', key: '803', at: 'Pre prod', plot: 'web/api' },
      { page: 'map' as const, blueprint: 'program', key: '803', at: 'Prod', kind: 'database' },
    ])
      expect(at(href(route))).toEqual(route)
    expect(href({ page: 'map', blueprint: 'program', key: '803', at: 'Prod', plot: 'api' })).toBe('/map/program/803?at=Prod&plot=api')
  })

  it('says what is placed nowhere apart from any place', () => {
    const route = { page: 'map' as const, blueprint: 'program', key: '803', at: null, plot: 'library' }
    expect(href(route)).toBe('/map/program/803?nowhere&plot=library')
    expect(at(href(route))).toEqual(route)
    expect(at('/map/program/803?nowhere')).toEqual({ page: 'map', blueprint: 'program', key: '803', at: null })
  })

  it('reads an empty place as the planet', () => {
    expect(at('/map/program/803?at=')).toEqual({ page: 'map', blueprint: 'program', key: '803' })
  })
})

describe('the scorecards route', () => {
  it('opens a scorecard on one rule of one kind, and round-trips it', () => {
    expect(at('/scorecards/secure?kind=azure_app_service&rule=https_only')).toEqual({ page: 'scorecards', id: 'secure', fix: { kind: 'azure_app_service', rule: 'https_only' } })
    expect(href({ page: 'scorecards', id: 'secure', fix: { kind: 'azure_app_service', rule: 'https_only' } })).toBe('/scorecards/secure?kind=azure_app_service&rule=https_only')
  })

  it('ignores a half-given fix and a fix with no scorecard', () => {
    expect(at('/scorecards/secure?rule=https_only')).toEqual({ page: 'scorecards', id: 'secure' })
    expect(at('/scorecards?kind=a&rule=b')).toEqual({ page: 'scorecards', id: null })
  })

  it('carries the lens asked for beside a fix, and drops one it does not know', () => {
    expect(at('/scorecards?lens=wide')).toEqual({ page: 'scorecards', id: null, lens: 'wide' })
    expect(href({ page: 'scorecards', id: null, lens: 'wide' })).toBe('/scorecards?lens=wide')
    const fixed = { page: 'scorecards' as const, id: 'secure', fix: { kind: 'svc', rule: 'ci' }, lens: 'yours' as const }
    expect(at(href(fixed))).toEqual(fixed)
    expect(at('/scorecards/secure?lens=everything')).toEqual({ page: 'scorecards', id: 'secure' })
  })
})

describe('the search route', () => {
  it('round-trips', () => {
    expect(at('/search')).toEqual({ page: 'search' })
    expect(href({ page: 'search' })).toBe('/search')
  })
})

describe('the front page', () => {
  it('is the reports, at the root and at their old address', () => {
    expect(at('/')).toEqual({ page: 'reports' })
    expect(at('/reports')).toEqual({ page: 'reports' })
    expect(href({ page: 'reports' })).toBe('/')
  })

  it('puts self-service at the actions address', () => {
    expect(at('/actions')).toEqual({ page: 'desk' })
    expect(href({ page: 'desk' })).toBe('/actions')
  })

  it('keeps Now at an address of its own, and an action at its own', () => {
    expect(at('/now')).toEqual({ page: 'now' })
    expect(href({ page: 'now' })).toBe('/now')
    expect(at('/actions/restart')).toEqual({ page: 'actions', id: 'restart' })
    expect(href({ page: 'actions', id: 'restart' })).toBe('/actions/restart')
  })
})

describe('a run', () => {
  it('opens at its own address, and at the short one written by hand', () => {
    expect(at('/actions/runs/0f3a')).toEqual({ page: 'action-run', id: '0f3a' })
    expect(at('/runs/0f3a')).toEqual({ page: 'action-run', id: '0f3a' })
    expect(href(at('/runs/0f3a'))).toBe('/actions/runs/0f3a')
    expect(at('/runs')).toEqual({ page: 'desk' })
  })
})

describe('an address that names no page', () => {
  it('is said to be unknown, never another page, and keeps its address', () => {
    expect(at('/nowhere/at-all?x=1')).toEqual({ page: 'unknown', path: '/nowhere/at-all?x=1' })
    expect(href(at('/nowhere/at-all?x=1'))).toBe('/nowhere/at-all?x=1')
  })
})

describe('the sources route', () => {
  it('opens a shelf of keys or secrets when no source is named', () => {
    expect(at('/sources?shelf=access')).toEqual({ page: 'sources', id: null, shelf: 'access' })
    expect(href({ page: 'sources', id: null, shelf: 'secrets' })).toBe('/sources?shelf=secrets')
  })

  it('opens the source when one is named, and drops a shelf it does not know', () => {
    expect(at('/sources/k8s?shelf=access')).toEqual({ page: 'sources', id: 'k8s' })
    expect(at('/sources?shelf=other')).toEqual({ page: 'sources', id: null })
    expect(href({ page: 'sources', id: 'k8s', shelf: 'access' })).toBe('/sources/k8s')
  })
})

describe('the report route', () => {
  it('carries the headline number whose drill is open', () => {
    expect(at('/reports/ops-weekly?period=2026-W50&number=missed')).toEqual({ page: 'report', key: 'ops-weekly', period: '2026-W50', number: 'missed' })
    expect(href({ page: 'report', key: 'ops-weekly', period: '2026-W50', number: 'missed' })).toBe('/reports/ops-weekly?period=2026-W50&number=missed')
  })
})

describe('the Query page', () => {
  it('keeps the report period an Open query link reads the saved query for', () => {
    const link = href({ page: 'query', id: 'q_8f2c', period: '2026-11' })
    expect(link).toBe('/query/q_8f2c?period=2026-11')
    expect(at(link)).toEqual({ page: 'query', id: 'q_8f2c', period: '2026-11' })
    expect(at('/query?period=2026-11')).toEqual({ page: 'query', id: null })
  })
})

describe('the catalog route', () => {
  it('opens a grid searched for words, as a search\'s mentions do', () => {
    expect(at('/inventory/service?q=ada%20marsh')).toEqual({ page: 'inventory', blueprint: 'service', q: 'ada marsh' })
    expect(href({ page: 'inventory', blueprint: 'service', q: 'ada marsh' })).toBe('/inventory/service?q=ada%20marsh')
    expect(at('/inventory/service')).toEqual({ page: 'inventory', blueprint: 'service' })
  })

  it('opens a grid narrowed by the conditions its address carries', () => {
    const route: Route = { page: 'inventory', blueprint: 'service', q: 'web', filter: [{ field: 'team', op: 'eq', value: 'platform & co', not: true }] }
    expect(at(href(route))).toEqual(route)
    expect(at(href({ page: 'inventory', blueprint: 'service', filter: [] }))).toEqual({ page: 'inventory', blueprint: 'service', filter: [] })
  })

  it('opens the grid as it is when what the address carries is no condition', () => {
    for (const filter of ['nonsense', '{}', '[{"field":"team"}]', '[{"field":"team","op":"drop","value":"x"}]'])
      expect(at(`/inventory/service?filter=${encodeURIComponent(filter)}`)).toEqual({ page: 'inventory', blueprint: 'service' })
  })
})
