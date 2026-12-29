import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from './components/Markdown.tsx'
import { diffRows, holdsDiff } from './diff.ts'

const told = (text: string) => diffRows(text).map((r) => [r.kind, r.was, r.now, r.text])

describe('a diff read line by line', () => {
  it('reads a sign only in the first column, and numbers each line on its side', () => {
    expect(told('@@ -7,3 +7,3 @@\n images:\n-  - old\n+  - new\n   - api\n')).toEqual([
      ['hunk', null, null, '@@ -7,3 +7,3 @@'],
      ['same', 7, 7, 'images:'],
      ['remove', 8, null, '  - old'],
      ['add', null, 8, '  - new'],
      ['same', 9, 9, '  - api'],
    ])
  })

  it('takes a file header after a hunk as a note, and a removed line that looks like one as removed', () => {
    expect(told('--- a/x\n+++ b/x\n@@ -1 +0,0 @@\n--- old\n--- a/y').map(([kind]) => kind)).toEqual(['note', 'note', 'hunk', 'remove', 'note'])
  })

  it('reads one with no hunk by its signs, with no numbers', () => {
    expect(told('-a\n+b\n c')).toEqual([['remove', null, null, 'a'], ['add', null, null, 'b'], ['same', null, null, 'c']])
  })

  it('marks the words that moved, across lines that wrap anew, and none where the lines are new', () => {
    const marked = (text: string) => diffRows(text).flatMap((r) => r.marks.map(([a, b]) => `${r.kind} ${r.text.slice(a, b)}`))
    expect(marked('-version: 140\n+version: 141')).toEqual(['remove 140', 'add 141'])
    expect(marked('-the crew packs the van\n-at noon\n+the crew packs\n+the van at dawn')).toEqual(['remove noon', 'add dawn'])
    expect(marked('-one two three four\n+five six seven eight')).toEqual([])
  })

  it('is found by its hunk, never in a Terraform plan', () => {
    expect(holdsDiff('diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b')).toBe(true)
    expect(holdsDiff('  + name = "api"\n  - old  = "x"\n')).toBe(false)
  })

  it('is drawn inside Markdown from its fence, whose own marks are gone, and a list stays a list', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: '# Plan\n\n- change `a.yaml`\n\n### change ConfigMap/shop-<hash>\n\n```diff\n@@ -1 +1 @@\n-a: 1\n+a: 2\n```\n' }))
    expect(html).toContain('A diff: 1 line added, 1 line removed')
    expect(html).toMatch(/<li[^>]*>change <code/)
    expect(html).toContain('shop-&lt;hash&gt;')
    expect(html).not.toContain('```')
    expect(html).not.toContain('<pre')
  })
})
