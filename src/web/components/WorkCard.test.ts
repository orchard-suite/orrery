import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { RunAbout, RunWork } from '../../shared/run-work.ts'
import { WorkCard } from './WorkCard.tsx'

const card = (about: RunAbout, found: RunWork | undefined, owed = false) => renderToStaticMarkup(createElement(WorkCard, { about, found, owed }))
const words = (html: string) => html.replace(/<\/d[td]>|<\/div>/g, '|').replace(/<[^>]+>/g, '').replace(/\|+/g, '|')
const link = (key: string, title: string, url: string | null = `https://work.example.org/${key}`) => ({ blueprint: 'work_item', key, title, url })
const found: RunWork = {
  items: [{ ...link('SHOP-12', 'SHOP-12 Prices load at once'), state: 'not-started', partOf: [link('SHOP-9', 'SHOP-9 Checkout is quick')], decidedIn: [link('d1', 'SHOP-2001 Prices come from one cache')] }],
  unknown: [],
}

describe('the card that says what a run is for', () => {
  it('says why, the work and how it stands, what it is part of, and what decided it, each a link', () => {
    const html = card({ work: ['SHOP-12'], why: 'The cache must exist first.' }, found)
    expect(words(html)).toBe('Why|The cache must exist first.|Work|SHOP-12 (Prices load at once), Not started|Part of|SHOP-9 (Checkout is quick)|Decided in|SHOP-2001 (Prices come from one cache)|')
    for (const key of ['SHOP-12', 'SHOP-9', 'd1']) expect(html).toContain(`href="https://work.example.org/${key}"`)
  })

  it('names once what several pieces of work share', () => {
    const second = { ...found.items[0]!, ...link('SHOP-13', 'SHOP-13 Prices stay fresh') }
    expect(words(card({ work: ['SHOP-12', 'SHOP-13'] }, { ...found, items: [...found.items, second] })).match(/SHOP-9 /g)).toHaveLength(1)
  })

  it('says no work is named where the reader is owed it, and nothing for a run a person makes by hand', () => {
    expect(words(card({}, { items: [], unknown: [] }, true))).toBe('Work|No work named|')
    expect(card({}, { items: [], unknown: [] })).toBe('')
    expect(words(card({ work: ['SHOP-99'] }, { items: [], unknown: ['SHOP-99'] }))).toBe('Work|Work not found. You can see nothing in the catalog called SHOP-99|')
  })

  it('shows only what was sent on a hub that knows no work blueprint', () => {
    expect(card({}, undefined, true)).toBe('')
    expect(words(card({ work: ['SHOP-12'], why: 'Soon.' }, undefined, true))).toBe('Why|Soon.|Work|SHOP-12|')
  })

  it('opens work with no address of its own in the catalog', () => {
    expect(card({ work: ['SHOP-12'] }, { items: [{ ...link('SHOP-12', 'SHOP-12 Prices', null), state: null, partOf: [], decidedIn: [] }], unknown: [] })).toContain('SHOP-12')
  })
})
