// A run of an action: its page, with what happened step by step, what it
// ended with, and the log as it grows, and the list of runs the Self-service
// pages show.

import { AskAboutRun } from './Sprout.tsx'
import { Check, ChevronRight, Flag, Hand, KeyRound, CircleDot, Circle, CircleHelp, Hourglass, Minus, Play, RotateCcw, Square, Undo2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { changeInput, kindOf, plannedInput } from '../../shared/input-kinds.ts'
import { inSentence, isPlanned, withNames, type Planned } from '../../shared/planned.ts'
import { PlannedBar, PlannedChips, PlannedGroups, PlannedHeadline, WhereChip } from './Planned.tsx'
import { whyAsked, type ChangeStatement } from '../../shared/change.ts'
import { ChangeStatementView, RouteView } from './ChangeStatement.tsx'
import { runChanges } from '../../shared/list-change.ts'
import { entityId, isFinished, owedOf, owedWords, revealsAnswer, secretAnswer, type Action, type ActionView, type ActionInputDef, type ActionRun, type ActionRunState } from '../../shared/model.ts'
import { happened, iconOf, pickedUp, inputShown, named, outputsOf, ranInputs, targetOf, trackOf, waits, wroteBackOf } from '../actions.ts'
import { decidable, RUNS_PAGE, runImageUrl, useActionRun, useActionRuns, useActions, useApprovals, useBlueprints, useCan, useDecideRun, useScheduleApprovals, useSetApprovals, useViewingAs, useWhoAmI } from '../api.ts'
import { holdsDiff } from '../diff.ts'
import { ago, day, duration, stamp, when } from '../format.ts'
import { Icon } from '../icons.tsx'
import { ApproverFields, refusedInput, RUN_STATE, RunDrawer } from './ActionForm.tsx'
import { askWords } from '../../shared/asker.ts'
import { approverInputs } from '../../shared/asked.ts'
import { AskerMark, useAsker } from './Asker.tsx'
import { ListChangeView } from './ListChange.tsx'
import { Markdown } from './Markdown.tsx'
import { DiffView } from './Diff.tsx'
import { AnsiText, RunLog } from './RunLog.tsx'
import { RunTrack } from './RunTrack.tsx'
import { JsonView } from './JsonView.tsx'
import { jsonOf } from '../json.ts'
import { plain as plainText } from '../runlog.ts'
import { onTold, secretRows, toldOf, toldTable, toldText, waitingFor, type Told, type ToldRow, type Waiting } from '../told.ts'
import { Badge, Button, CopyButton, DownloadButton, Empty, ErrorNote, External, Kicker, Link, Panel, SlimCard, TabPanel, Tabs, input, useNow } from './ui.tsx'
import { BatchRunRow } from './BatchLine.tsx'
import { ScheduleCard } from './Schedules.tsx'
import { ScheduleDayRow } from './ScheduleLine.tsx'
import type { ActionBatchSummary, ChangeSetSummary, ScheduleDay } from '../../shared/api.ts'
import { SetRunRow } from './ChangeSet.tsx'
import { Explain } from './Explain.tsx'
import { saysWhy, WhyLine } from './WhyLine.tsx'
import { useHere, useVisit } from '../trail.ts'

/**
 * One input a run was given, read as its kind reads: a moment on the
 * reader's own clock with the instant behind it, an id letter by letter, and
 * anything else as words that keep their lines. An entity is named by its
 * title where the hub sent one in `titles`, with its id beside it.
 */
function Given({ def, value, titles = {} }: { def: ActionInputDef | undefined; value: unknown; titles?: Record<string, string> }) {
  const shows = kindOf(def?.type ?? 'string').shows
  const text = inputShown(def, value)
  if (!text) return <dd className="min-w-0 text-ink-400">Not given</dd>
  const ids = shows === 'entity' ? (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string' && v !== '') : []
  if (ids.some((id) => titles[id])) {
    return (
      <dd className="min-w-0 space-y-1 text-ink-100">
        {ids.map((id) => (
          <div key={id} className="break-words">
            {titles[id] && <>{titles[id]} </>}
            <span className="break-all font-mono text-[12px] text-ink-400">{id}</span>
          </div>
        ))}
      </dd>
    )
  }
  if (shows === 'instant' && typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
    return (
      <dd className="min-w-0 text-ink-100">
        <time dateTime={value} title={value}>
          {text}
        </time>
      </dd>
    )
  }
  return <dd className={`min-w-0 whitespace-pre-wrap break-words text-ink-100 ${shows === 'entity' ? 'font-mono text-[12px]' : ''}`}>{text}</dd>
}

/**
 * A long text a run was given, such as a plan: folded under its title until
 * the reader opens it, then read as what its input says it is: Markdown as a
 * document, a plain diff as a diff, and anything else as it was sent, in the
 * terminal colours it carries. It can be copied or kept as a file, without the
 * colours, without opening it.
 */
function Attached({ run, name, title, text, markdown, first = false }: { run: string; name: string; title: string; text: string; markdown: boolean; first?: boolean }) {
  const [open, setOpen] = useState(first)
  const lines = text.replace(/\n$/, '').split('\n').length
  const body = `attached-${name}`
  const words = useMemo(() => plainText(text), [text])
  const diff = useMemo(() => !markdown && holdsDiff(text), [markdown, text])
  const box = { id: body, tabIndex: 0, role: 'region', 'aria-label': title }
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
        <h2>
          <button type="button" aria-expanded={open} aria-controls={body} onClick={() => setOpen((o) => !o)} className="flex min-h-6 items-center gap-2 rounded-sm text-left hover:text-ink-100">
            <ChevronRight aria-hidden className={`size-3.5 text-ink-300 ${open ? 'rotate-90' : ''}`} />
            <Kicker>{title}</Kicker>
            <span className="text-[12px] text-ink-300">
              {lines.toLocaleString()} {lines === 1 ? 'line' : 'lines'}
            </span>
          </button>
        </h2>
        <div className="ml-auto flex items-center gap-1">
          <CopyButton text={words} what={title} />
          <DownloadButton text={words} file={`${run}-${name}.${markdown ? 'md' : 'txt'}`} what={title} />
        </div>
      </div>
      {open &&
        (markdown || diff ? (
          <div {...box} className="max-h-[70vh] overflow-auto border-t border-ink-800 px-4 py-4">
            {markdown ? <Markdown document text={words} /> : <DiffView text={text} />}
          </div>
        ) : (
          <pre {...box} className="max-h-[70vh] overflow-auto whitespace-pre border-t border-ink-800 px-4 py-3 font-mono text-[12px] text-ink-100">
            <AnsiText text={text} />
          </pre>
        ))}
    </Panel>
  )
}

/** One run. While it waits for a decision the page is the decision; once decided it is the run: its steps, then its log. */
export function ActionRunPage({ id }: { id: string }) {
  const run = useActionRun(id)
  const actions = useActions()
  const told = useSyncExternalStore(onTold, () => toldOf(id), () => undefined)
  const waiting = useSyncExternalStore(onTold, () => waitingFor(id), () => undefined)
  const [again, setAgain] = useState(false)
  // A step the track asked the log to open, with when it asked, so asking for the same step again moves the log again.
  const [reveal, setReveal] = useState<{ step: number; at: number }>()
  // One clock for the whole page while the run is under way, so every time on it moves together.
  const now = useNow(!!run.data && !isFinished(run.data.state))
  const blueprints = useBlueprints().data?.blueprints
  const askerOf = useAsker(run.data?.people, run.data?.machines)
  useHere(run.data && named(actions.data?.actions.find((a) => a.id === run.data.action)?.title ?? run.data.action, run.data))
  if (run.isLoading) return <div className="py-12 text-sm text-ink-400">Loading…</div>
  if (!run.data) return <Empty>No run {id}.</Empty>
  const r = run.data
  const action = actions.data?.actions.find((a) => a.id === r.action)
  const title = action?.title ?? r.action
  // An input whose kind is prose is read, not glanced at: it gets its own panel, before the log.
  const isProse = (k: string, v: unknown) => shownAs(k, v) === 'prose'
  // An attachment is long and read only now and then: it gets its own panel too, folded until it is opened.
  const isAttached = (k: string, v: unknown) => shownAs(k, v) === 'attachment'
  const shownAs = (k: string, v: unknown) => (action?.inputs[k] && typeof v === 'string' && v.trim() !== '' ? kindOf(action.inputs[k].type).shows : null)
  // What the form asked for this run, in the order it asked, which the stored run does not keep; an input the action no longer has comes last.
  const given = ranInputs(action?.inputs, r.inputs)
  const prose = given.filter(([k, v]) => isProse(k, v)) as [string, string][]
  const attached = given.filter(([k, v]) => isAttached(k, v)) as [string, string][]
  // What the run does to each list it edits, against the list kept when it was asked: shown on its own, so whoever approves reads the change itself.
  const changed = Object.entries(runChanges(action?.inputs, r.inputs, r.current))
  // The change the run states is read whole, above the decision it asks for.
  const stating = changeInput(action?.inputs)
  const statement = stating && r.inputs[stating] && typeof r.inputs[stating] === 'object' ? (r.inputs[stating] as ChangeStatement) : null
  // What it plans to change, thing by thing: counted on the fold, drawn whole above the decision.
  const planning = plannedInput(action?.inputs)
  const planned = planning ? plannedOf(r.inputs[planning], r.plannedNames) : null
  const plain = given.filter(([k, v]) => !isProse(k, v) && !isAttached(k, v) && !changed.some(([n]) => n === k) && !(statement && k === stating) && !(planned && k === planning))
  const outputs = outputsOf(r)
  const wroteBack = wroteBackOf(r)
  const deciding = r.state === 'awaiting'
  // Why a plan came to the reader, said beside the decision it bears on.
  const reasons = planned && r.routed?.reasons?.length ? whyAsked(r.routed.reasons, statement ?? {}, (id) => inSentence(blueprints?.find((b) => b.id === id)?.title ?? id), planned.asks) : []
  const stated = !!planned || changed.length > 0 || !!statement || prose.length > 0
  const changes = (
    <>
      {planned && <PlannedGroups planned={planned} />}
      {changed.length > 0 && (
        <Panel>
          <h3 className="border-b border-ink-800 px-4 py-2">
            <Kicker>What its lists hold after it</Kicker>
          </h3>
          <div className="divide-y divide-ink-800">
            {changed.map(([k, c]) => (
              <section key={k} aria-label={action?.inputs[k]?.title ?? k} className="px-4 py-3">
                <p className="mb-1.5 text-sm text-ink-300">
                  {action?.inputs[k]?.title ?? k}
                  <span className="text-ink-400">, against what it held when it was asked</span>
                </p>
                <ListChangeView change={c} text={(v) => kindOf(action!.inputs[k]!.type).text(v)} />
              </section>
            ))}
          </div>
        </Panel>
      )}
      {!planned && statement && <ChangeStatementView statement={statement} digest={r.statementDigest} waiting={deciding} />}
      {!planned && statement && r.routed && <RouteView routing={r.routed} statement={statement} />}
      {prose.map(([k, v]) => (
        <Panel key={k}>
          <h3 className="border-b border-ink-800 px-4 py-2">
            <Kicker>{action?.inputs[k]?.title ?? k}</Kicker>
          </h3>
          <Markdown text={v} className="px-4 py-3" />
        </Panel>
      ))}
    </>
  )
  const plans = (first: boolean) => attached.map(([k, v]) => <Attached key={k} run={r.id} name={k} title={action?.inputs[k]?.title ?? k} text={v} markdown={action?.inputs[k]?.format === 'markdown'} first={first} />)
  // What the changes hold, named on the fold where no plan counts them, so the reader knows what opening it shows.
  const holds = [...changed.map(([k]) => action?.inputs[k]?.title ?? k), ...(statement ? ['The change it states'] : []), ...prose.map(([k]) => action?.inputs[k]?.title ?? k)]
  const inputs = (plain.length > 0 || statement) && <Record plain={plain} action={action} titles={r.inputTitles} statement={statement} />
  // A plan is read as its sentences: what proves it (the statement, its route, the whole plan, the inputs) folds into one record under them.
  const record = planned ? (
    <TheRecord>
      {statement && <ChangeStatementView statement={statement} digest={r.statementDigest} waiting={deciding} />}
      {statement && r.routed && <RouteView routing={r.routed} statement={statement} />}
      {plans(false)}
      {inputs}
    </TheRecord>
  ) : (
    inputs
  )
  const approver = r.decidedBy && r.decidedAt && !['awaiting', 'declined', 'returned'].includes(r.state) ? { by: r.decidedBy, at: r.decidedAt } : null
  const who = askerOf(r)
  const asked = (
    <span className="flex items-center gap-3" title={[r.agent ?? r.event ?? r.through, r.by, r.requestedFor].filter(Boolean).join(', for ')}>
      <AskerMark who={who} />
      <span>
        Asked by <span className="text-ink-100">{who.said}</span>
        {r.requestedFor && r.requesterDecides && ' · whoever it is for may decide it'} · <span title={when(r.createdAt)}>{ago(r.createdAt, now)}</span>
      </span>
    </span>
  )
  const controls = (
    <div className={`flex flex-wrap items-center gap-2 ${planned ? 'shrink-0 max-w-full' : ''}`}>
      {r.state === 'running' && r.canStop && <Stop run={r} />}
      <AskAboutRun id={r.id} />
      {action?.canRun && (
        <Button kind="ghost" onClick={() => setAgain(true)}>
          <span className="flex items-center gap-1.5">
            <RotateCcw aria-hidden className="size-3.5" /> Run again
          </span>
        </Button>
      )}
      {r.link && (
        <External href={r.link} className="btn btn-ghost">
          Watch it there
        </External>
      )}
    </div>
  )
  // Why it was asked is said once, on this line: as its asker said it, or as its plan does.
  const why = { about: { ...r, ...(r.why || !planned?.why ? {} : { why: planned.why }) }, found: r.workFound, owed: !!r.statementDigest || !!r.agent }
  const slim = (saysWhy(why) || r.explains) && (
    <SlimCard>
      {saysWhy(why) && <WhyLine {...why} />}
      {r.explains && <Explain run={r.id} moves={run.dataUpdatedAt} />}
    </SlimCard>
  )
  const crumb = (
    <nav aria-label="Breadcrumb" className={planned ? 'min-w-0 truncate [&_*]:whitespace-nowrap' : undefined}>
      <Kicker>
        <Link to={{ page: 'desk' }} className="hover:text-ink-200">
          Self-service
        </Link>{' '}
        /{' '}
        <span className={planned ? 'hidden sm:inline' : undefined}>
          <Link to={{ page: 'actions', id: r.action }} className="hover:text-ink-200">
            {title}
          </Link>{' '}
          /{' '}
        </span>
        run <span className="font-mono normal-case tracking-normal">{r.id}</span>
      </Kicker>
    </nav>
  )
  const announced = (
    <div className="sr-only" aria-live="polite">
      {`Run ${STATE_WORD[r.state]}`}
    </div>
  )
  return (
    <div className={planned ? 'max-w-[920px] py-4' : 'space-y-6 py-6'}>
      {planned ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {crumb}
            {controls}
          </div>
          <header className="mt-1.5 space-y-2">
            <PlannedHeadline planned={planned} />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-ink-300">
              <WhereChip where={planned.where} />
              {!deciding && <StatePill run={r} now={now} />}
              {r.entity && (
                <span className="hidden sm:inline">
                  on{' '}
                  <Link to={{ page: 'entity', ...r.entity }} className="text-ink-100 hover:underline">
                    {targetOf(r)}
                  </Link>
                </span>
              )}
              {asked}
              {r.label && <span className="font-mono text-[12px] wrap-anywhere text-ink-400">{r.label}</span>}
              {deciding && (
                <span className="sm:ml-auto">
                  <PlannedBar planned={planned} />
                </span>
              )}
            </div>
            {announced}
          </header>
          {slim && <div className="mt-3.5">{slim}</div>}
        </>
      ) : (
        <>
          {crumb}
          <header className="flex flex-wrap items-start gap-x-4 gap-y-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-ink-800 bg-ink-850">
              <Icon name={iconOf(action ?? {})} className="size-6" />
            </span>
            <div className="min-w-0 flex-1 basis-64">
              <h1 className="page-title">
                {title}
                {r.entity && (
                  <>
                    <span className="text-ink-400"> on </span>
                    <Link to={{ page: 'entity', ...r.entity }} className="hover:underline">
                      {targetOf(r)}
                    </Link>
                  </>
                )}
              </h1>
              {r.entity && targetOf(r) !== r.entity.key && <p className="mt-1.5 font-mono text-[12px] wrap-anywhere text-ink-400">{r.entity.key}</p>}
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-ink-300">
                <StatePill run={r} now={now} />
                {asked}
                {approver && (
                  <span>
                    Approved by <span className="text-ink-100">{approver.by}</span> <span title={when(approver.at)}>{ago(approver.at, now)}</span>
                  </span>
                )}
                {pickedUp(r, action) && <span>{pickedUp(r, action)}</span>}
                {r.label && <span className="font-mono text-[12px] wrap-anywhere text-ink-400">{r.label}</span>}
              </div>
              {announced}
            </div>
            {controls}
          </header>
          {slim}
        </>
      )}
      <div className={planned ? 'mt-4 space-y-5' : 'space-y-6'}>
        {r.changeSet && (
          <p className="text-sm text-ink-300">
            This run is one of a change set, decided as one.{' '}
            <Link to={{ page: 'action-set', id: r.changeSet }} className="text-ink-100 underline hover:text-ink-50">
              {r.state === 'awaiting' ? 'Read and decide the whole set' : 'Open the change set'}
            </Link>
          </p>
        )}
        {r.summary && <p className="max-w-3xl whitespace-pre-line text-sm text-ink-200">{r.summary}</p>}
        <Asks run={r} />
        {deciding ? (
          <>
            {planned && changes}
            {!planned && stated && (
              <section aria-labelledby="asked-to-approve" className="space-y-4 rounded-xl border border-amber/35 bg-linear-to-b from-amber/6 to-ink-900 to-60% px-4 py-5 md:px-6">
                <h2 id="asked-to-approve">
                  <Kicker>What you are asked to approve</Kicker>
                </h2>
                {changes}
              </section>
            )}
            {!planned && plans(false)}
            {r.decidedBy && r.note && <DecisionNote run={r} />}
            {/* A run of a change set is decided on the set's page, so what makes it worth a look is said here alone. */}
            {r.changeSet && reasons.length > 0 && <Reasons groups={reasons} />}
            {!r.changeSet && (
              <div className="md:sticky md:bottom-4 md:z-10">
                <Decide run={r} action={action} reasons={reasons} />
              </div>
            )}
            {record && <div className={planned ? 'pt-1' : undefined}>{record}</div>}
          </>
        ) : (
          <>
            {planned && <Folded planned={planned} approver={approver} changes={changes} open={!r.startedAt} />}
            {!planned && (stated || attached.length > 0) && (
              <Approved approved={!!approver} planned={planned} holds={holds} changes={stated ? changes : null} plans={attached.length > 0 ? plans(true) : null} open={!r.startedAt} />
            )}
            {r.decidedBy && (r.state === 'returned' || r.note) && <DecisionNote run={r} />}
            {r.state === 'queued' && (!r.changeSet || r.canStart) && <Withdraw run={r} action={action} />}
            <RunTrack parts={trackOf(happened(r, action, now))} now={now} onStep={(step) => setReveal({ step, at: Date.now() })} />
            {told !== undefined ? <ToldAnswer told={told} /> : waiting && <AnswerComing waiting={waiting} />}
            {(outputs.length > 0 || r.images.length > 0) && <Result run={r.id} outputs={outputs} images={r.images} />}
            {wroteBack.length > 0 && <WroteBack fields={wroteBack} />}
            <RunLog run={r} now={now} reveal={reveal} />
            {record}
          </>
        )}
      </div>
      {again && action && <RunDrawer action={action} start={{ entity: r.entity ? entityId(r.entity) : null, inputs: r.inputs }} onClose={() => setAgain(false)} />}
    </div>
  )
}

