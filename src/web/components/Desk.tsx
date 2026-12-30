// The desk, the hub's home (ORY-5015): what waits on the reader, decided in
// place; what is under way; what finished, by day and hour; and the actions
// in a side bar. Where the window is narrower than a desk's, a switch at the
// top turns between the activity and the actions.

import { Hourglass } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import type { ActionSchedule } from '../../shared/api.ts'
import { plannedInput } from '../../shared/input-kinds.ts'
import { ACTION_ICON, addressKey, type ActionRun, type ActionView } from '../../shared/model.ts'
import { iconOf, listedActions, named, targetOf, waitingWords } from '../actions.ts'
import { useActionRuns, useActions, useAlerts, useApprovals, useBlueprintName, useBlueprints, useCan, useHeld, useMine, useScheduleApprovals, useScheduleControl, useSetApprovals, useWhoAmI, RUNS_PAGE } from '../api.ts'
import { setSaid } from '../change-sets.ts'
import { finishedQuery, timeline, type FinishedFilter } from '../desk.ts'
import { age, ago, when } from '../format.ts'
import { Icon } from '../icons.tsx'
import { alertsOn, needsOf, perspectiveOf, yoursOf } from '../now.ts'
import { spot } from '../spots.ts'
import { useVisit } from '../trail.ts'
import { useZen } from '../zen.ts'
import { ActionEditor } from './ActionEditor.tsx'
import { RunDrawer } from './ActionForm.tsx'
import { DecideButtons, lineKey, LineRow, linesOf, RowDecide } from './ActionRun.tsx'
import { ActionsBar } from './ActionsBar.tsx'
import { SetDecide } from './ChangeSet.tsx'
import { Face } from './Face.tsx'
import { HeldRow } from './Held.tsx'
import { NeedRow } from './Now.tsx'
import { PlanCounts, WhereChip } from './Planned.tsx'
import { ErrorNote, Link, TabPanel, Tabs } from './ui.tsx'

/** How many of the reader's own things that need them the desk lists before it sends them to Now. */
const OWN_FIRST = 3
/** The most finished runs a person may page back to. */
const MOST = 500

export function Desk() {
  const list = useActions()
  const actions = listedActions(list.data?.actions ?? [])
  const [side, setSide] = useVisit<'activity' | 'actions'>('desk.side', 'activity')
  const [creating, setCreating] = useState(false)
  const [running, setRunning] = useState<ActionView | null>(null)
  // The editor for a new action takes the desk's place, and scrolls inside the window where the desk fills it.
  if (creating)
    return (
      <div className="py-6 desk:h-full desk:overflow-y-auto">
        <ActionEditor onDone={() => setCreating(false)} />
      </div>
    )
  const seg = (to: 'activity' | 'actions', label: string) => (
    <button type="button" aria-pressed={side === to} onClick={() => setSide(to)} className={`flex-1 rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors ${side === to ? 'bg-ink-800 text-ink-50' : 'text-ink-400 hover:text-ink-200'}`}>
      {label}
    </button>
  )
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-5 py-6 xl:grid-cols-[minmax(0,1fr)_minmax(300px,360px)] 2xl:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] desk:h-full desk:grid-rows-[minmax(0,1fr)] desk:pb-0">
      {/* Narrower than a desk, the two halves take turns. */}
      <div role="group" aria-label="Show" className="sticky top-2 z-20 flex gap-1 rounded-full border border-ink-700 bg-ink-900/90 p-1 backdrop-blur-xl xl:hidden">
        {seg('activity', 'Activity')}
        {seg('actions', 'Actions')}
      </div>
      <div className={`min-w-0 space-y-8 desk:min-h-0 desk:overflow-y-auto desk:pr-2 desk:pb-10 ${side === 'actions' ? 'max-xl:hidden' : ''}`}>
        <Head />
        <WaitingOnYou />
        <UnderWay />
        <Finished />
      </div>
      <aside aria-label="Actions" className={`min-w-0 xl:sticky xl:top-6 xl:max-h-[calc(100dvh-3rem)] xl:self-start desk:static desk:flex desk:max-h-none desk:min-h-0 desk:flex-col desk:self-stretch ${side === 'activity' ? 'max-xl:hidden' : ''}`}>
        <ActionsBar actions={actions} loading={list.isLoading} onRun={setRunning} onCreate={() => setCreating(true)} />
      </aside>
      {running && <RunDrawer action={running} onClose={() => setRunning(null)} />}
    </div>
  )
}

