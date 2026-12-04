import { describe, expect, it } from 'vitest'
import { arrange, groupOrder, laidOut, marksOf, partsOf, placed } from './catalog-layout.ts'

const present = ['Zoo', 'Fruit', 'Cloud', 'Apps', 'Office']

describe('the parts of the catalog', () => {
  it('lays the named groups first and the rest by name, while there is no line', () => {
    expect(groupOrder({ order: ['Zoo', 'Fruit'] }, present)).toEqual(['Zoo', 'Fruit', 'Apps', 'Cloud', 'Office'])
  })

  it('puts each section under its line, and a group nothing names in the last section', () => {
    const parts = partsOf({ order: [], sections: [{ title: 'Showcase', sort: 'curated', groups: ['Zoo', 'Cloud'] }, { title: 'The rest', sort: 'name', groups: ['Office', 'Fruit'] }] }, present)
    expect(parts).toEqual([
      { line: null, title: '', sort: 'curated', groups: [] },
      { line: 0, title: 'Showcase', sort: 'curated', groups: ['Zoo', 'Cloud'] },
      { line: 1, title: 'The rest', sort: 'name', groups: ['Apps', 'Fruit', 'Office'] },
    ])
  })

  it('keeps a curated section in its order, with what it does not name after by name', () => {
    expect(partsOf({ order: ['Zoo'], sections: [{ title: '', sort: 'curated', groups: ['Office', 'Cloud'] }] }, present)[1]!.groups).toEqual(['Office', 'Cloud', 'Apps', 'Fruit'])
  })

  it('sits a group named twice where it is named first, and leaves out one that is not present', () => {
    const parts = partsOf({ order: ['Fruit', 'Gone'], sections: [{ title: '', sort: 'curated', groups: ['Fruit', 'Zoo'] }] }, ['Fruit', 'Zoo'])
    expect(parts.map((p) => p.groups)).toEqual([['Fruit'], ['Zoo']])
  })
})

describe('a move among the lines and groups', () => {
  const sections = [{ title: 'Showcase', sort: 'curated' as const, groups: ['Zoo'] }, { title: 'The rest', sort: 'name' as const, groups: ['Apps'] }]
  const marks = marksOf(partsOf({ order: ['Fruit'], sections }, ['Fruit', 'Zoo', 'Apps']))

  it('reads the lines and groups in order', () => {
    expect(marks).toEqual(['group:Fruit', 'line:0', 'group:Zoo', 'line:1', 'group:Apps'])
  })

  it('carries a group into the section it is dropped in', () => {
    const next = placed(marks, 'group:Fruit', 'group:Apps', true)!
    expect(laidOut(next, sections)).toEqual({ order: [], sections: [{ title: 'Showcase', sort: 'curated', groups: ['Zoo'] }, { title: 'The rest', sort: 'name', groups: ['Apps', 'Fruit'] }] })
  })

  it('carries a line with its title and sort, the groups after it joining its section', () => {
    const next = placed(marks, 'line:1', 'line:0', false)!
    expect(laidOut(next, sections)).toEqual({ order: ['Fruit'], sections: [{ title: 'The rest', sort: 'name', groups: [] }, { title: 'Showcase', sort: 'curated', groups: ['Zoo', 'Apps'] }] })
  })

  it('gives the groups of a line taken away to the part above', () => {
    expect(laidOut(marks.filter((m) => m !== 'line:0'), sections)).toEqual({ order: ['Fruit', 'Zoo'], sections: [{ title: 'The rest', sort: 'name', groups: ['Apps'] }] })
  })

  it('moves nothing onto where it stands', () => {
    expect(placed(marks, 'group:Zoo', 'line:0', true)).toBeNull()
    expect(placed(marks, 'group:Zoo', 'group:Zoo', true)).toBeNull()
  })
})

describe('the order of the blueprints', () => {
  const bp = (id: string, group?: string) => ({ id, title: id, ...(group ? { group } : {}) })

  it('goes by the parts, then the order named inside a group, then title, with no group last', () => {
    const list = [bp('loose'), bp('b', 'Fruit'), bp('a', 'Fruit'), bp('z', 'Zoo')]
    const layout = { order: [], sections: [{ title: '', sort: 'curated' as const, groups: ['Zoo'] }], blueprints: { Fruit: ['b'] } }
    expect(arrange(list, layout).map((b) => b.id)).toEqual(['z', 'b', 'a', 'loose'])
  })
})
