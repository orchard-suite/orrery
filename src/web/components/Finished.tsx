// What finished, on a timeline by day and hour: everyone's, the reader's
// own, what failed, or what changed something (ORY-5015). Each day opens with
// what it came to and a chart of its hours. A run that changed something, or
// ran alone, keeps the look it had while it waited and ran; many runs of one
// action in an hour are one line, opened in place.

import { Check } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { RunsDay, RunsHour } from '../../shared/api.ts'
import { plannedInput } from '../../shared/input-kinds.ts'
import { ACTION_ICON, type ActionRun, type ActionView, type PersonShown } from '../../shared/model.ts'
import { iconOf, targetOf } from '../actions.ts'
import { RUNS_PAGE, useActionRuns, useActions, useWhoAmI } from '../api.ts'
import { alike, broke, endedWords, finishedQuery, folded, foldWords, timeline, whyEnded, type FinishedFilter, type Fold } from '../desk.ts'
import { day, when } from '../format.ts'
import { dayState } from '../schedules.ts'
import { useVisit } from '../trail.ts'
import { lineKey, linesOf, RunMark, STATE_WORD, type Line } from './ActionRun.tsx'
import { batchState } from './BatchLine.tsx'
import { PlanCounts, WhereChip } from './Planned.tsx'
import { Firings } from './ScheduleLine.tsx'
import { ErrorNote, Link, TabPanel, Tabs } from './ui.tsx'
import { Gauge, ManyRow, Row, Tally, useAsker } from './UnderWay.tsx'

/** The most runs the list grows to; older ones are read on the page of what ran. */
const MOST = 500

const TABS: { id: FinishedFilter; label: string }[] = [
  { id: 'everyone', label: 'Everyone' },
  { id: 'mine', label: 'Mine' },
  { id: 'failed', label: 'Failed' },
  { id: 'changes', label: 'Changes' },
]
const NONE: Record<FinishedFilter, string> = { everyone: 'Nothing has finished yet.', mine: 'You have not run anything yet.', failed: 'Nothing failed.', changes: 'Nothing has changed anything yet.' }

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const n = (x: number) => x.toLocaleString('en-US')
const hourId = (date: string, hour: number) => `desk-hour-${date}-${hour}`

/** When a line ended. A hub one release back orders by when each was asked, and says the rest the same. */
function ended(l: Line): Line {
  const at = l.kind === 'run' ? l.run.finishedAt : l.kind === 'batch' ? l.batch.endedAt : l.kind === 'set' ? l.set.endedAt : l.at
  return { ...l, at: at ?? l.at }
}

