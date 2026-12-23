// A run's log: its lines under the steps the backend named, in a terminal's
// colours drawn as the theme's own, with a search, a copy, and a file to keep.

import { Check, ChevronRight, Circle, CircleDot, CircleHelp, Minus, Play, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isFinished, type ActionRun } from '../../shared/model.ts'
import type { RunStep } from '../../shared/run-marks.ts'
import type { Happened } from '../actions.ts'
import { duration, exact } from '../format.ts'
import { ansi, groups, logText, searched, since, stepTimes, type AnsiColor, type Group, type Line, type Span, type StepTime } from '../runlog.ts'
import { Icon } from '../icons.tsx'
import { CopyButton, DownloadButton, Kicker, Panel, input } from './ui.tsx'

/** How a part of a run stands, as a shape. `STEP_WORD` says it beside the shape, so it is never the colour alone. */
export const STEP_ICON: Record<Happened['status'], ReactNode> = {
  done: <Check aria-hidden className="size-3.5 shrink-0 text-green" />,
  now: <CircleDot aria-hidden className="size-3.5 shrink-0 text-orbit" />,
  failed: <X aria-hidden className="size-3.5 shrink-0 text-red" />,
  unknown: <CircleHelp aria-hidden className="size-3.5 shrink-0 text-amber" />,
  waiting: <Circle aria-hidden className="size-3.5 shrink-0 text-ink-500" />,
  skipped: <Minus aria-hidden className="size-3.5 shrink-0 text-ink-500" />,
}
export const STEP_WORD: Record<Happened['status'], string> = { done: 'done', now: 'in progress', failed: 'failed', unknown: 'not known', waiting: 'not yet', skipped: 'skipped' }

/** Each of a terminal's colours as a token class, plain and bright. Whole class names, so the stylesheet keeps each one. */
const INK: Record<AnsiColor, [plain: string, bright: string]> = {
  black: ['text-ink-500', 'text-ink-400'],
  red: ['text-red', 'text-ansi-red-bright'],
  green: ['text-green', 'text-ansi-green-bright'],
  yellow: ['text-amber', 'text-ansi-yellow-bright'],
  blue: ['text-orbit', 'text-ansi-blue-bright'],
  magenta: ['text-ansi-magenta', 'text-ansi-magenta-bright'],
  cyan: ['text-ansi-cyan', 'text-ansi-cyan-bright'],
  white: ['text-ink-200', 'text-ink-50'],
}
const look = (s: Span): string => [s.color && INK[s.color][s.bright ? 1 : 0], s.bold && 'font-semibold'].filter(Boolean).join(' ')

/** Text in a terminal's colours, drawn in the theme's own. Every other escape is dropped. */
export function AnsiText({ text }: { text: string }) {
  return <>{ansi(text).map((s, i) => (s.color || s.bold ? <span key={i} className={look(s)}>{s.text}</span> : s.text))}</>
}

/** How many of a group's last lines are drawn until a person asks for the ones before them: a very long log stays light. */
const TAIL = 1000
const NO_STEPS: RunStep[] = []

/**
 * The log, oldest first. While a step is under way its lines stand at the
 * head, under its name, and follow as they come; the lines before the first
 * step are the Start; each other step is a heading that opens and closes,
 * open where the run failed and when it is the only one. A search keeps only
 * the lines that match, every step in order.
 */