/**
 * What a decided run was asked to change, as one bar: whether it was
 * approved, what its plan counts, and a button for each thing it folds away,
 * since the reader came for how it runs now. Open at first while it has not
 * started.
 */
function Approved({ approved, planned, holds, changes, plans, open: first }: { approved: boolean; planned: Planned | null; holds: string[]; changes: ReactNode; plans: ReactNode; open: boolean }) {
  const [open, setOpen] = useState(first && !!changes)
  const [whole, setWhole] = useState(false)
  return (
    <section aria-labelledby="what-it-changes" className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-ink-800 bg-ink-900 px-4 py-2.5 text-[13px]">
        <h2 id="what-it-changes" className={`flex items-center gap-1.5 ${approved ? 'text-green' : 'text-ink-200'}`}>
          {approved && <Check aria-hidden className="size-3.5" />}
          {approved ? (planned ? 'Approved plan' : 'Approved') : planned ? 'Its plan' : 'What it changes'}
        </h2>
        {planned && <PlannedChips planned={planned} />}
        {!planned && holds.length > 0 && <span className="min-w-0 text-[12px] text-ink-300">{holds.join(' · ')}</span>}
        <span className="ml-auto flex flex-wrap gap-1">
          {changes && (
            <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="btn btn-ghost">
              What it changes
            </button>
          )}
          {plans && (
            <button type="button" aria-expanded={whole} onClick={() => setWhole((o) => !o)} className="btn btn-ghost">
              Whole plan
            </button>
          )}
        </span>
      </div>
      {open && changes}
      {whole && plans}
    </section>
  )
}

