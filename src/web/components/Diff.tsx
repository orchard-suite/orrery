// A diff, drawn as one: a line a row, its numbers in the file beside it, its
// sign and its ground saying whether it goes or comes, and the words that
// moved marked inside it. A long line wraps, so nothing to approve is cut off.

import { useMemo, useState } from 'react'
import { diffRows, type DiffKind, type DiffRow } from '../diff.ts'

/** How many lines are drawn before the reader asks for the rest: a plan of thousands stays light. */
const FIRST = 400

const GROUND: Record<DiffKind, string> = { add: 'bg-green/12', remove: 'bg-red/12', same: '', hunk: 'bg-ink-850 text-ink-300', note: 'text-ink-300' }
const SIGN: Partial<Record<DiffKind, { sign: string; look: string; mark: string }>> = {
  add: { sign: '+', look: 'text-green', mark: 'bg-green/30' },
  remove: { sign: '-', look: 'text-red', mark: 'bg-red/30' },
}

const count = (n: number, what: string) => `${n.toLocaleString('en-US')} ${n === 1 ? 'line' : 'lines'} ${what}`

export function DiffView({ text, className = '' }: { text: string; className?: string }) {
  const rows = useMemo(() => diffRows(text), [text])
  const [all, setAll] = useState(false)
  const added = rows.filter((r) => r.kind === 'add').length
  const removed = rows.filter((r) => r.kind === 'remove').length
  const numbered = rows.some((r) => r.kind === 'hunk')
  return (
    <figure aria-label={`A diff: ${count(added, 'added')}, ${count(removed, 'removed')}`} className={`overflow-hidden rounded-lg border border-ink-700 bg-ink-900 font-mono text-[12px] leading-relaxed text-ink-100 ${className}`}>
      <figcaption aria-hidden className="flex gap-3 border-b border-ink-700 px-3 py-1 font-medium">
        <span className="text-green">+{added.toLocaleString('en-US')}</span>
        <span className="text-red">−{removed.toLocaleString('en-US')}</span>
      </figcaption>
      <table className="w-full border-collapse">
        <tbody>
          {(all ? rows : rows.slice(0, FIRST)).map((row, i) => (
            <Row key={i} row={row} numbered={numbered} />
          ))}
        </tbody>
      </table>
      {rows.length > FIRST && (
        <button type="button" onClick={() => setAll((a) => !a)} className="btn btn-ghost m-2 font-sans">
          {all ? `Show the first ${FIRST} lines` : `Show all ${rows.length.toLocaleString('en-US')} lines`}
        </button>
      )}
    </figure>
  )
}

const NUMBER = 'w-px select-none py-px pl-3 text-right align-top whitespace-nowrap tabular-nums text-ink-300'
const LINE = 'whitespace-pre-wrap [overflow-wrap:anywhere] py-px pr-3 align-top'

/** The deepest a wrapped line hangs, in characters, so a narrow window keeps room for its words. */
const HANG_MAX = 12

/** A line that wraps goes on under its own first word, so its indent still reads. */
function hang(text: string) {
  const indent = Math.min(HANG_MAX, text.length - text.trimStart().length)
  return indent ? { paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` } : undefined
}

function Row({ row, numbered }: { row: DiffRow; numbered: boolean }) {
  const sign = SIGN[row.kind]
  if (row.kind === 'hunk' || row.kind === 'note')
    return (
      <tr className={GROUND[row.kind]}>
        <td colSpan={numbered ? 4 : 2} className={`${LINE} pl-3`}>
          {row.text}
        </td>
      </tr>
    )
  return (
    <tr className={GROUND[row.kind]}>
      {numbered && <td className={NUMBER}>{row.was}</td>}
      {numbered && <td className={NUMBER}>{row.now}</td>}
      <td className={`w-px py-px pr-2 pl-3 align-top whitespace-pre ${sign?.look ?? ''}`}>{sign?.sign ?? ' '}</td>
      <td className={LINE}>
        <div style={hang(row.text)}>{sign ? <Marked row={row} look={sign.mark} /> : row.text}</div>
      </td>
    </tr>
  )
}

/** A line's text with the stretches that moved on a stronger ground. */
function Marked({ row, look }: { row: DiffRow; look: string }) {
  let at = 0
  const parts = row.marks.map(([start, end]) => {
    const before = row.text.slice(at, start)
    at = end
    return (
      <span key={start}>
        {before}
        <span className={`rounded-[3px] ${look}`}>{row.text.slice(start, end)}</span>
      </span>
    )
  })
  return (
    <>
      {parts}
      {row.text.slice(at)}
    </>
  )
}
