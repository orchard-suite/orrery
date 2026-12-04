// A plan a run was asked with, drawn: the sentence that counts it, a bar of
// how it splits, and one card a thing, riskiest first. Folded, it is a chip a
// kind of change. Each act is a sign and a word, never its colour alone.

import { Fragment, useState } from 'react'
import { PLANNED_VERB, plannedCounts, plannedOrder, plannedText, type PartHow, type Planned, type PlannedAct } from '../../shared/planned.ts'

/** Each act as a sign, a word, and its token colours: the text, the fill, and a tinted ground. Whole class names, so the stylesheet keeps each one. */
export const ACT: Record<PlannedAct, { sign: string; word: string; text: string; fill: string; ground: string }> = {
  remove: { sign: '−', word: 'remove', text: 'text-red', fill: 'bg-red', ground: 'bg-red/12 border-red/35' },
  replace: { sign: '±', word: 'replace', text: 'text-amber', fill: 'bg-amber', ground: 'bg-amber/12 border-amber/35' },
  change: { sign: '~', word: 'change', text: 'text-orbit', fill: 'bg-orbit', ground: 'bg-orbit/12 border-orbit/35' },
  add: { sign: '+', word: 'add', text: 'text-green', fill: 'bg-green', ground: 'bg-green/12 border-green/35' },
  import: { sign: '⇣', word: 'take in', text: 'text-ink-200', fill: 'bg-ink-400', ground: 'bg-ink-800 border-ink-600' },
}

const HOW: Record<PartHow, string> = { added: 'added', removed: 'removed', changed: 'changed', later: 'known after it runs', replaces: 'forces replacement' }

/** The counts as chips, one a kind of change: "−1 ±1 +3", each named for a screen reader. */
export function PlannedChips({ planned }: { planned: Planned }) {
  const counts = plannedCounts(planned)
  if (!counts.length) return <span className="text-[12px] text-ink-300">Changes nothing</span>
  return (
    <span className="flex flex-wrap items-center gap-1.5" aria-label={plannedText(planned)}>
      {counts.map(([act, n]) => (
        <span key={act} aria-hidden className={`rounded-md border px-1.5 py-px font-mono text-[12px] font-medium ${ACT[act].ground} ${ACT[act].text}`}>
          {ACT[act].sign}
          {n.toLocaleString('en-US')}
        </span>
      ))}
    </span>
  )
}

/** How many cards show before the reader asks for the rest: a plan of hundreds stays light. */
const FIRST = 25

/** The plan whole: the sentence, the bar, and each thing as a card. */
export function PlannedView({ planned }: { planned: Planned }) {
  const [all, setAll] = useState(false)
  const counts = plannedCounts(planned)
  const items = plannedOrder(planned)
  const total = items.length
  const shown = all ? items : items.slice(0, FIRST)
  return (
    <div className="space-y-4">
      <p className="font-serif text-[26px] leading-tight text-ink-50 md:text-[30px]">
        {counts.length === 0
          ? 'It changes nothing.'
          : counts.map(([act, n], i) => (
              <Fragment key={act}>
                {i === 0 ? cap(PLANNED_VERB[act]) : PLANNED_VERB[act]} <span className={`font-sans text-[0.85em] font-medium ${ACT[act].text}`}>{n.toLocaleString('en-US')}</span>
                {i < counts.length - 2 ? ', ' : i === counts.length - 2 ? (counts.length > 2 ? ', and ' : ' and ') : '.'}
              </Fragment>
            ))}
      </p>
      {counts.length > 0 && (
        <div className="max-w-xl space-y-1.5">
          <div aria-hidden className="flex h-2 gap-[3px] overflow-hidden rounded-full">
            {counts.map(([act, n]) => (
              <span key={act} className={ACT[act].fill} style={{ flexGrow: n, flexBasis: 0, minWidth: '0.5rem' }} />
            ))}
          </div>
          <div aria-hidden className="flex flex-wrap gap-x-4 text-[12px] text-ink-300">
            {counts.map(([act, n]) => (
              <span key={act}>
                {n.toLocaleString('en-US')} {ACT[act].word}
              </span>
            ))}
          </div>
        </div>
      )}
      {total > 0 && (
        <ul aria-label="What it plans to change" className="grid gap-2">
          {shown.map((item, i) => (
            <li key={i} className="grid grid-cols-1 items-start gap-x-4 gap-y-2 rounded-lg border border-ink-800 bg-ink-900 px-4 py-3 sm:grid-cols-[6.5rem_minmax(0,1fr)]">
              <span className={`justify-self-start rounded-md border px-2 py-0.5 text-[12px] font-medium sm:justify-self-stretch sm:text-center ${ACT[item.act].ground} ${ACT[item.act].text}`}>
                {ACT[item.act].sign} {ACT[item.act].word}
              </span>
              <div className="min-w-0">
                {item.kind && <div className="font-mono text-[12px] wrap-anywhere text-ink-400">{item.kind}</div>}
                <div className="font-mono text-[14px] font-medium wrap-anywhere text-ink-50">{item.name}</div>
                {item.parts && (
                  <ul aria-label="Parts that move" className="mt-2 flex flex-wrap gap-1.5">
                    {item.parts.map((p, j) => (
                      <li key={j} className={`rounded-md border px-1.5 py-px font-mono text-[12px] ${p.how === 'replaces' ? 'border-red/40 text-red' : 'border-ink-700 text-ink-200'}`}>
                        {p.name}
                        {p.how && <span className="ml-1.5 font-sans text-ink-400">{HOW[p.how]}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {total > FIRST && (
        <button type="button" onClick={() => setAll((a) => !a)} className="btn btn-ghost">
          {all ? `Show the first ${FIRST}` : `Show all ${total.toLocaleString('en-US')}`}
        </button>
      )}
    </div>
  )
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)