/** The desk's heading, and the pages about runs that are not on it. */
function Head() {
  const canAudit = useCan('audit.view')
  return (
    <div className="flex flex-wrap items-center gap-3">
      <h1 className="page-title min-w-0 flex-1">Self-service</h1>
      <div className="flex flex-wrap gap-2">
        <Link to={{ page: 'action-schedules' }} className="btn btn-ghost">
          Schedules
        </Link>
        {canAudit && (
          <Link to={{ page: 'action-insights' }} className="btn btn-ghost">
            Insights
          </Link>
        )}
      </div>
    </div>
  )
}

/** A part of the desk: its heading, how many it holds, and what it holds. */
function Part({ title, count, quiet, children, mark }: { title: string; count?: number; quiet?: string | null; children?: ReactNode; mark?: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h2 id={id} className="flex items-center gap-2 border-b border-ink-800 pb-2.5 text-lg font-semibold tracking-tight text-ink-50">
        {mark}
        <span className="flex-1">{title}</span>
        {!!count && <span className="text-[13px] font-normal text-ink-400 tabular-nums">{count.toLocaleString('en-US')}</span>}
      </h2>
      {quiet ? <p className="py-3 text-sm text-ink-400">{quiet}</p> : children}
    </section>
  )
}

/**
 * Everything that waits on the reader, decided where it stands: the change
 * sets, runs, and schedules that wait for their word, the entries they vet,
 * and their own things that are failing or firing, worst first.
 */
