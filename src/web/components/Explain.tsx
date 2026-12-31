// Explain with Sprout, one line of a waiting run's card. Opening it is the
// press: words that still hold show at once, and else Sprout writes them in
// the estate's Vantage while the panel waits. When the work moves under open
// words the panel says so and changes no word by itself.

import { ChevronDown } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { ExplainResponse, SproutSaid } from '../../shared/api.ts'
import { CallError, explainAgain, explainRun } from '../api.ts'
import { Button, External } from './ui.tsx'

/** How often the panel asks whether the words are there, and how many times before it stops. */
const LOOK_MS = 1_000
const LOOKS = 150
/** How long the line waits before it asks if its words still hold: a page that moves many times at once asks once. */
const SETTLE_MS = 1_500

const NOT_WRITTEN = 'Sprout could not write this. Nothing on the page changed.'

type Said = NonNullable<ExplainResponse['said']>
export type ExplainPanel =
  | { at: 'shut' }
  | { at: 'writing' }
  | { at: 'failed'; why: string }
  | { at: 'said'; said: Said; when: string; more: string | undefined; /** Written on this press, not kept from before. */ fresh: boolean; moved: boolean }

/** The day it was written, inside a sentence: today, yesterday, on Sun, Dec 27. */
export function dayWords(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const midnight = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()
  const back = Math.round((midnight(now) - midnight(d)) / 86_400_000)
  return back <= 0 ? 'today' : back === 1 ? 'yesterday' : `on ${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`
}

const plain = (said: SproutSaid) => said.map((x) => (typeof x === 'string' ? x : x.title)).join('')

/** Sprout's face, as Vantage draws it small. */
const Sprout = () => (
  <svg className="size-5 shrink-0 text-leaf" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M12 22V11" />
    <path d="M12 15C8 15 5 12.5 5 8.5C9 8.5 12 11 12 15Z" fill="currentColor" fillOpacity=".18" />
    <path d="M12 12C12 8 14.5 5 18.5 5C18.5 9 16 12 12 12Z" fill="currentColor" fillOpacity=".18" />
    <circle cx="12" cy="10" r="1.4" fill="currentColor" stroke="none" />
  </svg>
)

const Words = ({ of }: { of: SproutSaid }) => of.map((x, i) => (typeof x === 'string' ? x : <External key={i} href={x.url} className="underline decoration-ink-500 underline-offset-[3px] hover:decoration-ink-100">{x.title}</External>))

/** `moves` changes each time the page reads the run again, so the line asks whether its words still hold. */
export function Explain({ run, moves }: { run: string; moves: unknown }) {
  const [panel, setPanel] = useState<ExplainPanel>({ at: 'shut' })
  const [kept, setKept] = useState<string>()
  const [refused, setRefused] = useState(false)
  // Only the newest press may change the panel: one that was shut or pressed again since is dropped.
  const turn = useRef(0)
  useEffect(() => () => void turn.current++, [])

  const at = panel.at
  const when = panel.at === 'said' ? panel.when : undefined
  useEffect(() => {
    if (at !== 'shut' && at !== 'said') return
    let live = true
    const wait = setTimeout(() => {
      explainRun(run, false)
        .then((s) => {
          if (!live) return
          setKept(s.at)
          if (when !== undefined) setPanel((p) => (p.at === 'said' && p.when === when && p.moved !== (s.at !== when) ? { ...p, moved: s.at !== when } : p))
        })
        // A failure to ask says nothing: the approval stands without it. A reader Vantage does not open Sprout to has no line.
        .catch((e: unknown) => {
          if (live && at === 'shut' && e instanceof CallError && e.status === 403) setRefused(true)
        })
    }, SETTLE_MS)
    return () => {
      live = false
      clearTimeout(wait)
    }
  }, [run, moves, at, when])

  const ask = async () => {
    const mine = ++turn.current
    const show = (p: ExplainPanel) => {
      if (turn.current === mine) setPanel(p)
    }
    show({ at: 'writing' })
    try {
      let s = await explainRun(run, true)
      const fresh = s.ask !== undefined
      let more = s.more
      for (let i = 0; s.ask && i < LOOKS && turn.current === mine; i++) {
        await new Promise((r) => setTimeout(r, LOOK_MS))
        s = await explainAgain(run, s.ask)
        more = s.more ?? more
      }
      show(s.said && s.at ? { at: 'said', said: s.said, when: s.at, more, fresh, moved: false } : { at: 'failed', why: NOT_WRITTEN })
    } catch (e) {
      show({ at: 'failed', why: e instanceof CallError ? e.message : NOT_WRITTEN })
    }
  }
  const press = () => {
    if (at === 'shut') return void ask()
    turn.current++
    setPanel({ at: 'shut' })
  }
  if (refused) return null
  return <ExplainView panel={panel} kept={kept} press={press} ask={() => void ask()} />
}

