// A JSON value drawn as a tree: folded to its size until it is opened, then
// each key, string, number, and literal in the theme's own colours, with each
// object and array inside it folding on its own.

import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { sizeOf, type JsonTree } from '../json.ts'
import { CopyButton } from './ui.tsx'

/** How deep a tree opens by itself when it is opened: deeper objects and arrays stay folded to their size. */
const OPEN_DEPTH = 2

/** A tree, folded until its reader opens it. `what` names it to a screen reader and on the copy button. */
export function JsonView({ value, what }: { value: JsonTree; what: string }) {
  const [open, setOpen] = useState(false)
  const text = JSON.stringify(value, null, 2)
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-h-6 min-w-0 items-center gap-1.5 rounded-sm py-0.5 text-left text-ink-200 hover:text-ink-50">
          <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-ink-400 ${open ? 'rotate-90' : ''}`} />
          <span className="font-mono text-[12px]">{Array.isArray(value) ? '[ … ]' : '{ … }'}</span>
          <span className="text-[12px] text-ink-400">{sizeOf(value)}</span>
          <span className="sr-only">{open ? `Fold ${what}` : `Open ${what}`}</span>
        </button>
        <CopyButton text={text} what={what} className="ml-auto" />
      </div>
      {open && (
        <div role="tree" aria-label={what} className="mt-1 overflow-x-auto rounded-md border border-ink-800 bg-ink-950 px-3 py-2 font-mono text-[12px] leading-relaxed">
          <Node value={value} depth={0} last />
        </div>
      )}
    </div>
  )
}

/** One value, after its key where it has one. An object or an array folds; a comma follows every value but the last. */
function Node({ name, value, depth, last }: { name?: string; value: unknown; depth: number; last: boolean }) {
  const key = name === undefined ? null : (
    <>
      <span className="text-orbit">{JSON.stringify(name)}</span>
      <span className="text-ink-400">: </span>
    </>
  )
  const comma = last ? null : <span className="text-ink-400">,</span>
  if (value === null || typeof value !== 'object') {
    return (
      <div role="treeitem" aria-selected={false} className="whitespace-pre-wrap break-words">
        {key}
        <Literal value={value} />
        {comma}
      </div>
    )
  }
  const tree = value as JsonTree
  const entries: [string | undefined, unknown][] = Array.isArray(tree) ? tree.map((v) => [undefined, v]) : Object.entries(tree)
  const [opening, closing] = Array.isArray(tree) ? ['[', ']'] : ['{', '}']
  if (!entries.length) {
    return (
      <div role="treeitem" aria-selected={false}>
        {key}
        <span className="text-ink-400">{opening + closing}</span>
        {comma}
      </div>
    )
  }
  const inner = entries.map(([k, v], i) => <Node key={k ?? i} name={k} value={v} depth={depth + 1} last={i === entries.length - 1} />)
  if (depth === 0) {
    return (
      <div>
        <span className="text-ink-400">{opening}</span>
        <div role="group" className="ml-1 border-l border-ink-800 pl-4">
          {inner}
        </div>
        <span className="text-ink-400">{closing}</span>
      </div>
    )
  }
  return (
    <details role="treeitem" aria-selected={false} open={depth < OPEN_DEPTH} className="[&[open]>summary>span:last-child]:hidden">
      <summary className="cursor-pointer list-none rounded-sm hover:bg-ink-850 [&::-webkit-details-marker]:hidden">
        {key}
        <span className="text-ink-400">{opening}</span>
        <span className="text-ink-400">
          {' '}
          <span className="font-sans text-[12px]">{sizeOf(tree)}</span> {closing}
          {comma}
        </span>
      </summary>
      <div role="group" className="ml-1 border-l border-ink-800 pl-4">
        {inner}
      </div>
      <span className="text-ink-400">{closing}</span>
      {comma}
    </details>
  )
}

/** A string, a number, a boolean, or null, each in its own colour. */
function Literal({ value }: { value: unknown }) {
  if (typeof value === 'string') return <span className="text-green">{JSON.stringify(value)}</span>
  if (typeof value === 'number') return <span className="text-amber">{String(value)}</span>
  return <span className="text-ansi-magenta">{String(value)}</span>
}