export function RunLog({ run, now, reveal }: { run: ActionRun; now: number; /** A step to open and bring into view, by its place among the run's steps; `at` tells one ask from the next. */ reveal?: { step: number; at: number } }) {
  const box = useRef<HTMLDivElement>(null)
  const liveBox = useRef<HTMLDivElement>(null)
  const steps = run.steps ?? NO_STEPS
  const [follow, setFollow] = useState(!isFinished(run.state))
  const [query, setQuery] = useState('')
  // What a person opened or closed by hand: by the whole log, and by what a search found, which is forgotten with the search.
  const [turned, setTurned] = useState<Record<number, boolean>>({})
  const [turnedFound, setTurnedFound] = useState<Record<number, boolean>>({})
  const [earlier, setEarlier] = useState<Record<number, number>>({})
  const all = useMemo(() => groups(run.log, steps), [run.log, steps])
  const { groups: shown, found, of } = useMemo(() => searched(all, query), [all, query])
  const times = stepTimes({ ...run, steps }, now)
  const start = run.startedAt ?? run.createdAt
  const searching = query.trim() !== ''
  const headed = all.filter((g) => g.name !== null).length
  // The step under way, and its lines, which stand at the head while nobody searches.
  const current = times.findIndex((t) => t.status === 'now')
  const tail = shown.at(-1)
  const live = !searching && current >= 0 && tail?.step === current ? tail : null
  const rest = live ? shown.slice(0, -1) : shown
  const under = current >= 0 ? times[current]! : null
  useEffect(() => {
    const at = live ? liveBox.current : box.current
    if (follow && at) at.scrollTop = at.scrollHeight
  }, [follow, run.log.length, !!live])
  // A step asked for opens and the log stops following; once it is drawn open, its heading scrolls to the top of the log and of the window.
  const revealing = useRef<number | null>(null)
  useEffect(() => {
    if (!reveal) return
    const group = all.find((g) => g.step === reveal.step)
    if (!group) return
    const key = group.lines[0]!.n
    revealing.current = key
    setQuery('')
    setFollow(false)
    setTurned((t) => ({ ...t, [key]: true }))
    // Only a new ask moves the log: the groups growing does not.
  }, [reveal?.at])
  useEffect(() => {
    const key = revealing.current
    if (key === null) return
    const heading = box.current?.closest('section')?.querySelector<HTMLElement>(`[data-group="${key}"]`)
    if (!heading || (heading instanceof HTMLDetailsElement && !heading.open)) return
    revealing.current = null
    heading.scrollIntoView({ block: 'start' })
    heading.querySelector<HTMLElement>('summary, [tabindex]')?.focus({ preventScroll: true })
  })
  const tool = 'flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-1 text-[12px] text-ink-300 hover:bg-ink-800 hover:text-ink-100'
  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-ink-800 px-4 py-3">
        {under ? (
          <>
            <span className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-orbit bg-ink-850">{under.icon ? <Icon name={under.icon} className="size-5" /> : <CircleDot aria-hidden className="size-4 text-orbit" />}</span>
            <h2 className="min-w-0">
              <span className="block text-[12px] text-ink-400">
                Now · step {current + 1} of {times.length}
              </span>
              <span className="block font-serif text-[24px] leading-tight wrap-anywhere text-ink-50">{under.name}</span>
            </h2>
          </>
        ) : (
          <h2>
            <Kicker>Log</Kicker>
          </h2>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <label className="relative flex items-center">
            <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-ink-400" />
            <input
              type="search"
              aria-label="Search the log"
              placeholder={`Search ${of.toLocaleString('en-US')} ${of === 1 ? 'line' : 'lines'}`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setTurnedFound({})
              }}
              className={`${input} w-44 py-1 pl-7 text-[12px]`}
            />
          </label>
          <span aria-live="polite" className="px-1 text-[12px] text-ink-300">
            {searching ? `${found} of ${of}` : ''}
          </span>
          <label className={`${tool} min-h-6 gap-1.5`}>
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow
          </label>
          <CopyButton text={() => logText(run.log)} />
          <DownloadButton text={() => logText(run.log)} file={`${run.id}.log`} />
        </div>
      </div>
      {under && !searching && (
        <div ref={liveBox} role="log" aria-label={`What ${under.name} says now`} tabIndex={0} data-group={live?.lines[0]!.n} className="max-h-80 scroll-mt-16 overflow-y-auto border-b border-ink-800 bg-ink-950 py-2 font-mono text-[12px] md:scroll-mt-4">
          {live ? (
            <Lines lines={live.lines} start={start} earlier={earlier[live.lines[0]!.n] ?? 0} onEarlier={() => setEarlier((e) => ({ ...e, [live.lines[0]!.n]: (e[live.lines[0]!.n] ?? 0) + TAIL }))} />
          ) : (
            <p className="px-4 py-1 font-sans text-[13px] text-ink-400">No line from it yet.</p>
          )}
        </div>
      )}
      <div ref={box} role="log" aria-label="Run log" tabIndex={0} className="max-h-[60vh] overflow-y-auto font-mono text-[12px]">
        {shown.length === 0 && <p className="px-4 py-3 font-sans text-sm text-ink-400">{searching ? 'No line matches.' : 'No lines yet.'}</p>}
        {rest.map((g, i) => {
          const key = g.lines[0]!.n
          const more = () => setEarlier((e) => ({ ...e, [key]: (e[key] ?? 0) + TAIL }))
          const turn = (to: boolean) => (searching ? setTurnedFound((t) => ({ ...t, [key]: to })) : setTurned((t) => ({ ...t, [key]: to })))
          // The lines before the first step are the run's start, a step like any other.
          if (g.name === null && i === 0 && headed > 0 && !searching) {
            const first = steps[0] ? Date.parse(steps[0].at) : now
            const time: StepTime = { name: 'Start', at: start, ms: Math.max(0, first - Date.parse(start)), status: steps.length ? 'done' : 'now' }
            return (
              <StepLines key={key} group={{ ...g, name: 'Start' }} time={time} glyph={<Play aria-hidden className="size-3.5 text-ink-300" />} open={turned[key] ?? false} onTurn={turn}>
                <Lines lines={g.lines} start={start} earlier={earlier[key] ?? 0} onEarlier={more} />
              </StepLines>
            )
          }
          // Lines under no step that follow a step are ruled off from it, so they never read as part of it.
          if (g.name === null)
            return (
              <div key={key} className="border-t border-ink-800 py-1 first:border-t-0">
                <Lines lines={g.lines} start={start} earlier={earlier[key] ?? 0} onEarlier={more} />
              </div>
            )
          const time = g.step === null ? undefined : times[g.step]
          const open = (searching ? turnedFound[key] : turned[key]) ?? (searching || !time || time.status !== 'done' || headed === 1)
          const icon = g.step === null ? undefined : steps[g.step]?.icon
          return (
            <StepLines key={key} group={g} time={time} glyph={icon ? <Icon name={icon} className="size-4" /> : undefined} open={open} onTurn={turn}>
              <Lines lines={g.lines} start={start} earlier={earlier[key] ?? 0} onEarlier={more} />
            </StepLines>
          )
        })}
      </div>
    </Panel>
  )
}