function WaitingOnYou() {
  const { runs, people, settled } = useApprovals()
  const sets = useSetApprovals()
  const schedules = useScheduleApprovals()
  const held = useHeld()
  const mine = useMine()
  const alerts = useAlerts()
  const actions = useActions().data?.actions ?? []
  const name = useBlueprintName()
  const kinds = useBlueprints().data?.blueprints ?? []
  const zen = useZen()
  const titleOf = (action: string) => actions.find((a) => a.id === action)?.title ?? action
  const vetting = held.data?.waiting ?? []
  // The reader's own things that need them, when the hub knows what is theirs: what is failing, and what fires on it.
  const own = mine.data && perspectiveOf(mine.data).whose === 'yours' ? needsOf(yoursOf(mine.data), alertsOn(alerts.data?.alerts ?? [])).filter((n) => n.kind === 'alert' || n.level === 'red') : []
  const decisions = runs.length + sets.length + schedules.length
  // The count is what the reader decides here. What only needs them says its own number, in its own line.
  const count = decisions + vetting.length
  const row = 'flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2.5'
  const asked = (by: string, at: string) => (
    <span className="text-[12px] text-ink-400">
      asked by {by},{' '}
      <time dateTime={at} title={when(at)}>
        {ago(at)}
      </time>
    </span>
  )
  return (
    <div {...spot('desk.waiting')}>
      <Part title="Waiting on you" count={count} mark={count > 0 ? <Hourglass aria-hidden className="size-4 shrink-0 text-amber" /> : undefined} quiet={count + own.length === 0 ? (settled ? 'Nothing waits on you.' : 'Loading…') : null}>
        <ErrorNote error={held.error} />
        {decisions > 0 && (
          <div className="mt-3">
            <h3 className="text-[12px] font-medium text-ink-400">{waitingWords({ runs: runs.length, sets: sets.length, schedules: schedules.length }, 'for your approval')}</h3>
            <ul className="@container mt-1 divide-y divide-ink-800/70 border-y border-ink-800/70">
              {sets.map((s) => (
                <li key={s.id} className={row}>
                  <div className="flex min-w-0 flex-1 basis-64 flex-wrap items-baseline gap-x-2.5">
                    <Link to={{ page: 'action-set', id: s.id }} className="text-sm font-medium text-ink-50 hover:underline">
                      {s.title}
                    </Link>
                    <span className="min-w-0 text-[13px] text-ink-300">{setSaid(s)}</span>
                    {asked(s.by, s.createdAt)}
                  </div>
                  <SetDecide set={s} what={`change set ${s.title}, asked by ${s.by}`} />
                </li>
              ))}
              {runs.map((r) => {
                const person = people[addressKey(r.by)]
                // The icon every person has says nothing of this one: their initial does.
                const face = person && person.icon !== kinds.find((b) => b.id === person.blueprint)?.icon ? person.icon : null
                return <WaitingRun key={r.id} run={r} action={actions.find((a) => a.id === r.action)} asker={person?.title ?? r.by} face={face} />
              })}
              {schedules.map((s) => (
                <li key={s.id} className={row}>
                  <div className="flex min-w-0 flex-1 basis-64 flex-wrap items-baseline gap-x-2.5">
                    <Link to={{ page: 'action-schedules', id: s.id }} className="text-sm font-medium text-ink-50 hover:underline">
                      {s.title}
                    </Link>
                    <span className="min-w-0 text-[13px] text-ink-300">
                      {titleOf(s.action)}
                      {s.targetTitle ? ` on ${s.targetTitle}` : ''} · {s.when}
                    </span>
                    {asked(s.owner, s.createdAt)}
                  </div>
                  <ScheduleDecide schedule={s} what={`schedule ${s.title}, asked by ${s.owner}`} />
                </li>
              ))}
            </ul>
          </div>
        )}
        {vetting.length > 0 && held.data && (
          <div className="mt-5">
            <h3 className="text-[12px] font-medium text-ink-400">{vetting.length === 1 ? '1 new entry waits for you to vet it' : `${vetting.length.toLocaleString('en-US')} new entries wait for you to vet them`}</h3>
            <ul className="mt-1 divide-y divide-ink-800/70 border-y border-ink-800/70">
              {vetting.map((e) => (
                <li key={`${e.blueprint}:${e.key}`}>
                  <HeldRow entry={e} data={held.data} kind={name(e.blueprint)} />
                </li>
              ))}
            </ul>
          </div>
        )}
        {own.length > 0 && <Yours needs={own} name={name} zen={zen} />}
      </Part>
    </div>
  )
}

/**
 * A run that waits for the reader's word, as one row: what it is on and where
 * that is, the action and why it was asked, what it will do, and who asked.
 * It folds by the width of its list, not the window's: what it will do goes
 * under its name, then the buttons under both. The page has the whole plan.
 */
