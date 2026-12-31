import { readdirSync, readFileSync } from 'node:fs'
import { PAGE_LIMITS } from '@orchard-suite/ui/sprout'
import { describe, expect, it } from 'vitest'
import { parseRoute } from '../shared/routes.ts'
import { declOf, OPENS, PLACES, runAddress, thingAddress } from './sprout-page.ts'

const WEB = 'https://hub.example.org'
const words = (over = {}) => ({ web: WEB, name: (b: unknown) => (b === 'service' ? 'Service' : String(b)), title: 'Checkout', ...over })
const told = (path: string, over = {}) => declOf(parseRoute(new URL(path, WEB)), words(over))

describe('what a page tells Sprout', () => {
  it('names a thing by the address Vantage knows it by', () => {
    expect(told('/entities/service/shop/checkout').things).toEqual([{ kind: 'Service', title: 'Checkout', address: 'catalog/service/shop%2Fcheckout' }])
    expect(thingAddress('service', 'shop/checkout')).toBe('catalog/service/shop%2Fcheckout')
  })

  it('names a run by the address people open it on', () => {
    expect(told('/runs/r1').things).toEqual([{ kind: 'run', title: 'Checkout', address: runAddress(WEB, 'r1') }])
  })

  it('offers a form filled in only to a person who may run it, with the names its inputs go by', () => {
    const action = { id: 'deploy', blueprint: 'service', inputs: { version: { type: 'string' as const }, why: { type: 'string' as const } }, canRun: true }
    expect(told('/actions/deploy', { action }).opens).toBe('/actions/deploy?entity=<kind>:<key>&input.<name>=<value> this form, filled in. Names: version, why')
    expect(told('/actions/deploy', { action: { ...action, canRun: false } }).opens).toBe(OPENS)
  })

  it('names nothing where a page shows no one thing', () => {
    expect(told('/now').things).toEqual([])
    expect(told('/').things).toEqual([])
  })

  it('keeps what it may open whole when a message carries it', () => {
    expect(OPENS.length).toBeLessThanOrEqual(PAGE_LIMITS.words)
  })
})

describe('what Sprout can go to', () => {
  it('offers the hub\'s own pages from every page, each one that is there', () => {
    expect(told('/now').places).toEqual(PLACES)
    expect(PLACES.length).toBeLessThanOrEqual(PAGE_LIMITS.targets)
    expect(PLACES.filter((at) => parseRoute(new URL(at, WEB)).page === 'unknown')).toEqual([])
  })

  it('finds the title of every box, because each is a heading', () => {
    const dir = new URL('./components/', import.meta.url)
    const bare = readdirSync(dir)
      .filter((f) => f.endsWith('.tsx'))
      .flatMap((f) => [...readFileSync(new URL(f, dir), 'utf8').matchAll(/<Panel[^>]*>\s*<div className="[^"]*border-b border-ink-800[^"]*">\s*<Kicker>/g)].map(() => f))
    expect(bare).toEqual([])
  })
})