/** A step's lines under its heading: its picture and name, then how many lines, how long it took, and how it stands. Closed, it draws no lines. */
function StepLines({ group, time, glyph, open, onTurn, children }: { group: Group; time: StepTime | undefined; glyph: ReactNode; open: boolean; onTurn: (open: boolean) => void; children: ReactNode }) {
  const n = group.lines.length
  return (
    <details open={open} data-group={group.lines[0]!.n} className="scroll-mt-16 border-t border-ink-800 first:border-t-0 md:scroll-mt-4">
      {/* The page decides what is open, so the browser's own toggle is taken over. A key press on a summary is a click. */}
      <summary
        onClick={(e) => {
          e.preventDefault()
          onTurn(!open)
        }}
        className="flex cursor-pointer list-none items-center gap-2.5 px-4 py-2 font-sans text-[13px] hover:bg-ink-850 [&::-webkit-details-marker]:hidden"
      >
        <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-ink-400 ${open ? 'rotate-90' : ''}`} />
        <span className="grid size-4 shrink-0 place-items-center">{glyph ?? (time ? STEP_ICON[time.status] : null)}</span>
        <span className="min-w-0 truncate text-ink-100">{group.name}</span>
        {group.continued && <span className="shrink-0 text-[12px] text-ink-400">continued</span>}
        <span className="ml-auto flex shrink-0 items-center gap-3 font-mono text-[12px] text-ink-400">
          <span>{n === 1 ? '1 line' : `${n} lines`}</span>
          {time && !group.continued && <span>{duration(time.ms)}</span>}
          {time && (
            <>
              {STEP_ICON[time.status]}
              <span className="sr-only">{STEP_WORD[time.status]}</span>
            </>
          )}
        </span>
      </summary>
      {open && <div className="bg-ink-950 py-1.5">{children}</div>}
    </details>
  )
}

/** Lines in order: how long after the run started each came, then what it said. Only the last of a great many are drawn until the earlier ones are asked for. */
function Lines({ lines, start, earlier, onEarlier }: { lines: Line[]; start: string; earlier: number; onEarlier: () => void }) {
  const held = Math.max(0, lines.length - TAIL - earlier)
  return (
    <>
      {held > 0 && (
        <button type="button" onClick={onEarlier} className="mx-4 my-1 rounded-sm px-1.5 py-1 font-sans text-[12px] font-medium text-ink-200 hover:bg-ink-800 hover:text-ink-50">
          Show {Math.min(held, TAIL)} earlier lines of {held}
        </button>
      )}
      <ol>
        {(held > 0 ? lines.slice(held) : lines).map((line) => (
          <li key={line.n} className="flex gap-3 px-4 py-0.5 hover:bg-ink-850">
            <time dateTime={line.at} title={exact(line.at)} className="w-12 shrink-0 text-right tabular-nums text-ink-400">
              {since(start, line.at)}
            </time>
            {line.stderr && (
              <span title="Written to stderr: a note for this log, never part of what the run answers" className="shrink-0 self-start rounded-sm border border-ink-700 px-1 text-[11px] leading-[18px] text-ink-300">
                stderr
              </span>
            )}
            <span className={`min-w-0 whitespace-pre-wrap break-words ${line.level === 'error' ? 'text-red' : line.level === 'warn' ? 'text-amber' : 'text-ink-200'}`} title={line.text === line.raw ? undefined : line.raw}>
              {line.level !== 'info' && <span className="font-semibold">{line.level === 'error' ? 'Error: ' : 'Warning: '}</span>}
              <AnsiText text={line.text} />
            </span>
          </li>
        ))}
      </ol>
    </>
  )
}