/** The line and its panel as they stand. */
export function ExplainView({ panel, kept, press, ask }: { panel: ExplainPanel; kept: string | undefined; press: () => void; ask: () => void }) {
  const id = useId()
  const [copied, setCopied] = useState(false)
  const open = panel.at !== 'shut'
  const note = panel.at === 'writing' ? 'Sprout is reading the plan and the work behind it' : panel.at === 'shut' && kept ? `Written ${dayWords(kept)}. Nothing has changed since.` : null
  const copy = (said: Said) =>
    void navigator.clipboard?.writeText(`${plain(said.lead)}\n\n${plain(said.pick)}`).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1_600)
    })
  const quiet = 'inline-flex min-h-11 items-center rounded-md px-2.5 py-1.5 text-[13px] font-medium text-ink-200 hover:bg-ink-800 hover:text-ink-50 md:min-h-0'
  return (
    <section aria-label="Explain with Sprout">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={press} className="flex min-h-11 w-full items-center gap-2.5 px-4 text-left hover:bg-ink-850">
        <Sprout />
        <span className="text-[14px] font-semibold text-ink-50">{panel.at === 'writing' ? 'Explaining' : open ? 'Explained by Sprout' : 'Explain with Sprout'}</span>
        {note && <small className="hidden text-[12px] text-ink-400 sm:inline">{note}</small>}
        <ChevronDown aria-hidden className={`ml-auto size-4 shrink-0 text-ink-400 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div id={id} aria-live="polite" aria-busy={panel.at === 'writing'} className="px-4 pt-0.5 pb-3.5 sm:pr-5 sm:pl-[46px]">
          {panel.at === 'writing' ? (
            <div aria-hidden className="grid gap-[11px] pt-1 pb-2">
              {['h-4 w-[78%]', 'h-[11px] w-[94%]', 'h-[11px] w-[88%]', 'h-[11px] w-[61%]'].map((w) => (
                <i key={w} className={`block rounded-full bg-ink-700 ${w}`} />
              ))}
            </div>
          ) : panel.at === 'failed' ? (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-300">
              <span className="mr-auto">{panel.why}</span>
              <Button kind="ghost" className="min-h-11 md:min-h-0" onClick={ask}>
                Try again
              </Button>
            </div>
          ) : (
            <>
              <p className="mb-3 max-w-[74ch] text-[15px] leading-[1.6] text-pretty text-ink-100">
                <Words of={panel.said.lead} />
              </p>
              <p className="mb-3 max-w-[74ch] text-[15px] leading-[1.6] font-semibold text-pretty text-ink-50">
                <Words of={panel.said.pick} />
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-ink-400">
                <span className="mr-auto basis-full sm:basis-auto">
                  {panel.moved ? (
                    <span className="text-amber">The work behind this changed since Sprout wrote it.</span>
                  ) : (
                    <>{panel.fresh ? 'Written by Sprout just now.' : `Written by Sprout ${dayWords(panel.when)}. Nothing has changed since.`} The changes below are what runs.</>
                  )}
                </span>
                {panel.moved && (
                  <Button kind="ghost" className="min-h-11 md:min-h-0" onClick={ask}>
                    Write it again
                  </Button>
                )}
                <button type="button" className={quiet} onClick={() => copy(panel.said)}>
                  {copied ? 'Copied' : 'Copy'}
                </button>
                {panel.more && (
                  <External href={panel.more} className={quiet}>
                    Ask Sprout more
                  </External>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