function WaitingRun({ run: r, action, asker, face }: { run: ActionRun; action: ActionView | undefined; /** Their name, or their address. */ asker: string; /** Their picture. */ face: string | null }) {
  const title = action?.title ?? r.action
  const on = targetOf(r)
  const under = [on ? title : null, r.why].filter(Boolean).join(' · ')
  const said = `Asked by ${asker}${asker === r.by ? '' : ` (${r.by})`}${r.agent ? `, through ${r.agent}` : ''}`
  const planning = plannedInput(action?.inputs)
  const sentence = planning ? r.inputs[planning] : undefined
  return (
    <li className="grid grid-cols-[24px_minmax(0,1fr)_auto_auto_auto] items-center gap-x-3 py-2 @max-[861px]:grid-cols-[24px_minmax(0,1fr)_auto_auto] @max-[861px]:gap-y-[7px] @max-[561px]:grid-cols-[24px_minmax(0,1fr)_auto]">
      <span aria-hidden className="grid size-6 place-items-center text-ink-300 @max-[861px]:mt-1 @max-[861px]:self-start">
        <Icon name={action ? iconOf(action) : ACTION_ICON} className="size-6" />
      </span>
      <div className={`min-w-0 ${r.plan ? '@max-[561px]:col-span-2' : ''}`}>
        <div className="flex min-w-0 items-center gap-x-2 gap-y-0.5 @max-[561px]:flex-wrap">
          <Link to={{ page: 'action-run', id: r.id }} className="min-w-0 truncate text-sm font-semibold text-ink-50 hover:underline @max-[561px]:[overflow-wrap:anywhere] @max-[561px]:whitespace-normal">
            {on ?? title}
          </Link>
          <WhereChip where={r.plan?.where} small />
        </div>
        {under && (
          <p className="truncate text-[12px] text-ink-400 @max-[561px]:whitespace-normal" title={under}>
            {under}
          </p>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-1.5 @max-[861px]:col-start-2 @max-[861px]:row-start-2 @max-[861px]:justify-start @max-[861px]:empty:hidden">{r.plan && <PlanCounts plan={r.plan} said={typeof sentence === 'string' ? sentence : undefined} />}</div>
      <div className={`flex min-w-13 items-center gap-1.5 text-[12px] text-ink-400 @max-[861px]:col-start-3 @max-[861px]:row-start-1 @max-[561px]:min-w-0 ${r.plan ? '@max-[861px]:row-span-2 @max-[561px]:row-span-1 @max-[561px]:row-start-2' : ''}`}>
        <span title={said}>
          <Face email={asker} icon={face} className="size-[22px] text-[11px]" />
          <span className="sr-only">{said},</span>
        </span>
        <time dateTime={r.createdAt} title={when(r.createdAt)}>
          {age(r.createdAt)}
          <span className="sr-only"> ago</span>
        </time>
      </div>
      <div className={`@max-[861px]:col-start-4 @max-[861px]:row-start-1 @max-[561px]:col-span-2 @max-[561px]:col-start-2 ${r.plan ? '@max-[861px]:row-span-2 @max-[561px]:row-span-1 @max-[561px]:row-start-3' : '@max-[561px]:row-start-2'}`}>
        <RowDecide run={r} fill what={`${named(title, r)}, asked by ${asker}`} />
      </div>
    </li>
  )
}

/** The reader's own things that are failing or firing: the worst few, and the rest on Now. In zen mode, one quiet line that leads there. */
function Yours({ needs, name, zen }: { needs: ReturnType<typeof needsOf>; name: (id: string) => string; zen: boolean }) {
  const words = `${needs.length.toLocaleString('en-US')} of your things ${needs.length === 1 ? 'needs' : 'need'} you`
  if (zen)
    return (
      <p className="mt-5 text-[13px] text-ink-300">
        <Link to={{ page: 'now' }} className="font-medium text-ink-100 underline decoration-ink-600 underline-offset-4 hover:decoration-ink-300">
          {words}, when you are ready
        </Link>
      </p>
    )
  return (
    <div className="mt-5">
      <h3 className="flex items-baseline justify-between text-[12px] font-medium text-ink-400">
        {words}
        {needs.length > OWN_FIRST && (
          <Link to={{ page: 'now' }} className="text-ink-200 hover:text-ink-50 hover:underline">
            All on Now
          </Link>
        )}
      </h3>
      <ul className="mt-1 divide-y divide-ink-800/70 border-y border-ink-800/70">
        {needs.slice(0, OWN_FIRST).map((n) => (
          <li key={`${n.kind}:${n.title}:${n.entity?.key ?? ''}`}>
            <NeedRow need={n} name={name} />
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Approve or decline a schedule where it waits. A decline asks why, since its owner reads it. */
function ScheduleDecide({ schedule, what }: { schedule: ActionSchedule; what: string }) {
  const control = useScheduleControl(schedule.id)
  return (
    <DecideButtons
      what={what}
      busy={control.approve.isPending || control.decline.isPending}
      error={control.approve.error ?? control.decline.error}
      onApprove={() => control.approve.mutate()}
      onDecline={() => {
        const why = prompt('Why decline it? The owner reads this.')
        if (why !== null) control.decline.mutate(why)
      }}
    />
  )
}

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/** The runs not yet ended, everyone's the reader may see, newest first. */
function UnderWay() {
  const me = useWhoAmI().data?.identity.name ?? ''
  const actions = useActions().data?.actions ?? []
  const runs = useActionRuns(new URLSearchParams({ state: 'queued,running', limit: String(RUNS_PAGE), group: 'origin', tz: zone() }), !!me)
  const lines = linesOf(runs.data?.runs ?? [], runs.data).sort((a, b) => b.at.localeCompare(a.at))
  return (
    <Part title="Under way" count={lines.length} quiet={lines.length ? null : runs.isLoading ? 'Loading…' : 'Nothing is running.'}>
      <ErrorNote error={runs.error} />
      <ul className="divide-y divide-ink-800/70 border-b border-ink-800/70">
        {lines.map((l) => (
          <LineRow key={lineKey(l)} line={l} actions={actions} me={me} who />
        ))}
      </ul>
    </Part>
  )
}

/**
 * What finished, on a timeline by day and hour: everyone's, the reader's own,
 * or what failed. A batch, a change set, and a schedule's day are one line
 * each. Older runs come a page at a time.
 */
function Finished() {
  const me = useWhoAmI().data?.identity.name ?? ''
  const actions = useActions().data?.actions ?? []
  const [filter, setFilter] = useVisit<FinishedFilter>('desk.finished', 'everyone')
  const [limit, setLimit] = useState(RUNS_PAGE)
  const runs = useActionRuns(finishedQuery(filter, me, limit, zone()), !!me)
  const days = timeline(linesOf(runs.data?.runs ?? [], runs.data))
  const none = filter === 'mine' ? 'You have not run anything yet.' : filter === 'failed' ? 'Nothing failed.' : 'Nothing has finished yet.'
  const tabs: { id: FinishedFilter; label: string }[] = [
    { id: 'everyone', label: 'Everyone' },
    { id: 'mine', label: 'Mine' },
    { id: 'failed', label: 'Failed' },
  ]
  return (
    <section aria-labelledby="desk-finished" className="min-w-0">
      <div className="flex flex-wrap items-end gap-x-4 border-b border-ink-800">
        <h2 id="desk-finished" className="flex-1 pb-2.5 text-lg font-semibold tracking-tight text-ink-50">
          Finished
        </h2>
        <Tabs id="desk-finished-tabs" label="Whose runs" tabs={tabs} value={filter} onChange={(f) => (setFilter(f), setLimit(RUNS_PAGE))} />
      </div>
      <TabPanel id="desk-finished-tabs" value={filter}>
        <ErrorNote error={runs.error} />
        {days.length === 0 && <p className="py-3 text-sm text-ink-400">{runs.isLoading ? 'Loading…' : none}</p>}
        {days.map((d, i) => (
          <div key={d.day}>
            <h3 id={`desk-day-${i}`} className="mt-4 mb-1 text-[12px] font-medium text-ink-400">
              {d.day}
            </h3>
            <ol aria-labelledby={`desk-day-${i}`} className="border-t border-ink-800/70">
              {d.hours.map((h) => (
                <li key={h.hour} className="grid grid-cols-[3.25rem_minmax(0,1fr)] border-b border-ink-800/70">
                  <span className="border-r border-ink-800/70 pt-2.5 pr-2 text-right text-[12px] text-ink-400 tabular-nums">{h.hour}</span>
                  <ul className="divide-y divide-ink-800/70 pl-2">
                    {h.lines.map((l) => (
                      <LineRow key={lineKey(l)} line={l} actions={actions} me={me} who={filter !== 'mine'} />
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </div>
        ))}
        {runs.data?.more && limit < MOST && (
          <button type="button" onClick={() => setLimit(limit + RUNS_PAGE)} disabled={runs.isFetching} className="mt-3 block py-1 text-[13px] font-medium text-ink-200 hover:text-ink-50 disabled:text-ink-400">
            {runs.isFetching ? 'Loading…' : 'Show older runs'}
          </button>
        )}
      </TabPanel>
    </section>
  )
}