export function Finished() {
  const me = useWhoAmI().data?.identity.name ?? ''
  const actions = useActions().data?.actions ?? []
  const [filter, setFilter] = useVisit<FinishedFilter>('desk.finished', 'everyone')
  const [limit, setLimit] = useState(RUNS_PAGE)
  const [wanted, setWanted] = useState<{ date: string; hour: number } | null>(null)
  const runs = useActionRuns(finishedQuery(filter, me, limit, Intl.DateTimeFormat().resolvedOptions().timeZone), !!me)
  const days = timeline(linesOf(runs.data?.runs ?? [], runs.data).map(ended))
  const older = !!runs.data?.more && limit < MOST
  const loading = runs.isFetching || runs.isPlaceholderData

  // An hour picked on a chart may be older than what is listed: the list grows until it reaches it. The chart
  // counts the whole day, so an hour that holds nothing under this filter leads to the next older one that does.
  useEffect(() => {
    if (!wanted || loading) return
    const listed = days.flatMap((d) => d.hours.map((h) => ({ date: d.date, hour: h.of })))
    const found = listed.find((h) => h.date < wanted.date || (h.date === wanted.date && h.hour <= wanted.hour))
    if (!found && older) {
      setLimit((l) => Math.min(MOST, l + RUNS_PAGE * 2))
      return
    }
    const to = found ?? listed.at(-1)
    const hour = to && document.getElementById(hourId(to.date, to.hour))
    hour?.scrollIntoView({ block: 'start' })
    hour?.focus({ preventScroll: true })
    setWanted(null)
  }, [wanted, loading, older, days])

  return (
    <section aria-labelledby="desk-finished" className="min-w-0">
      <div className="flex flex-wrap items-end gap-x-4 border-b border-ink-800">
        <h2 id="desk-finished" className="flex-1 pb-2.5 text-lg font-semibold tracking-tight text-ink-50">
          Finished
        </h2>
        <Tabs id="desk-finished-tabs" label="Which runs" tabs={TABS} value={filter} onChange={(f) => (setFilter(f), setLimit(RUNS_PAGE), setWanted(null))} />
      </div>
      <TabPanel id="desk-finished-tabs" value={filter}>
        <ErrorNote error={runs.error} />
        {days.length === 0 && <p className="py-3 text-sm text-ink-400">{runs.isLoading ? 'Loading…' : NONE[filter]}</p>}
        <div className="@container/finished">
          {days.map((d) => (
            <div key={d.date}>
              <DayHead id={`desk-day-${d.date}`} title={d.day} counted={runs.data?.days?.find((c) => c.day === d.date)} pick={(hour) => setWanted({ date: d.date, hour })} />
              <ol aria-labelledby={`desk-day-${d.date}`} className="border-t border-ink-800/70">
                {d.hours.map((h) => (
                  <li key={h.of} id={hourId(d.date, h.of)} tabIndex={-1} className="grid scroll-mt-2 max-xl:scroll-mt-16 grid-cols-[3.25rem_minmax(0,1fr)] border-b border-ink-800/70 outline-none @max-[560px]/finished:grid-cols-1">
                    <span className="border-r border-ink-800/70 pt-3 pr-2 text-[12px] text-ink-400 tabular-nums @max-[560px]/finished:border-r-0 @max-[560px]/finished:pt-2.5">{h.hour}</span>
                    <ul className="@container min-w-0 divide-y divide-ink-800/70 pl-3 @max-[560px]/finished:pl-0">
                      {folded(h.lines, (l) => (l.kind === 'run' ? l.run : null)).map((l) => (
                        <li key={'kind' in l ? lineKey(l) : `f:${l.action}`}>{'kind' in l ? <EndedRow line={l} actions={actions} people={runs.data?.people ?? {}} machines={runs.data?.machines ?? {}} me={me} /> : <FoldRow fold={l} actions={actions} people={runs.data?.people ?? {}} machines={runs.data?.machines ?? {}} />}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
        {older && (
          <button type="button" onClick={() => setLimit(limit + RUNS_PAGE)} disabled={runs.isFetching} className="mt-3 block py-1 text-[13px] font-medium text-ink-200 hover:text-ink-50 disabled:text-ink-400">
            {runs.isFetching ? 'Loading…' : 'Show older runs'}
          </button>
        )}
      </TabPanel>
    </section>
  )
}

/** A day's name, what it came to, and its hours. A hub one release back counts no day, and then only the name stands. */
function DayHead({ id, title, counted, pick }: { id: string; title: string; counted: RunsDay | undefined; pick: (hour: number) => void }) {
  const sum = (of: keyof Omit<RunsHour, 'hour'>) => counted?.hours.reduce((t, h) => t + h[of], 0) ?? 0
  const failed = sum('failed')
  const changed = sum('changed')
  const ran = sum('succeeded') + failed
  return (
    <div className="flex items-end justify-between gap-x-4 gap-y-2.5 pt-3.5 pb-3 @max-[560px]/finished:flex-col @max-[560px]/finished:items-stretch">
      <div>
        <h3 id={id} className="text-[15px] font-semibold text-ink-50">
          {title}
        </h3>
        {ran > 0 && (
          <p className="mt-0.5 text-[13px] text-ink-400">
            {n(ran)} ran{changed > 0 && ` · ${n(changed)} changed something`}
            {failed > 0 && (
              <>
                {' · '}
                <span className="font-medium text-red">{n(failed)} failed</span>
              </>
            )}
          </p>
        )}
      </div>
      {counted && ran > 0 && <Hours title={title} hours={counted.hours} pick={pick} />}
    </div>
  )
}

/** The tallest bar, in pixels. */
const TALL = 30

/**
 * A day's hours as bars, what worked under what failed, each leading to its
 * hour in the list. It is one tab stop: the arrow keys walk the hours that
 * hold something, and a press between bars takes the nearest.
 */
function Hours({ title, hours, pick }: { title: string; hours: RunsHour[]; pick: (hour: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(hours.at(-1)!.hour)
  const current = hours.some((h) => h.hour === at) ? at : hours.at(-1)!.hour
  const top = Math.max(...hours.map((h) => h.succeeded + h.failed))
  const name = (hour: number) => new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric' })
  const px = (v: number) => (v ? Math.max(2, (v / top) * TALL) : 0)
  const keys = (e: KeyboardEvent) => {
    const i = hours.findIndex((h) => h.hour === current)
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? hours.length - 1 : null
    if (to === null) return
    e.preventDefault()
    const next = hours[Math.min(hours.length - 1, Math.max(0, to))]!
    setAt(next.hour)
    box.current?.querySelector<HTMLElement>(`[data-hour="${next.hour}"]`)?.focus()
  }
  const nearest = (x: number) => {
    const r = box.current!.getBoundingClientRect()
    const hour = ((x - r.left) / r.width) * 24 - 0.5
    return hours.reduce((a, b) => (Math.abs(b.hour - hour) < Math.abs(a.hour - hour) ? b : a)).hour
  }
  return (
    <div className="w-[300px] shrink-0 @max-[860px]/finished:w-[220px] @max-[560px]/finished:w-auto">
      <div ref={box} role="toolbar" aria-label={`${title}, hour by hour`} onKeyDown={keys} onClick={(e) => (e.target as HTMLElement).closest('button') || pick(nearest(e.clientX))} className="flex h-[30px] cursor-pointer items-end gap-0.5">
        {Array.from({ length: 24 }, (_, hour) => {
          const h = hours.find((x) => x.hour === hour)
          if (!h) return <span key={hour} aria-hidden className="h-0.5 flex-1 rounded-sm bg-ink-700" />
          const said = `${name(hour)}: ${n(h.succeeded + h.failed)} ran${h.changed ? `, ${n(h.changed)} changed something` : ''}${h.failed ? `, ${n(h.failed)} failed` : ''}`
          return (
            <button key={hour} type="button" data-hour={hour} tabIndex={hour === current ? 0 : -1} onFocus={() => setAt(hour)} onClick={() => pick(hour)} title={said} aria-label={said} className="flex h-full flex-1 flex-col justify-end gap-px">
              {h.failed > 0 && <span className="w-full rounded-sm bg-red" style={{ height: px(h.failed) }} />}
              {h.succeeded > 0 && <span className="w-full rounded-sm bg-green" style={{ height: px(h.succeeded) }} />}
            </button>
          )
        })}
      </div>
      <div aria-hidden className="mt-1 grid grid-cols-4 text-[12px] text-ink-400">
        {[name(0), name(6), 'noon', name(18)].map((l) => (
          <span key={l}>{l}</span>
        ))}
      </div>
    </div>
  )
}

/** How many of many runs worked, as a fold says it: one that broke is not done. */
function doneWords(counts: Partial<Record<ActionRun['state'], number>>): string {
  const all = Object.values(counts).reduce((t, c) => t + c, 0)
  const done = counts.succeeded ?? 0
  return done === all ? `${n(done)} done` : `${n(done)} of ${n(all)} done`
}

/** One line of what finished: a run on its own, or many asked as one. */
function EndedRow({ line: l, actions, people, machines, me }: { line: Line; actions: ActionView[]; people: Record<string, PersonShown>; machines: Record<string, string>; me: string }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  if (l.kind === 'run') return <AloneRow run={l.run} actions={actions} people={people} machines={machines} />
  const state = l.kind === 'batch' ? batchState(l.batch) : l.kind === 'set' ? batchState(l.set) : dayState(l.line)
  const row = (more: { below?: ReactNode; toggle?: { open: boolean; flip: () => void; label: string; controls: string } } = {}) => (
    <ManyRow line={l} actions={actions} people={people} machines={machines} width="ended" far={(counts) => <Tally counts={counts} word={doneWords(counts)} time={clock(l.at)} mark={<RunMark state={state} />} loud={state === 'failed'} />} {...more} />
  )
  if (l.kind !== 'schedule') return row()
  const d = l.line
  return (
    <>
      {row({
        ...(state === 'failed' && d.error ? { below: <span className="text-red">{d.error}</span> } : {}),
        toggle: { open, flip: () => setOpen(!open), label: open ? 'Hide its firings' : 'Show its firings', controls: id },
      })}
      <div id={id}>{open && <Firings line={d} action={actions.find((a) => a.id === d.action)} me={me} who />}</div>
    </>
  )
}

/** One run as its own row: how it ended and how long it took stand where its step and time stood while it ran. */
function AloneRow({ run: r, actions, people, machines }: { run: ActionRun; actions: ActionView[]; people: Record<string, PersonShown>; machines: Record<string, string> }) {
  const askerOf = useAsker(people, machines)
  const action = actions.find((a) => a.id === r.action)
  const title = action?.title ?? r.action
  const on = targetOf(r)
  const why = whyEnded(r)
  const planning = plannedInput(action?.inputs)
  const sentence = planning ? r.inputs[planning] : undefined
  const nothing = r.state === 'cancelled' || r.state === 'declined'
  return (
    <Row
      icon={action ? iconOf(action) : ACTION_ICON}
      to={{ page: 'action-run', id: r.id }}
      title={on ?? title}
      where={<WhereChip where={r.plan?.where} small />}
      under={[on ? title : null, r.why]}
      below={
        why ? (
          <span title={r.summary ?? why}>
            {on && `${title} · `}
            <span className={broke(r) ? 'text-red' : undefined}>{why}</span>
          </span>
        ) : undefined
      }
      counts={
        r.plan || r.workedLater ? (
          <>
            {r.plan && (
              // What was turned away or stopped changed nothing, so its counts lose their colour.
              <span className={`flex flex-wrap gap-1.5 ${nothing ? 'grayscale' : ''}`}>
                <PlanCounts plan={r.plan} said={typeof sentence === 'string' ? sentence : undefined} />
              </span>
            )}
            {r.workedLater && <Worked later={r.workedLater} after={r.finishedAt!} />}
          </>
        ) : undefined
      }
      by={{ ...askerOf(r.by), address: r.by, word: 'Asked', through: r.agent }}
      at={r.createdAt}
      far={<EndGauge run={r} />}
      width="ended"
      quiet={nothing}
    />
  )
}

/** The words, the mark, and the time a run ended with. */
function EndGauge({ run: r }: { run: ActionRun }) {
  const at = r.finishedAt ?? r.createdAt
  const word = endedWords(r)
  return <Gauge said={`${word}, ${when(at)}`} mark={<RunMark state={r.state} />} word={word} time={clock(at)} red={r.state === 'failed'} quiet={r.state === 'cancelled' || r.state === 'declined'} parts={null} />
}

/** That the same work was asked for again after a failure and succeeded, leading to the run that did. */
function Worked({ later, after }: { later: NonNullable<ActionRun['workedLater']>; after: string }) {
  const same = new Date(later.at).toDateString() === new Date(after).toDateString()
  return (
    <Link to={{ page: 'action-run', id: later.run }} className="relative z-10 flex items-center gap-1 text-[12px] font-medium whitespace-nowrap text-green hover:underline" title={when(later.at)}>
      <Check aria-hidden className="size-3.5" />
      worked {same ? `at ${clock(later.at)}` : `${day(later.at).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())} at ${clock(later.at)}`}
    </Link>
  )
}

/** Many runs of one action that ended in one hour, as one line. Opened, what broke comes first, alike failures joined, then what worked. */
function FoldRow({ fold: f, actions, people, machines }: { fold: Fold; actions: ActionView[]; people: Record<string, PersonShown>; machines: Record<string, string> }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const askerOf = useAsker(people, machines)
  const action = actions.find((a) => a.id === f.action)
  const newest = f.runs[0]!
  const w = foldWords(f.runs, targetOf)
  const counts: Partial<Record<ActionRun['state'], number>> = {}
  for (const r of f.runs) counts[r.state] = (counts[r.state] ?? 0) + 1
  const askers = [...new Set(f.runs.map((r) => r.by))]
  const by = askerOf(newest.by)
  const bad = f.runs.filter(broke)
  const loud = !w.settled
  return (
    <>
      <Row
        icon={action ? iconOf(action) : ACTION_ICON}
        to={null}
        toggle={{ open, flip: () => setOpen(!open), label: action?.title ?? f.action, controls: id }}
        title={action?.title ?? f.action}
        under={[`${n(f.runs.length)} runs${w.names ? `: ${w.names}` : ''}`]}
        below={
          w.broken ? (
            <>
              <span className="font-medium text-red">{n(w.broken)} failed</span>
              {w.names && `: ${w.names}`}
              {w.later && (
                <>
                  . <span className="font-medium text-green">{w.later}</span>
                </>
              )}
            </>
          ) : undefined
        }
        by={{ ...by, name: askers.length > 1 ? `${by.name} and ${n(askers.length - 1)} more` : by.name, address: newest.by, word: 'Asked', through: newest.agent }}
        at={newest.createdAt}
        far={<Tally counts={counts} word={w.word} time={clock(newest.finishedAt ?? newest.createdAt)} mark={<RunMark state={loud ? 'failed' : 'succeeded'} />} loud={loud} />}
        width="ended"
      />
      <div id={id}>
        {open && (
          <ul aria-label={`${action?.title ?? f.action}, run by run`} className="pb-1.5">
            {alike(bad, targetOf).map((runs) => (
              <HeldRun key={runs[0]!.id} runs={runs} />
            ))}
            {f.runs.filter((r) => !broke(r)).map((r) => (
              <HeldRun key={r.id} runs={[r]} />
            ))}
          </ul>
        )}
      </div>
    </>
  )
}

/** One run of an opened fold, or several that broke alike: the newest leads, and each of the others is a link by its time. */
function HeldRun({ runs }: { runs: ActionRun[] }) {
  const r = runs[0]!
  const why = whyEnded(r) ?? r.why
  // Every one of them has to have worked since for the line to say so; then the last to work says when.
  const later = runs.every((x) => x.workedLater) ? runs.map((x) => x.workedLater!).sort((a, b) => b.at.localeCompare(a.at))[0] : undefined
  return (
    <li className="relative ml-9 grid grid-cols-[minmax(0,1fr)_auto_172px] items-center gap-x-3 border-l-2 border-ink-700 py-1.5 pl-2.5 hover:bg-ink-850 @max-[861px]:grid-cols-[minmax(0,1fr)_auto_168px] @max-[561px]:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0">
        <div className="flex min-w-0 items-baseline gap-1.5 text-[13px]">
          <Link to={{ page: 'action-run', id: r.id }} className="min-w-0 truncate font-medium text-ink-50 after:absolute after:inset-0 after:content-[''] hover:underline @max-[561px]:whitespace-normal">
            {targetOf(r) ?? `Run ${r.id}`}
          </Link>
          {runs.length > 1 && (
            <span className="shrink-0 font-medium text-ink-400">
              <span aria-hidden>×{runs.length}</span>
              <span className="sr-only">{runs.length} times</span>
            </span>
          )}
        </div>
        {(why || runs.length > 1) && (
          <p className="text-[12px] text-ink-400" title={r.summary ?? undefined}>
            {why}
            {runs.length > 1 && (
              <>
                {why && ' · '}also at{' '}
                {runs.slice(1).map((x, i) => (
                  <span key={x.id}>
                    {i > 0 && ', '}
                    <Link to={{ page: 'action-run', id: x.id }} className="relative z-10 whitespace-nowrap underline decoration-ink-600 underline-offset-2 hover:text-ink-100">
                      {clock(x.finishedAt ?? x.createdAt)}
                    </Link>
                  </span>
                ))}
              </>
            )}
          </p>
        )}
      </div>
      <div className="@max-[561px]:col-start-1 @max-[561px]:row-start-2 @max-[561px]:empty:hidden">{later && <Worked later={later} after={r.finishedAt!} />}</div>
      <div className="min-w-0 @max-[561px]:col-start-2 @max-[561px]:row-start-1">
        <EndGauge run={r} />
      </div>
      <span className="sr-only">{STATE_WORD[r.state]}</span>
    </li>
  )
}
