// The small drawings every reports page shares: a number's trend as a line,
// how it moved since the edition before, and the mark its tone wears. A tone
// is a shape with a name, never colour alone (ORY-5006).

import { useState, type ReactNode } from 'react'
import { changeOf, type EditionStat } from '../../shared/report.ts'
import { Popover } from './Popover.tsx'

/** How a number moved, as its colour reads it: better, worse, or only moved. */
export type Way = 'good' | 'bad' | 'flat'

/** A number's values across editions as a small line, oldest first, its newest a dot; one value says it is the first. */
export function Spark({ values, way = 'flat', width = 76, height = 22 }: { values: readonly number[]; way?: Way; width?: number; height?: number }) {
  if (values.length < 2) return <span className="rs-one" style={{ width }}>1 edition</span>
  const lo = Math.min(...values)
  const span = Math.max(...values) - lo || 1
  const x = (i: number) => 2 + (i / (values.length - 1)) * (width - 6)
  const y = (v: number) => height - 3 - ((v - lo) / span) * (height - 7)
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')
  const area = `${line} L${x(values.length - 1).toFixed(1)} ${height} L${x(0).toFixed(1)} ${height} Z`
  return (
    <svg className={`rs-spark rs-${way}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <path d={area} className="rs-area" />
      <path d={line} className="rs-line" />
      <circle cx={x(values.length - 1)} cy={y(values.at(-1)!)} r={2.5} className="rs-dot" />
    </svg>
  )
}

/** How a number moved since the edition before, in words and in its tone's colour; `New` where no edition before held it. */
export function Change({ stat }: { stat: Pick<EditionStat, 'value' | 'was' | 'better' | 'decimals' | 'unit' | 'format'> }) {
  const change = changeOf(stat)
  if (!change) return <span className="rs-chip rs-none" title="No edition before held this number">New</span>
  return <span className={`rs-chip rs-${change.tone}`}>{change.text}</span>
}

const MARKS = { good: ['●', 'On track'], warn: ['▲', 'Watch'], bad: ['■', 'Off track'] } as const

/** The mark a judged number wears: a shape and a name for its tone. */
export function ToneMark({ tone }: { tone: EditionStat['tone'] }) {
  if (!tone) return null
  const [shape, name] = MARKS[tone]
  return (
    <span className={`rs-mark rs-tone-${tone}`} title={name}>
      <span aria-hidden>{shape}</span>
      <span className="sr-only">{name}</span>
    </span>
  )
}

/** Which way a number moved, as its spark is coloured. */
export const wayOf = (stat: Pick<EditionStat, 'value' | 'was' | 'better' | 'decimals' | 'unit' | 'format'>): Way => changeOf(stat)?.tone ?? 'flat'

/** A button that opens a menu under it; `items` draws the menu, given how to close it. */
export function MenuButton({ label, className, children, items, width = 240 }: { label: string; className: string; children: ReactNode; items: (close: () => void) => ReactNode; width?: number }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <>
      <button type="button" className={className} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        {children}
      </button>
      {anchor && (
        <Popover anchor={anchor} width={width} menu label={label} onClose={() => setAnchor(null)} className="py-1">
          {items(() => setAnchor(null))}
        </Popover>
      )}
    </>
  )
}
