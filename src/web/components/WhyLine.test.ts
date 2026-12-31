import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { RunAbout, RunWork } from '../../shared/run-work.ts'
import { WhyLine } from './WhyLine.tsx'

const line = (about: RunAbout, found: RunWork | undefined, owed = false) => renderToStaticMarkup(createElement(WhyLine, { about, found, owed }))
const words = (html: string) => html.replace(/<\/(span|button|p)>/g, '|').replace(/<[^>]+>/g, '').replace(/\|+/g, '|')
const link = (key: string, title: string, url: string | null = `https://work.example.org/${key}`) => ({ blueprint: 'work_item', key, title, url })
const found: RunWork = {
  items: [{ ...link('SHOP-12', 'SHOP-12 Prices load at once'), state: 'not-started', partOf: [link('SHOP-9', 'SHOP-9 Checkout is quick')], decidedIn: [link('d1', 'SHOP-2001 Prices come from one cache')] }],
  unknown: [],
}

describe('the line that says what a run is for', () => {
  it('starts shut, on the reason and a link to the work', () => {
    const html = line({ work: ['SHOP-12'], why: 'The cache must exist first.' }, found)
    expect(words(html)).toBe('Why|The cache must exist first.|SHOP-12 (Prices load at once)|')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('href="https://work.example.org/SHOP-12"')
  })

  it('counts the work past the first', () => {
    const second = { ...found.items[0]!, ...link('SHOP-13', 'SHOP-13 Prices stay fresh') }
    expect(words(line({ work: ['SHOP-12', 'SHOP-13'], why: 'Soon.' }, { ...found, items: [...found.items, second] }))).toContain('SHOP-12 (Prices load at once) and 1 more')
  })

  it('says no work is named where the reader is owed it, and nothing for a run a person makes by hand', () => {
    const none = line({ why: 'Soon.' }, { items: [], unknown: [] }, true)
    expect(words(none)).toBe('Why|Soon.|No work named|')
    // Nothing to open, so nothing offers to.
    expect(none).not.toContain('<button')
    expect(line({}, { items: [], unknown: [] })).toBe('')
    expect(words(line({ why: 'Soon.' }, { items: [], unknown: [] }))).toBe('Why|Soon.|')
    expect(words(line({ work: ['SHOP-99'], why: 'Soon.' }, { items: [], unknown: ['SHOP-99'] }))).toContain('Work not found')
  })

  it('shows only what was sent on a hub that knows no work blueprint', () => {
    expect(line({}, undefined, true)).toBe('')
    expect(words(line({ work: ['SHOP-12'], why: 'Soon.' }, undefined, true))).toBe('Why|Soon.|SHOP-12|')
  })
})
