// What happened to a run, as one track: each step its backend named, or,
// for a backend that names none, the approval, the start, and the end. A step is a tile with the icon its backend
// named; pressing it opens that step's lines in the log. Across a desk the
// track runs left to right; on a phone it runs down.

import type { Happened } from '../actions.ts'
import { ago, when } from '../format.ts'
import { Icon } from '../icons.tsx'
import { Check, CircleHelp, Minus, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { STEP_ICON, STEP_WORD } from './RunLog.tsx'

/** The badge on a step's tile, filled in its state's colour, with its shape inside. */
const BADGE: Record<Happened['status'], string> = { done: 'bg-green text-ink-950', failed: 'bg-red text-ink-950', unknown: 'bg-amber text-ink-950', skipped: 'bg-ink-600 text-ink-100', now: '', waiting: '' }
const MARK: Record<Happened['status'], ReactNode> = {
  done: <Check aria-hidden className="size-2.5" strokeWidth={3.5} />,
  failed: <X aria-hidden className="size-2.5" strokeWidth={3.5} />,
  unknown: <CircleHelp aria-hidden className="size-2.5" strokeWidth={3} />,
  skipped: <Minus aria-hidden className="size-2.5" strokeWidth={3.5} />,
  now: null,
  waiting: null,
}

/** The line from one part to the next: green once the part is done. */
const lineOf = (h: Happened) => (h.status === 'done' ? 'bg-green-dim' : 'bg-ink-700')

/** The ring round a part, by how it stands. */
const ringOf = (h: Happened) =>
  h.status === 'now' ? 'border-orbit ring-4 ring-orbit/20 shadow-[0_0_24px_-4px_var(--color-orbit)]' : h.status === 'failed' ? 'border-red/60' : h.status === 'unknown' ? 'border-amber/60' : h.status === 'done' ? 'border-green/40' : 'border-ink-700'

export function RunTrack({ parts, now, onStep }: { parts: Happened[]; now: number; onStep: (step: number) => void }) {
  return (
    <ol aria-label="What happened" className="flex flex-col md:grid md:auto-cols-[minmax(5.5rem,1fr)] md:grid-flow-col md:overflow-x-auto md:pb-1">
      {parts.map((h, i) => {
        const last = i === parts.length - 1
        const words = (
          <span className="block min-w-0 md:px-1">
            <span className={`block break-words text-[13px] leading-snug ${h.status === 'now' ? 'font-medium text-ink-50' : h.status === 'waiting' || h.status === 'skipped' ? 'text-ink-400' : 'text-ink-100'}`}>
              {h.label}
              <span className="sr-only">, {STEP_WORD[h.status]}</span>
            </span>
            {h.detail && <span className={`block text-[12px] leading-snug ${h.under ? 'font-mono' : ''} ${h.status === 'now' ? 'text-orbit' : 'text-ink-400'}`}>{h.detail}</span>}
            {h.at && !h.under && (
              <span className="block text-[12px] leading-snug text-ink-400" title={when(h.at)}>
                {ago(h.at, now)}
              </span>
            )}
          </span>
        )
        return (
          <li key={i} className="relative flex gap-3 pb-4 last:pb-0 md:flex-col md:items-center md:gap-2 md:pb-0 md:text-center">
            {!last && <span aria-hidden className={`absolute top-12 bottom-0 left-[23px] w-px md:hidden ${lineOf(h)}`} />}
            {!last && <span aria-hidden className={`absolute top-[23px] left-1/2 hidden h-0.5 w-full md:block ${lineOf(h)}`} />}
            {h.under && h.step !== undefined ? (
              <button type="button" onClick={() => onStep(h.step!)} aria-label={`${h.label}, ${STEP_WORD[h.status]}: open its lines in the log`} className={`relative z-[1] grid size-[46px] shrink-0 place-items-center rounded-[13px] border bg-ink-850 hover:bg-ink-800 ${ringOf(h)}`}>
                {h.icon ? <Icon name={h.icon} className="size-[22px]" /> : STEP_ICON[h.status]}
                {h.icon && h.status !== 'now' && h.status !== 'waiting' && <span className={`absolute -right-1.5 -bottom-1.5 grid size-[18px] place-items-center rounded-full border-2 border-ink-950 ${BADGE[h.status]}`}>{MARK[h.status]}</span>}
              </button>
            ) : (
              <span className="relative z-[1] grid size-[46px] shrink-0 place-items-center">
                <span className={`grid size-6 place-items-center rounded-full border bg-ink-850 ${ringOf(h)}`}>{STEP_ICON[h.status]}</span>
              </span>
            )}
            <span className="block min-w-0 pt-1 md:pt-0">{words}</span>
          </li>
        )
      })}
    </ol>
  )
}