/** One reason a plan came to the reader: the reasons that say one thing, with how many, and what each is about. */
type Reason = ReturnType<typeof whyAsked>[number]

const reasonMark = (g: Reason) => (g.first.fence ? Hand : g.first.effect !== undefined ? KeyRound : Flag)

/** What each of the reasons that say one thing is about, where they are several. */
function About({ of }: { of: Reason }) {
  if (of.about.length <= 1) return null
  return (
    <ul aria-label="What each is about" className="mt-1 max-h-64 overflow-auto pr-4 font-mono text-[12px] leading-relaxed text-ink-300">
      {of.about.map((a, j) => (
        <li key={j} className="wrap-anywhere">
          {a}
        </li>
      ))}
    </ul>
  )
}

/** Why a plan came to the reader, one plain sentence a reason, each with what it is about. */
function Reasons({ groups, className = '' }: { groups: Reason[]; className?: string }) {
  return (
    <ul aria-label="Why it came to you" className={`grid gap-1.5 ${className}`}>
      {groups.map((g, i) => {
        const Mark = reasonMark(g)
        return (
          <li key={i} className="flex items-start gap-1.5 text-[13px] text-ink-100">
            <Mark aria-hidden className="mt-0.5 size-4 shrink-0 text-amber" />
            <div className="min-w-0">
              {g.says}
              <About of={g} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * A decided plan, as one bar under its sentence: who approved it and when, and
 * a chip a kind of change; it opens to what it changed, since the reader came
 * for how it runs now. Open at first while it has not started.
 */
function Folded({ planned, approver, changes, open }: { planned: Planned; approver: { by: string; at: string } | null; changes: ReactNode; open: boolean }) {
  return (
    <details open={open} data-sprout-panel="What it changes" className="group rounded-xl border border-ink-700 bg-ink-900">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3.5 gap-y-2 px-3.5 py-3 text-[14px] text-ink-200 [&::-webkit-details-marker]:hidden">
        <h2 className="min-w-0">
          {approver ? (
            <>
              <Check aria-hidden className="mr-1.5 inline size-4 align-[-3px] text-green" />
              <span className="font-medium text-ink-50">Approved</span> by {approver.by}, {stamp(approver.at)}
            </>
          ) : (
            <span className="font-medium text-ink-50">What it changes</span>
          )}
        </h2>
        <span className="text-[12px] text-ink-300 group-open:hidden">Show what it changed</span>
        <span className="hidden text-[12px] text-ink-300 group-open:inline">Hide what it changed</span>
        <span className="ml-auto">
          <PlannedChips planned={planned} />
        </span>
      </summary>
      <div className="space-y-5 px-3.5 pt-1.5 pb-3.5">{changes}</div>
    </details>
  )
}

/** What proves a plan, folded under it: its statement, its route, the whole plan, and its inputs. */
function TheRecord({ children }: { children: ReactNode }) {
  return (
    <details data-sprout-panel="The record" className="group border-t border-ink-800 pt-3.5">
      <summary className="flex cursor-pointer list-none items-baseline gap-3 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-3.5 self-center text-ink-300 group-open:rotate-90" />
        <h2>
          <Kicker>The record</Kicker>
        </h2>
        <span className="text-[12px] text-ink-400">Whole plan, statement, inputs, digests</span>
      </summary>
      <div className="mt-4 space-y-4">{children}</div>
    </details>
  )
}

/** Where a run stands, with how long it has stood there or how long it took, as a pill in the state's colour with a dot, and the word beside it. */
function StatePill({ run: r, now }: { run: ActionRun; now: number }) {
  const since = (at: string | null) => (at ? duration(now - new Date(at).getTime()) : null)
  const took = r.startedAt && r.finishedAt ? duration(new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) : null
  const word = r.retryAt && r.state === 'queued' ? ((r.attempt ?? 1) > 1 ? 'Retrying' : 'Starts later') : r.readyAt ? 'Ready to start' : r.state === 'awaiting' && r.canDecide ? 'Waiting for your approval' : cap(STATE_WORD[r.state])
  const time = r.state === 'awaiting' ? since(r.createdAt) : r.state === 'running' ? since(r.startedAt) : r.readyAt ? since(r.readyAt) : took && `took ${took}`
  return (
    <span className={`inline-flex items-center gap-2 rounded-full bg-current/12 px-2.5 py-0.5 text-[12px] font-medium ${RUN_STATE[r.state]}`}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      <span>
        {word}
        {(r.attempt ?? 1) > 1 && ` · try ${r.attempt}`}
        {time && ` · ${time}`}
      </span>
    </span>
  )
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)

/** A plan as the hub keeps it, its things called what the catalog calls them, or null when the run holds none. */
function plannedOf(value: unknown, names: ActionRun['plannedNames']): Planned | null {
  return isPlanned(value) ? withNames(value, names) : null
}

/** What the run was asked with, for the record: its plain inputs beside the change it states, kept as the JSON it is. */
function Record({ plain, action, titles, statement }: { plain: [string, unknown][]; action: Action | undefined; titles?: Record<string, string>; statement: ChangeStatement | null }) {
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      {plain.length > 0 && (
        <section aria-labelledby="run-inputs" className={`min-w-0 space-y-2 ${statement ? '' : 'lg:col-span-2'}`}>
          <h2 id="run-inputs" className="text-[12px] text-ink-400">
            Inputs
          </h2>
          <Panel>
            <dl className="grid grid-cols-1 gap-x-5 gap-y-1.5 px-4 py-3 text-[13px] sm:grid-cols-[auto_minmax(0,1fr)]">
              {plain.map(([k, v]) => {
                const tree = jsonOf(v)
                return (
                  <div key={k} className="contents">
                    <dt className="text-ink-400">{action?.inputs[k]?.title ?? k}</dt>
                    {tree ? (
                      <dd className="min-w-0">
                        <JsonView value={tree} what={action?.inputs[k]?.title ?? k} />
                      </dd>
                    ) : (
                      <Given def={action?.inputs[k]} value={v} titles={titles} />
                    )}
                  </div>
                )
              })}
            </dl>
          </Panel>
        </section>
      )}
      {statement && (
        <section aria-labelledby="run-statement" className={`min-w-0 space-y-2 ${plain.length ? '' : 'lg:col-span-2'}`}>
          <h2 id="run-statement" className="text-[12px] text-ink-400">
            Change statement
          </h2>
          <Panel className="px-4 py-2.5">
            <JsonView value={jsonOf(statement) ?? {}} what="the change statement" />
          </Panel>
        </section>
      )}
    </div>
  )
}

export const STATE_WORD: Record<ActionRunState, string> = { awaiting: 'waiting for approval', queued: 'queued', running: 'running', succeeded: 'succeeded', failed: 'failed', unknown: 'outcome unknown', declined: 'declined', cancelled: 'cancelled', returned: 'sent back' }

/** A run's state in a word, with the try it is on past its first: a run waiting for its next try is retrying, and one put off starts later, not merely queued. */
export function StateBadge({ run, large = false }: { run: Pick<ActionRun, 'state'> & Partial<Pick<ActionRun, 'attempt' | 'retryAt' | 'readyAt'>>; large?: boolean }) {
  // A run held before its first try waits for the start its asker or its route names; one held after a failed try is retrying.
  const word = run.retryAt && run.state === 'queued' ? ((run.attempt ?? 1) > 1 ? 'retrying' : 'starts later') : run.readyAt ? 'ready to start' : STATE_WORD[run.state]
  return (
    <Badge className={`border-ink-600 ${large ? 'px-2 py-0.5 text-[12px]' : ''}`}>
      <span className={RUN_STATE[run.state]}>{word}</span>
      {(run.attempt ?? 1) > 1 && <span className="ml-1 text-ink-400">· try {run.attempt}</span>}
    </Badge>
  )
}

/** What the backend said the run ended with, by name. A value that is a web address is a link. Whoever may see the run sees these. */
/** What the backend answered, held by this tab alone: the hub kept none of it, so the person copies it now or loses it. */
/** An answer this tab still waits for, with the step its backend is on, or one that was lost on the way. */
function AnswerComing({ waiting }: { waiting: Waiting }) {
  return (
    <section aria-label="Answer" className="rounded border border-edge bg-ink-900 p-3">
      <h2 className="label mb-2">Answer</h2>
      <p role="status" className="text-sm break-words text-ink-100">
        {waiting.lost ? 'The connection dropped before the answer came, so it is gone. Run it again to read it.' : (waiting.step?.message ?? 'Waiting for the answer.')}
      </p>
      {!waiting.lost && (
        <p role="note" className="mt-2 flex items-center gap-1.5 text-[13px] text-ink-200">
          <KeyRound aria-hidden className="size-3.5 shrink-0" />
          Keep this tab open: the answer comes here once and is not kept.
        </p>
      )}
    </section>
  )
}

export function ToldAnswer({ told }: { told: Told }) {
  return told.secret ? <SecretAnswer told={told} secret={told.secret} /> : <OpenAnswer told={told} />
}

/** An answer that holds a secret: each value on its own row, and a secret one as dots until the person asks to see it. */
function SecretAnswer({ told, secret }: { told: Told; secret: true | string[] }) {
  const rows = useMemo(() => secretRows(told.answer, secret), [told.answer, secret])
  return (
    <section aria-label="Answer" className="rounded border border-edge bg-ink-900 p-3">
      <h2 className="label mb-2">Answer</h2>
      <p role="note" className="mb-2.5 text-[13px] text-ink-200">
        This answer is not kept. Copy it now if you need it.
      </p>
      <dl className="divide-y divide-ink-800 rounded-sm border border-ink-800 bg-ink-950">
        {rows.map((row, i) => (
          <SecretRow key={i} row={row} />
        ))}
      </dl>
      {told.cut && <p className="mt-2 text-xs text-ink-400">The backend answered more than Orrery hands back: this is its start.</p>}
    </section>
  )
}

/** A secret's dots: always as many, so they say nothing of its length. */
const DOTS = '•'.repeat(12)

export function SecretRow({ row, beside = false }: { row: ToldRow; /** The name, the value, and its buttons stand on one line. */ beside?: boolean }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState<'done' | 'failed' | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const said = (how: 'done' | 'failed') => {
    setCopied(how)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(null), 1500)
  }
  const copy = () => void navigator.clipboard.writeText(row.value).then(() => said('done'), () => said('failed'))
  const button = 'min-w-[64px] rounded border border-edge px-[10px] py-[6px] text-[13px] text-ink-100 hover:bg-ink-800'
  return (
    <div className={beside ? 'flex flex-wrap items-center gap-x-[10px] gap-y-[2px]' : 'px-[12px] py-[10px]'}>
      <dt className={beside ? 'w-[130px] text-[13px] text-ink-300' : 'mb-[4px] text-[12px] text-ink-400'}>{row.name}</dt>
      <dd className={`flex flex-wrap items-center gap-[8px] ${beside ? 'min-w-0 flex-1' : ''}`}>
        <span className="min-w-0 flex-[1_1_160px] font-mono text-[14px] break-words whitespace-pre-wrap text-ink-100">
          {row.hidden && !open ? (
            <>
              <span aria-hidden>{DOTS}</span>
              <span className="sr-only">Hidden</span>
            </>
          ) : (
            row.value || 'None'
          )}
        </span>
        {row.hidden && (
          <span className="flex gap-[8px]">
            <button type="button" className={button} aria-label={`${open ? 'Hide' : 'Show'} ${row.name}`} onClick={() => setOpen(!open)}>
              {open ? 'Hide' : 'Show'}
            </button>
            <button type="button" className={button} aria-label={`Copy ${row.name}`} onClick={copy}>
              <span aria-live="polite">{copied === 'done' ? 'Copied' : copied === 'failed' ? 'Not copied' : 'Copy'}</span>
            </button>
          </span>
        )}
      </dd>
    </div>
  )
}

function OpenAnswer({ told }: { told: Told }) {
  const text = toldText(told.answer)
  const table = useMemo(() => toldTable(told.answer), [told.answer])
  const [view, setView] = useState<'table' | 'text'>('table')
  const shown = table && view === 'table' ? 'table' : 'text'
  return (
    <section aria-label="Answer" className="rounded border border-edge bg-ink-900 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="label">Answer</h2>
        <div className="flex items-center gap-2">
          {table && <Tabs id="told" label="Show the answer as" tabs={[{ id: 'table', label: 'Table' }, { id: 'text', label: 'JSON' }]} value={view} onChange={setView} />}
          <CopyButton text={text} what="the answer" className="border border-edge" />
        </div>
      </div>
      <p role="note" className="mb-2 flex items-center gap-1.5 text-[13px] text-ink-200">
        <KeyRound aria-hidden className="size-3.5 shrink-0" />
        This answer is not kept. Copy it now if you need it.
      </p>
      <ToldBox table={!!table} shown={shown}>
        {shown === 'table' && table ? (
          <table className="w-full border-collapse text-left font-mono text-[12px]">
            <thead className="sticky top-0 bg-ink-900">
              <tr>
                {table.columns.map((c, i) => (
                  <th key={i} scope="col" className="border-b border-ink-800 px-2 py-1 font-medium text-ink-300">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, r) => (
                <tr key={r} className="border-b border-ink-800 last:border-0">
                  {row.map((cell, c) => (
                    <td key={c} className="px-2 py-1 align-top break-words whitespace-pre-wrap text-ink-100">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <pre className="p-2 font-mono text-sm break-all whitespace-pre-wrap text-ink-100">{text || 'It answered with nothing.'}</pre>
        )}
      </ToldBox>
      {table && (
        <p className="mt-2 text-xs text-ink-400">
          {table.rows.length} {table.rows.length === 1 ? 'row' : 'rows'}
          {table.rowCount !== null && table.rowCount !== table.rows.length ? ` of ${table.rowCount}` : ''}
          {table.hasMore ? '; the backend has more it did not send' : ''}
        </p>
      )}
      {told.cut && <p className="mt-2 text-xs text-ink-400">The backend answered more than Orrery hands back: this is its start.</p>}
    </section>
  )
}

/** The answer's box, which scrolls inside itself: the panel of its tabs where it shows as a table too. */
function ToldBox({ table, shown, children }: { table: boolean; shown: string; children: ReactNode }) {
  const box = 'max-h-[28rem] overflow-auto rounded-sm border border-ink-800 bg-ink-950'
  return table ? (
    <TabPanel id="told" value={shown} className={box}>
      {children}
    </TabPanel>
  ) : (
    <div tabIndex={0} aria-label="The answer" className={box}>
      {children}
    </div>
  )
}

function Result({ run, outputs, images }: { run: string; outputs: [string, string][]; images: string[] }) {
  return (
    <Panel>
      <h2 className="border-b border-ink-800 px-4 py-2">
        <Kicker>Result</Kicker>
      </h2>
      <dl className="divide-y divide-ink-800 text-sm">
        {images.map((name) => (
          <div key={name} className="flex items-start gap-3 px-4 py-2">
            <dt className="w-24 shrink-0 break-words pt-0.5 font-mono text-[12px] text-ink-300 sm:w-32">{name}</dt>
            <dd className="min-w-0 flex-1">
              <img src={runImageUrl(run, name)} alt={name} className="max-h-96 max-w-full rounded-sm border border-ink-700" />
            </dd>
          </div>
        ))}
        {outputs.map(([name, value]) => (
          <div key={name} className="flex items-start gap-3 px-4 py-2">
            <dt className="w-24 shrink-0 break-words pt-0.5 font-mono text-[12px] text-ink-300 sm:w-32">{name}</dt>
            <dd className="flex min-w-0 flex-1 items-start gap-3">
              {
                <>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words pt-0.5 font-mono text-[12px] text-ink-100">
                    {/^https?:\/\/\S+$/.test(value) ? (
                      <External href={value} className="underline">
                        {value}
                      </External>
                    ) : (
                      value
                    )}
                  </span>
                  <CopyButton text={value} what={name} />
                </>
              }
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

/** The fields the run wrote back on what it ran on once it succeeded, each with what it held before. */
function WroteBack({ fields }: { fields: ReturnType<typeof wroteBackOf> }) {
  return (
    <Panel>
      <h2 className="border-b border-ink-800 px-4 py-2">
        <Kicker>Wrote back</Kicker>
      </h2>
      <dl className="divide-y divide-ink-800 text-sm">
        {fields.map((w) => (
          <div key={w.field} className="flex items-start gap-3 px-4 py-2">
            <dt className="w-24 shrink-0 break-words pt-0.5 font-mono text-[12px] text-ink-300 sm:w-32">{w.field}</dt>
            <dd className="grid min-w-0 flex-1 gap-1 sm:grid-cols-2 sm:gap-3">
              <div className="min-w-0">
                <span className="label text-ink-500">Was</span>
                <p className="whitespace-pre-wrap break-words font-mono text-[12px] text-ink-300">{w.was}</p>
              </div>
              <div className="min-w-0">
                <span className="label text-ink-500">Now</span>
                <p className="whitespace-pre-wrap break-words font-mono text-[12px] text-ink-100">{w.now}</p>
              </div>
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

/** What a run asks for beyond its action: the tool tiers approving it grants, and the run it asks again for. Nothing for a run that asks for neither. */
function Asks({ run }: { run: ActionRun }) {
  const tiers = run.tiers ?? []
  if (!tiers.length && !run.revises) return null
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-300">
      {tiers.length > 0 && (
        <span className="flex flex-wrap items-center gap-1.5">
          {run.state === 'awaiting' ? 'Approving it grants its tools' : 'Asked for its tools'}
          {tiers.map((t) => (
            <Badge key={t} className="border-ink-600">
              {t}
            </Badge>
          ))}
        </span>
      )}
      {run.revises && (
        <span>
          Asks again for{' '}
          <Link to={{ page: 'action-run', id: run.revises }} className="text-ink-100 underline">
            a run sent back
          </Link>
        </span>
      )}
    </div>
  )
}

/** The note its decider left on a run: what to change, for one sent back, or why, for one approved or declined. */
function DecisionNote({ run }: { run: ActionRun }) {
  const verb = run.state === 'returned' ? 'Sent back' : run.state === 'declined' ? 'Declined' : 'Approved'
  return (
    <Panel className={run.state === 'returned' ? 'border-amber/40' : undefined}>
      <h2 className="border-b border-ink-800 px-4 py-2">
        <Kicker>
          {verb}
          {run.decidedBy ? ` by ${run.decidedBy}` : ''}
        </Kicker>
      </h2>
      <p className="whitespace-pre-wrap break-words px-4 py-3 text-sm text-ink-100">{run.note ?? 'No note was left.'}</p>
    </Panel>
  )
}

/** Approve, send back, or decline, for whoever may. A run sent back says what to change; a declined one is over. */
function Decide({ run, action, reasons }: { run: ActionRun; action: Action | undefined; reasons: Reason[] }) {
  const viewing = useViewingAs()
  const me = useWhoAmI()
  const decide = useDecideRun(run.id, run.statementDigest)
  const [note, setNote] = useState('')
  // What the run asks of whoever approves it: given here, and sent with the yes. An earlier yes's values are where these start.
  const gives = action ? approverInputs(action.inputs) : []
  const [given_, setGiven] = useState<Record<string, unknown>>(() => Object.fromEntries(gives.filter((n) => run.inputs[n] !== null && run.inputs[n] !== undefined).map((n) => [n, run.inputs[n]])))
  const refused = refusedInput(decide.approve.error, gives)
  const own = me.data?.identity.name === run.by
  const stays = staysWords(run, action, own)
  const canApprove = !!run.canDecide && !viewing
  const need = run.approvalsNeeded ?? 1
  const given = run.approvedBy ?? []
  const busy = decide.approve.isPending || decide.decline.isPending || decide.sendBack.isPending
  const route = run.routed?.route.to === 'people' ? run.routed.route : null
  // Who decides, in a few words: the people the route names and how many must agree, or the approvals the action asks.
  const who = route ? `${route.grants.flatMap((g) => g.values).join(', ')} · ${route.quorum} must agree` : need > 1 ? `${given.length} of ${need} approvals` : null
  const [whole, setWhole] = useState(false)
  const [first, ...others] = reasons
  const Mark = first && reasonMark(first)
  const so = given.length > 0 && `Approved so far by ${given.map((g) => g.by).join(', ')}`
  return (
    <section aria-label="Your decision" className="grid grid-cols-[minmax(0,1fr)] gap-2.5 rounded-xl border border-ink-700 bg-ink-850/95 px-4 py-3 shadow-[0_20px_40px_-20px_rgb(0_0_0/0.8)] backdrop-blur">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px] text-ink-300" aria-live="polite">
        <b className="basis-full font-medium text-ink-50 sm:basis-auto">{canApprove ? 'Your call' : waitsWords(run, own, canApprove)}</b>
        {first && Mark && (
          <span className={`flex min-w-0 flex-wrap items-center gap-x-1.5 ${canApprove ? 'sm:-ml-1.5' : ''}`}>
            <Mark aria-hidden className="size-4 shrink-0 text-amber" />
            <span className="min-w-0 text-ink-100">{first.says}</span>
            {!whole && (others.length > 0 || first.about.length > 1) && (
              <button type="button" onClick={() => setWhole(true)} className="whitespace-nowrap underline underline-offset-3 hover:text-ink-50">
                {others.length === 0 ? `All ${first.about.length.toLocaleString('en-US')}` : others.length === 1 ? '1 more reason' : `${others.length} more reasons`}
              </button>
            )}
          </span>
        )}
        <span className={reasons.length ? 'sm:ml-auto' : undefined}>
          {who ? `${who} · ` : ''}a decline from anyone ends it
        </span>
        {route?.by && (
          <span>
            Due {stamp(route.by)}
          </span>
        )}
        {stays && <span className="basis-full">{stays}</span>}
        {run.routeAsks && <span>{`It waits for ${owedWords(owedOf(run))}`}</span>}
        {so && <span>{so}</span>}
        {!canApprove && gives.length > 0 && <span>{`Whoever approves gives ${gives.map((n) => `${action!.inputs[n]!.title ?? n}${action!.inputs[n]!.required ? ' (required)' : ''}`).join(', ')}`}</span>}
      </div>
      {whole && first && (
        <div className={`-mt-1 grid gap-1.5 ${canApprove ? 'sm:pl-[64px]' : ''}`}>
          <About of={first} />
          {others.length > 0 && <Reasons groups={others} />}
        </div>
      )}
      {canApprove && action && gives.length > 0 && <ApproverFields action={action} run={run} names={gives} values={given_} onChange={(name, value) => setGiven((prev) => ({ ...prev, [name]: value }))} refused={refused} />}
      {canApprove && (
        <div className="flex min-w-0 flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
          <input
            aria-label="A note on your decision: why you approve or decline it, or what to change to send it back"
            placeholder="A note with your decision, or what to change to send it back"
            className={`${input} min-h-11 min-w-0 flex-1 md:min-h-0 md:basis-64`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button kind="danger" className="min-h-11 justify-center md:min-h-0" onClick={() => decide.decline.mutate(note.trim())} disabled={busy}>
            Decline
          </Button>
          <Button className="min-h-11 justify-center md:min-h-0" onClick={() => decide.sendBack.mutate(note.trim())} disabled={busy || !note.trim()} title={note.trim() ? undefined : 'Write what to change first'}>
            Send back
          </Button>
          <Button kind="solid" className="min-h-11 justify-center md:min-h-0" onClick={() => decide.approve.mutate({ ...(note.trim() ? { note: note.trim() } : {}), inputs: given_ })} disabled={busy}>
            <span className="flex items-center gap-1.5">
              <Check aria-hidden className="size-3.5" />
              Approve
            </span>
          </Button>
        </div>
      )}
      {((canApprove && own) || run.batch || (own && !viewing)) && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-300">
          {canApprove && own && <span>{waitsWords(run, own, canApprove)}</span>}
          {run.batch && (
            <Link to={{ page: 'action-batch', id: run.batch }} className="text-ink-100 underline hover:text-ink-50">
              {canApprove ? 'One of a batch: approve every run that waits on its page' : 'One of a batch: open it'}
            </Link>
          )}
          {own && !viewing && (
            <Button kind="ghost" className="min-h-11 md:min-h-0" onClick={() => decide.withdraw.mutate()} disabled={decide.withdraw.isPending}>
              Withdraw it
            </Button>
          )}
        </p>
      )}
      <ErrorNote error={decide.approve.error ?? decide.sendBack.error ?? decide.decline.error ?? decide.withdraw.error} />
    </section>
  )
}

/** What a run that waits says to its reader: whose approval it waits for, and whether that is theirs. */
export function waitsWords(run: Pick<ActionRun, 'heldFor' | 'approvers'>, own: boolean, canApprove: boolean): string {
  if (run.approvers?.length) return canApprove ? 'This run waits for your approval: you are one of the approvers it names.' : own ? 'You asked for this run. The approvers it names decide it.' : 'This run waits for the approvers it names.'
  if (run.heldFor === 'self') return own ? (canApprove ? 'You asked for this run, and it waits for your own approval. Read it, then decide.' : 'This run waits for your own approval.') : 'This run waits for the approval of the person who asked for it.'
  if (own) return canApprove ? 'You asked for this run. This action lets you approve it yourself.' : 'Waiting for someone else to approve this.'
  return canApprove ? 'This run waits for your approval.' : 'This run waits for approval.'
}

/** What a run that is called as a person, or answers once, says beside its decision: whose it stays, whoever approves it. */
export function staysWords(run: Pick<ActionRun, 'by' | 'startAt'>, action: Pick<Action, 'backend'> | undefined, own: boolean): string | null {
  const parts = [
    ...(action?.backend.type === 'webhook' && action.backend.onBehalf ? [`It runs as ${own ? 'you' : run.by}, whoever approves it.`] : []),
    ...(action && revealsAnswer(action) ? [`Its ${secretAnswer(action) ? 'secret' : 'answer'} is shown to ${own ? 'you' : 'them'} alone.`] : []),
    ...(run.startAt ? [`It starts no earlier than ${when(run.startAt)}.`] : []),
  ]
  return parts.length ? parts.join(' ') : null
}

/** For the person who asked, a run not started yet: started here when it waits for them, and withdrawn, save one of a change set, which is withdrawn whole. Nothing for anyone else. */
function Withdraw({ run, action }: { run: ActionRun; action: Action | undefined }) {
  const viewing = useViewingAs()
  const me = useWhoAmI()
  const decide = useDecideRun(run.id)
  if (viewing || me.data?.identity.name !== run.by) return null
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-ink-300">
      {run.canStart ? (
        <>
          <span>{action && revealsAnswer(action) ? `It is ready. Start it here, and its ${secretAnswer(action) ? 'secret' : 'answer'} shows on this page, to you alone.` : 'It is ready. It runs as you, so you start it.'}</span>
          <Button kind="solid" onClick={() => decide.start.mutate()} disabled={decide.start.isPending}>
            <span className="flex items-center gap-1.5">
              <Play aria-hidden className="size-3.5" /> Start it
            </span>
          </Button>
        </>
      ) : run.retryAt && run.startAt ? (
        `Starts ${when(run.retryAt)}.`
      ) : (
        'Not started yet.'
      )}
      {!run.changeSet && (
        <Button kind="ghost" onClick={() => decide.withdraw.mutate()} disabled={decide.withdraw.isPending}>
          Withdraw it
        </Button>
      )}
      <ErrorNote error={decide.start.error ?? decide.withdraw.error} />
    </div>
  )
}

/** For the person who asked, or an admin, a job's run under way can be stopped: the run ends cancelled and its job is stopped. Asked twice, since work under way is lost. */
function Stop({ run }: { run: ActionRun }) {
  const viewing = useViewingAs()
  const decide = useDecideRun(run.id)
  const [sure, setSure] = useState(false)
  if (viewing) return null
  if (!sure)
    return (
      <Button kind="danger" onClick={() => setSure(true)}>
        <span className="flex items-center gap-1.5">
          <Square aria-hidden className="size-3" /> Stop it
        </span>
      </Button>
    )
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm text-ink-200">
      Stop its job now? What it has done so far stays done.
      <Button kind="danger" onClick={() => decide.withdraw.mutate()} disabled={decide.withdraw.isPending}>
        Stop the job
      </Button>
      <Button kind="ghost" onClick={() => setSure(false)} disabled={decide.withdraw.isPending}>
        Keep it running
      </Button>
      <ErrorNote error={decide.withdraw.error} />
    </span>
  )
}

/** Approve or decline one run from the list of those waiting, without opening it. A reason for declining is given on its page, and so is the note that sends it back. */
export function RowDecide({ run, what, fill }: { run: ActionRun; what: string; fill?: boolean }) {
  const decide = useDecideRun(run.id, run.statementDigest)
  const action = useActions().data?.actions.find((a) => a.id === run.action)
  const me = useWhoAmI().data?.identity.name
  // An answer shown once shows on the run's page, to whoever asked, so they approve their own there.
  if (action && revealsAnswer(action) && me === run.by)
    return (
      <Link to={{ page: 'action-run', id: run.id }} className="text-sm text-ink-100 underline hover:text-ink-50">
        Decide on its page, where its answer shows once
      </Link>
    )
  // A run that asks its approver for values is decided on its page, where they are given with the yes.
  if (action && approverInputs(action.inputs).length)
    return (
      <Link to={{ page: 'action-run', id: run.id }} className="text-sm text-ink-100 underline hover:text-ink-50">
        Give what it asks, and decide, on its page
      </Link>
    )
  return <DecideButtons what={what} fill={fill} busy={decide.approve.isPending || decide.decline.isPending} error={decide.approve.error ?? decide.decline.error} onApprove={() => decide.approve.mutate()} onDecline={() => decide.decline.mutate('')} />
}

/** Approve and Decline side by side, for anything that waits for the reader's word, and what went wrong under them. `what` names it to a screen reader. */
export function DecideButtons({ what, fill, busy, error, onApprove, onDecline }: { what: string; /** Share the whole width where the list that holds them is a phone's. */ fill?: boolean; busy: boolean; error: unknown; onApprove: () => void; onDecline: () => void }) {
  const share = fill ? '@max-[561px]:flex-1 @max-[561px]:py-2' : ''
  return (
    <div className="flex flex-col items-start gap-1">
      <div className={`flex gap-1.5 ${fill ? '@max-[561px]:w-full' : ''}`}>
        <Button kind="solid" onClick={onApprove} disabled={busy} className={share}>
          Approve<span className="sr-only"> {what}</span>
        </Button>
        <Button kind="danger" onClick={onDecline} disabled={busy} className={share}>
          Decline<span className="sr-only"> {what}</span>
        </Button>
      </div>
      {!!error && (
        <span role="alert" className="whitespace-normal text-[12px] text-red">
          {error instanceof Error ? error.message : String(error)}
        </span>
      )}
    </div>
  )
}

export type RunsTab = 'mine' | 'approvals' | 'all'

/** How many runs a list reads at first, and how many more each time a person asks for older ones. The hub reads at most `MOST`. */
const PAGE = RUNS_PAGE
const MOST = 500

/** A run's state as a mark. `RunMark` says the state's word with it, so the mark is never alone. */
const RUN_MARK: Record<ActionRunState, ReactNode> = {
  awaiting: <Hourglass aria-hidden className="size-3.5 text-amber" />,
  queued: <Circle aria-hidden className="size-3.5 text-ink-400" />,
  running: <CircleDot aria-hidden className="size-3.5 text-orbit" />,
  succeeded: <Check aria-hidden className="size-3.5 text-green" />,
  failed: <X aria-hidden className="size-3.5 text-red" />,
  unknown: <CircleHelp aria-hidden className="size-3.5 text-amber" />,
  declined: <Minus aria-hidden className="size-3.5 text-ink-400" />,
  cancelled: <Minus aria-hidden className="size-3.5 text-ink-400" />,
  returned: <Undo2 aria-hidden className="size-3.5 text-amber" />,
}

/** A run's state: its mark for the eye, its word for a screen reader and a hover. */
export function RunMark({ state }: { state: ActionRunState }) {
  return (
    <span className="flex size-3.5 shrink-0 items-center" title={STATE_WORD[state]}>
      {RUN_MARK[state]}
      <span className="sr-only">{STATE_WORD[state]}</span>
    </span>
  )
}

/**
 * The runs, newest first, as rows under the day each was asked: the
 * person's own, those waiting for their approval, or everyone's. With
 * `action`, only that action's runs. Where its parent gives it a height, the
 * heading, tabs, and filters stay put and the rows scroll beneath them. With
 * `start` it opens on that tab; without, on what waits for the person.
 */
export function RunsPanel({ action, start }: { action?: string; start?: RunsTab }) {
  const me = useWhoAmI().data?.identity.name ?? ''
  const { runs: approvals, settled } = useApprovals()
  const decides = useCan('actions.approve')
  const { schedules: awaitingSchedules } = useScheduleApprovals()
  const { sets: awaitingSets } = useSetApprovals()
  const canApprove = decides || approvals.length > 0 || awaitingSets.length > 0
  const actions = useActions().data?.actions ?? []
  const [state, setState] = useVisit(`runs.${action ?? ''}.state`, '')
  const [only, setOnly] = useVisit(`runs.${action ?? ''}.only`, action ?? '')
  const [limit, setLimit] = useState(PAGE)
  const scoped = action ?? only
  const setsHere = scoped ? awaitingSets.filter((s) => s.actions.some((a) => a.id === scoped)) : awaitingSets
  const waiting = (scoped ? approvals.filter((r) => r.action === scoped).length : approvals.length) + setsHere.length + (scoped ? 0 : awaitingSchedules.length)
  // The panel opens on what waits for the person, once the hub has said whether anything does. From then on the tab is theirs: a run that arrives or leaves never moves it.
  const [opened, setTab] = useState<RunsTab | null>(start ?? null)
  if (opened === null && settled) setTab(waiting > 0 ? 'approvals' : 'mine')
  const tab = opened ?? 'mine'
  // A new question starts from its newest page again.
  const pick =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value)
      setLimit(PAGE)
    }
  const params = new URLSearchParams({ limit: String(limit) })
  if (scoped) params.set('action', scoped)
  // What waits for approval is decided run by run, but a change set's runs are decided with their set.
  if (tab === 'approvals') {
    params.set('state', 'awaiting')
    params.set('sets', 'apart')
  } else if (state) params.set('state', state)
  if (tab === 'mine') params.set('by', me)
  // A batch is one line among the runs, and what a schedule fired one line a schedule a day, each opened to show its own; what waits for approval is decided run by run.
  if (tab !== 'approvals') {
    params.set('group', 'origin')
    params.set('tz', Intl.DateTimeFormat().resolvedOptions().timeZone)
  }
  // No rows are asked for until the tab is known, so the person's own runs never flash before the approvals.
  const runs = useActionRuns(params, !!me && opened !== null)
  const rows = (runs.data?.runs ?? []).filter((r) => tab !== 'approvals' || decidable(r))
  const tabs: { id: RunsTab; label: ReactNode }[] = [
    { id: 'mine', label: 'Mine' },
    ...(canApprove ? [{ id: 'approvals' as const, label: <span className="flex items-center gap-1.5">Needs my approval{waiting > 0 && <span className="rounded-full bg-amber px-1.5 text-[10px] leading-4 text-ink-950">{waiting}</span>}</span> }] : []),
    { id: 'all', label: 'All' },
  ]
  const filtered = !!state || (!action && !!only)
  const none = filtered ? 'No runs match.' : tab === 'mine' ? 'You have not run anything here yet.' : tab === 'approvals' ? 'Nothing waits for your approval.' : 'No runs yet.'
  const panelId = action ? `runs-${action}` : 'runs'
  const grouped = tab !== 'approvals'
  const days = byDay(linesOf(rows, grouped ? runs.data : undefined))
  return (
    <section aria-labelledby={`${panelId}-h`} className="flex min-h-0 min-w-0 flex-col">
      <h2 id={`${panelId}-h`} className="text-lg font-semibold tracking-tight text-ink-50">
        Runs
      </h2>
      <div className="mt-2 border-b border-ink-800">
        <Tabs id={panelId} label="Which runs" tabs={tabs} value={tab} onChange={pick(setTab)} />
      </div>
      {(!action || tab !== 'approvals') && (
        <div className="mt-3 flex gap-2">
          {!action && (
            <select aria-label="Action" className={`${input} min-w-0 flex-1 text-[12px]`} value={only} onChange={(e) => pick(setOnly)(e.target.value)}>
              <option value="">Every action</option>
              {actions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
            </select>
          )}
          {tab !== 'approvals' && (
            <select aria-label="State" className={`${input} min-w-0 flex-1 text-[12px]`} value={state} onChange={(e) => pick(setState)(e.target.value)}>
              <option value="">Any state</option>
              {Object.entries(STATE_WORD).map(([s, word]) => (
                <option key={s} value={s}>
                  {word}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <TabPanel id={panelId} value={tab} className="mt-1 min-h-0 flex-1 scroll-room overflow-y-auto pb-8 [mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]">
        {tab === 'approvals' && setsHere.length > 0 && (
          <div className="mt-3">
            <h3 id={`${panelId}-sets`} className="mb-1 text-[12px] font-medium text-ink-400">Change sets</h3>
            <ul aria-labelledby={`${panelId}-sets`} className="divide-y divide-ink-800/70 border-y border-ink-800/70">
              {setsHere.map((s) => (
                <SetRunRow key={s.id} set={s} who />
              ))}
            </ul>
          </div>
        )}
        {tab === 'approvals' && !action && awaitingSchedules.length > 0 && (
          <div className="mt-3 space-y-2">
            <h3 className="text-[12px] font-medium text-ink-400">Schedules</h3>
            {awaitingSchedules.map((sc) => (
              <ScheduleCard key={sc.id} s={sc} />
            ))}
          </div>
        )}
        {days.length === 0 && !(tab === 'approvals' && ((!action && awaitingSchedules.length > 0) || setsHere.length > 0)) ? (
          <p className="py-6 text-sm text-ink-400">{runs.isLoading || opened === null ? 'Loading…' : none}</p>
        ) : (
          days.map(([d, list], i) => (
            <div key={d}>
              <h3 id={`${panelId}-day-${i}`} className="mt-4 mb-1 text-[12px] font-medium text-ink-400">{d}</h3>
              <ul aria-labelledby={`${panelId}-day-${i}`} className="divide-y divide-ink-800/70 border-y border-ink-800/70">
                {list.map((l) => (
                  <LineRow key={lineKey(l)} line={l} actions={actions} me={me} scoped={!!action} who={tab !== 'mine'} decide={tab === 'approvals'} />
                ))}
              </ul>
            </div>
          ))
        )}
        {runs.data?.more && limit < MOST && (
          <button type="button" onClick={() => setLimit(limit + PAGE)} disabled={runs.isFetching} className="mt-3 block py-1 text-[13px] font-medium text-ink-200 hover:text-ink-50 disabled:text-ink-400">
            {runs.isFetching ? 'Loading…' : 'Show older runs'}
          </button>
        )}
      </TabPanel>
    </section>
  )
}

/** One line of a list of runs: a run asked alone, a batch or a change set standing for all of its runs, or a schedule's day standing for everything it fired then. */
export type Line = { kind: 'run'; run: ActionRun; at: string } | { kind: 'batch'; batch: ActionBatchSummary; at: string } | { kind: 'set'; set: ChangeSetSummary; at: string } | { kind: 'schedule'; line: ScheduleDay; at: string }

/** The lines of a list of runs: each run, and, where the hub grouped them by origin, each batch, change set, and schedule's day. */
export function linesOf(runs: ActionRun[], grouped?: { batches?: ActionBatchSummary[]; sets?: ChangeSetSummary[]; schedules?: ScheduleDay[] }): Line[] {
  return [
    ...runs.map((run): Line => ({ kind: 'run', run, at: run.createdAt })),
    ...(grouped?.batches ?? []).map((batch): Line => ({ kind: 'batch', batch, at: batch.createdAt })),
    ...(grouped?.sets ?? []).map((set): Line => ({ kind: 'set', set, at: set.createdAt })),
    ...(grouped?.schedules ?? []).map((line): Line => ({ kind: 'schedule', line, at: line.lastAt })),
  ]
}

export const lineKey = (l: Line) => (l.kind === 'run' ? l.run.id : l.kind === 'batch' ? `b:${l.batch.id}` : l.kind === 'set' ? `s:${l.set.id}` : `d:${l.line.schedule}|${l.line.day}`)

/** One line of a list of runs as its row. `who` says who asked where the runs are not all the reader's own; `decide` puts the decision on a run's row. */
export function LineRow({ line: l, actions, me, scoped = false, who, decide = false }: { line: Line; actions: ActionView[]; me: string; scoped?: boolean; who: boolean; decide?: boolean }) {
  const of = (id: string) => actions.find((a) => a.id === id)
  if (l.kind === 'run') return <RunRow run={l.run} action={of(l.run.action)} me={me} scoped={scoped} who={who} decide={decide} />
  if (l.kind === 'batch') return <BatchRunRow batch={l.batch} action={of(l.batch.action)} who={who} />
  if (l.kind === 'set') return <SetRunRow set={l.set} who={who} />
  return <ScheduleDayRow line={l.line} action={of(l.line.action)} me={me} who={who} />
}

/** Lines under the local day each was asked, newest first. */
export function byDay(lines: Line[]): [string, Line[]][] {
  const days = new Map<string, Line[]>()
  for (const l of [...lines].sort((a, b) => b.at.localeCompare(a.at))) {
    const d = day(l.at)
    days.set(d, [...(days.get(d) ?? []), l])
  }
  return [...days]
}

/**
 * One run as a row, on one line: its state as a mark, what ran, on what, and
 * when it was asked. A second line only where there is something to know or
 * to do: why it failed, what it was sent back with, or on whom it waits. On an action's own page the row
 * leads with what it ran on. The whole row opens the run; on the approvals
 * tab it also approves or declines. Where the runs are not all the reader's
 * own, who asked is said on a hover and to a screen reader.
 */
export function RunRow({ run: r, action, me, scoped, who, decide }: { run: ActionRun; action: Action | undefined; me: string; scoped: boolean; who: boolean; decide: boolean }) {
  const cover = "after:absolute after:inset-0 after:content-['']"
  const title = action?.title ?? r.action
  const on = targetOf(r)
  const by = askWords(r, (a) => (a === me ? 'you' : a))
  const wait = waits(r, action, me)
  const more = r.state === 'failed' ? (r.summary ?? r.label) : r.state === 'returned' ? r.note : wait && who ? `${wait} · asked by ${by}` : wait
  return (
    <li title={who ? `Asked by ${by}` : undefined} className="relative px-1 py-2 hover:bg-ink-850 focus-within:bg-ink-850">
      <div className="flex items-center gap-2.5">
        <RunMark state={r.state} />
        <Link to={{ page: 'action-run', id: r.id }} className={`min-w-0 truncate text-sm font-medium text-ink-50 hover:underline ${cover}`}>
          {scoped ? (on ?? `Run ${r.id}`) : title}
        </Link>
        {!scoped && on && <span className="min-w-0 truncate text-[13px] text-ink-300">{on}</span>}
        {who && <span className="sr-only">, asked by {by}</span>}
        <time dateTime={r.createdAt} title={when(r.createdAt)} className="ml-auto shrink-0 pl-1 text-[12px] text-ink-400">
          {ago(r.createdAt)}
        </time>
      </div>
      {more && (
        <div className="mt-0.5 truncate pl-6 text-[12px] text-ink-300" title={more}>
          {more}
        </div>
      )}
      {decide && (
        <div className="relative z-10 mt-2 pl-6">
          <RowDecide run={r} what={`${named(title, r)}, asked by ${r.by}`} />
        </div>
      )}
    </li>
  )
}
