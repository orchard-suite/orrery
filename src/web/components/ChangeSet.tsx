// A change set in the web app: many runs, each with its own action, thing, and
// inputs, asked together for one decision. Its page reads as the change it
// is: the title and why it was asked, then every run grouped by action and by
// the inputs the runs share, each with what it runs on, then how each stands
// once it runs. One approval approves every run; a reject declines them all.
// An ordered set lists its runs in the order they run instead, each that never
// started naming the run before it that stopped the set (ORY-5029).
// The runs list shows a set as one line, and the start page's band offers its
// one decision.

import { Check, Ellipsis, Layers, RotateCcw, Undo2, X } from 'lucide-react'
import { useId, useState } from 'react'
import type { ChangeSetItem, ChangeSetResponse, ChangeSetSummary } from '../../shared/api.ts'
import { askWords } from '../../shared/asker.ts'
import type { ActionInputDef } from '../../shared/model.ts'
import { DECISION_WORD, groupItems, setSaid, setState, type InputGroup } from '../change-sets.ts'
import { inputShown } from '../actions.ts'
import { useActions, useChangeSet, useChangeSetControl } from '../api.ts'
import { ago, when } from '../format.ts'
import { navigate } from '../router.ts'
import { useHere } from '../trail.ts'
import { RunMark, STATE_WORD } from './ActionRun.tsx'
import { useAsker } from './Asker.tsx'
import { BatchCounts } from './BatchLine.tsx'
import { Facts, PhoneTitle } from './PageTop.tsx'
import { MenuItem, Popover } from './Popover.tsx'
import { MenuButton } from './ReportParts.tsx'
import { Button, Empty, ErrorNote, Link, Panel, SlimCard, input, useNarrow } from './ui.tsx'
import { saysWhy, WhyLine } from './WhyLine.tsx'

export function ChangeSetPage({ id }: { id: string }) {
  const set = useChangeSet(id)
  const narrow = useNarrow()
  const actions = useActions().data?.actions ?? []
  const askerOf = useAsker(set.data?.people, set.data?.machines)
  useHere(set.data?.title)
  if (set.isLoading) return <p className="py-12 text-sm text-ink-400">Loading…</p>
  if (set.error) return <div className="py-6"><ErrorNote error={set.error} /></div>
  const s = set.data
  if (!s) return <Empty>No change set {id}.</Empty>
  const defsOf = (action: string) => actions.find((a) => a.id === action)?.inputs ?? {}
  const groups = groupItems(s.items)
  const who = askerOf(s)
  const standing = s.decision === 'approved' ? (s.done ? 'ended' : 'running') : DECISION_WORD[s.decision]
  const quorum = Math.max(1, ...s.items.map((i) => i.approvalsNeeded))
  const given = [...new Set(s.items.flatMap((i) => i.approvedBy.map((g) => g.by)))]
  const why = { about: s, found: s.workFound, owed: false }
  const told = (
    <>
      <Facts>
        <span className={s.decision === 'pending' ? 'text-amber' : 'text-ink-100'}>{standing.replace(/^./, (c) => c.toUpperCase())}</span> · <span title={setSaid(s)}>{s.size.toLocaleString('en-US')} {s.size === 1 ? 'change' : 'changes'}</span>
        {s.decision === 'pending' && quorum > 1 && <span aria-live="polite">{` · ${given.length} of ${quorum} approvals${given.length ? `: ${given.join(', ')}` : ''}`}</span>}
        {s.ordered && ' · in order, each once the one before it succeeded'}
        {s.open && <span className="text-ink-100"> · still being filled by the job that opened it</span>}
        <span title={[s.agent, s.by].filter(Boolean).join(', for ')}>
          {' · '}asked by {who.said}
          {s.through && who.via !== 'app' && ` through ${s.through}`},{' '}
          <time dateTime={s.createdAt} title={when(s.createdAt)}>
            {ago(s.createdAt)}
          </time>
        </span>
        {s.retries && (
          <>
            {' · '}
            <Link to={{ page: 'action-set', id: s.retries }} className="text-ink-100 underline hover:text-ink-50">
              asks again for what failed of an earlier set
            </Link>
          </>
        )}
      </Facts>
      {s.note && (
        <Facts lines={2}>
          <span className="text-ink-400">Why</span> <span className="text-ink-100">{s.note}</span>
        </Facts>
      )}
      {s.decision === 'pending' && !s.canDecide && <Facts>It waits for someone who may approve every change of it.{s.canWithdraw ? '' : ' You may read it, not decide it.'}</Facts>}
      {s.decision !== 'pending' && <Decided set={s} />}
    </>
  )
  return (
    <div className="space-y-6 py-6 max-md:pt-4">
      {narrow ? (
        <>
          <PhoneTitle title={s.title} up={{ page: 'desk' }} />
          <div className="space-y-3">
            <div className="space-y-1">{told}</div>
            <Decide set={s} />
          </div>
        </>
      ) : (
        <div className="flex items-start gap-4">
          <Layers aria-hidden className="mt-1 size-7 shrink-0 text-ink-300" />
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="page-title">{s.title}</h1>
            {told}
          </div>
          <Decide set={s} />
        </div>
      )}
      {saysWhy(why) && (
        <SlimCard>
          <WhyLine {...why} />
        </SlimCard>
      )}
      {s.decision === 'approved' && (
        <div className="flex flex-wrap items-center gap-3">
          <BatchCounts batch={s} />
          {s.canRetry && <Retry set={s} />}
        </div>
      )}
      {s.ordered ? (
        <InOrder items={s.items} />
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <section key={g.action} aria-labelledby={`set-${g.action}`}>
              <h2 id={`set-${g.action}`} className="flex items-baseline gap-2 text-base font-semibold text-ink-50">
                <Link to={{ page: 'actions', id: g.action }} className="hover:underline">
                  {g.actionTitle}
                </Link>
                <span className="text-[13px] font-normal text-ink-400">
                  {g.runs.toLocaleString('en-US')} {g.runs === 1 ? 'change' : 'changes'}
                </span>
              </h2>
              <div className="mt-2 space-y-3">
                {g.groups.map((ig) => (
                  <Group key={ig.key} group={ig} defs={defsOf(g.action)} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

/** Every run of an ordered set in the order it runs: what it runs, on what, and how it stands. */
function InOrder({ items }: { items: ChangeSetItem[] }) {
  const placeOf = new Map(items.map((i) => [i.run, i.index + 1]))
  return (
    <Panel>
      <ol className="divide-y divide-ink-800/70">
        {items.map((i) => (
          <li key={i.run} className="flex items-center gap-2.5 px-4 py-2 text-[13px]">
            <span className="w-6 shrink-0 text-right font-mono text-[12px] text-ink-400">{i.index + 1}</span>
            <RunMark state={i.state} />
            <Link to={{ page: 'actions', id: i.action }} className="shrink-0 text-ink-100 hover:underline">
              {i.actionTitle}
            </Link>
            {i.entity ? (
              <Link to={{ page: 'entity', ...i.entity }} className="min-w-0 truncate text-ink-50 hover:underline">
                {i.entityTitle ?? i.entity.key}
              </Link>
            ) : (
              <span className="text-ink-200">Runs on nothing</span>
            )}
            <span className="min-w-0 flex-1 truncate text-[12px] text-ink-400" title={i.summary ?? undefined}>
              {i.stoppedBy ? `Never started: change ${placeOf.get(i.stoppedBy) ?? '?'} did not succeed` : i.state === 'failed' || i.state === 'succeeded' ? (i.summary ?? STATE_WORD[i.state]) : STATE_WORD[i.state]}
              {i.attempt > 1 ? ` · try ${i.attempt}` : ''}
            </span>
            <Link to={{ page: 'action-run', id: i.run }} className="shrink-0 text-[12px] text-ink-200 underline hover:text-ink-50">
              Open the run
            </Link>
          </li>
        ))}
      </ol>
    </Panel>
  )
}

/** The runs of one action that share their inputs: the inputs once, then each run with what it runs on and how it stands. */
function Group({ group, defs }: { group: InputGroup; defs: Record<string, ActionInputDef> }) {
  const said = Object.entries(group.inputs).flatMap(([name, value]) => {
    const text = inputShown(defs[name], value)
    if (!text) return []
    const titled = typeof value === 'string' && group.titles[value] ? group.titles[value] : Array.isArray(value) && value.every((v) => typeof v === 'string' && group.titles[v]) ? value.map((v) => group.titles[v as string]).join(', ') : null
    return [{ name: defs[name]?.title ?? name, text: titled ?? text }]
  })
  return (
    <Panel>
      {said.length > 0 && (
        <dl className="flex flex-wrap gap-x-5 gap-y-1 border-b border-ink-800 px-4 py-2 text-[13px]">
          {said.map((s) => (
            <div key={s.name} className="flex min-w-0 gap-1.5">
              <dt className="text-ink-400">{s.name}</dt>
              <dd className="min-w-0 break-words text-ink-100">{s.text}</dd>
            </div>
          ))}
        </dl>
      )}
      <ul className="divide-y divide-ink-800/70">
        {group.items.map((i) => (
          <li key={i.run} className="flex items-center gap-2.5 px-4 py-2 text-[13px]">
            <RunMark state={i.state} />
            {i.entity ? (
              <Link to={{ page: 'entity', ...i.entity }} className="min-w-0 truncate text-ink-50 hover:underline">
                {i.entityTitle ?? i.entity.key}
              </Link>
            ) : (
              <span className="text-ink-200">Runs on nothing</span>
            )}
            <span className="min-w-0 flex-1 truncate text-[12px] text-ink-400" title={i.summary ?? undefined}>
              {i.state === 'failed' || i.state === 'succeeded' ? (i.summary ?? STATE_WORD[i.state]) : STATE_WORD[i.state]}
              {i.attempt > 1 ? ` · try ${i.attempt}` : ''}
            </span>
            <Link to={{ page: 'action-run', id: i.run }} className="shrink-0 text-[12px] text-ink-200 underline hover:text-ink-50">
              Open the run
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/**
 * What a person may do with a set, beside its title: approve every run, or
 * reject them all, each with room for a note; and under More, withdraw it.
 */
function Decide({ set }: { set: ChangeSetResponse }) {
  const control = useChangeSetControl(set.id)
  const [asking, setAsking] = useState<{ anchor: HTMLElement; approve: boolean } | null>(null)
  const [note, setNote] = useState('')
  const noteId = useId()
  const pending = set.decision === 'pending'
  const waiting = set.counts.awaiting ?? 0
  const busy = control.approve.isPending || control.reject.isPending || control.withdraw.isPending
  const act = (approve: boolean) => (
    <>
      {approve ? <Check aria-hidden className="size-3.5" /> : <X aria-hidden className="size-3.5" />}
      {approve ? `Approve all ${waiting.toLocaleString('en-US')}` : 'Reject'}
    </>
  )
  return (
    <div className="shrink-0 space-y-2">
      <div className="flex gap-2 md:justify-end">
        {pending &&
          set.canDecide &&
          [true, false].map((approve) => (
            <Button key={String(approve)} kind={approve ? 'solid' : 'danger'} opens="dialog" disabled={busy} onClick={(e) => setAsking({ anchor: e.currentTarget, approve })}>
              {act(approve)}
            </Button>
          ))}
        <MenuButton
          label="More for this change set"
          className="btn btn-ghost"
          items={(close) => (
            <>
              <MenuItem onClick={() => (void navigator.clipboard.writeText(set.id), close())}>Copy its id, {set.id}</MenuItem>
              {pending && set.canWithdraw && (
                <MenuItem disabled={busy} onClick={() => (control.withdraw.mutate(), close())}>
                  <Undo2 aria-hidden className="size-3.5" /> Withdraw it
                </MenuItem>
              )}
            </>
          )}
        >
          <Ellipsis aria-hidden className="size-4" />
        </MenuButton>
      </div>
      {asking && (
        <Popover anchor={asking.anchor} width={360} label={asking.approve ? 'Approve the change set' : 'Reject the change set'} unsaved={!!note.trim()} onClose={() => setAsking(null)} className="max-w-sm space-y-3 p-4">
          <p className="text-sm text-ink-100">
            {asking.approve ? `One approval approves all ${waiting.toLocaleString('en-US')} of its changes, each as if you approved it alone.` : 'Reject turns down every change of it.'}
          </p>
          <label htmlFor={noteId} className="block text-[12px] text-ink-300">
            A note on your decision, for whoever asked
          </label>
          <textarea id={noteId} autoFocus className={`${input} w-full`} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button kind={asking.approve ? 'solid' : 'danger'} disabled={busy} onClick={() => ((asking.approve ? control.approve : control.reject).mutate(note.trim() || undefined), setAsking(null))}>
            {act(asking.approve)}
          </Button>
        </Popover>
      )}
      {[control.approve.error, control.reject.error, control.withdraw.error].map((e, i) => (e ? <ErrorNote key={i} error={e} /> : null))}
    </div>
  )
}

/** How a set that no longer waits was decided, by whom, and what they said. */
function Decided({ set }: { set: ChangeSetSummary }) {
  if (!set.decidedBy) return null
  return (
    <p className="text-sm text-ink-300">
      {DECISION_WORD[set.decision].replace(/^./, (c) => c.toUpperCase())} by <span className="text-ink-100">{set.decidedBy}</span>{' '}
      {set.decidedAt && (
        <time dateTime={set.decidedAt} title={when(set.decidedAt)}>
          {ago(set.decidedAt)}
        </time>
      )}
      {set.decisionNote ? `: ${set.decisionNote}` : ''}
    </p>
  )
}

/** Asks again for every change of the set that failed, as a new set for approval, and opens it. */
function Retry({ set }: { set: ChangeSetSummary }) {
  const control = useChangeSetControl(set.id)
  const failed = set.counts.failed ?? 0
  return (
    <span className="flex flex-col items-start gap-1">
      <Button kind="solid" disabled={control.retry.isPending} onClick={() => control.retry.mutate(undefined, { onSuccess: (next) => navigate({ page: 'action-set', id: next.id }) })}>
        <span className="flex items-center gap-1.5">
          <RotateCcw className="size-3.5" /> Ask again for the {failed.toLocaleString('en-US')} failed
        </span>
      </Button>
      {!!control.retry.error && <ErrorNote error={control.retry.error} />}
    </span>
  )
}

/** A change set as one row of the runs list: what it is called, what it changes, and how its runs stand. */
export function SetRunRow({ set, who }: { set: ChangeSetSummary; who: boolean }) {
  const cover = "after:absolute after:inset-0 after:content-['']"
  return (
    <li title={who ? `Asked by ${askWords(set)}` : undefined} className="relative px-1 py-2 hover:bg-ink-850 focus-within:bg-ink-850">
      <div className="flex items-center gap-2.5">
        <RunMark state={setState(set)} />
        <Link to={{ page: 'action-set', id: set.id }} className={`min-w-0 truncate text-sm font-medium text-ink-50 hover:underline ${cover}`}>
          {set.title}
        </Link>
        <span className="shrink-0 rounded-sm border border-ink-700 px-1 text-[11px] text-ink-300">change set of {set.size.toLocaleString('en-US')}</span>
        {who && <span className="sr-only">, asked by {askWords(set)}</span>}
        <time dateTime={set.createdAt} title={when(set.createdAt)} className="ml-auto shrink-0 pl-1 text-[12px] text-ink-400">
          {ago(set.createdAt)}
        </time>
      </div>
      <div className="mt-0.5 space-y-0.5 pl-6">
        <p className="truncate text-[12px] text-ink-300">{setSaid(set)}</p>
        {set.decision === 'approved' ? <BatchCounts batch={set} /> : <p className="text-[12px] text-ink-400">{DECISION_WORD[set.decision]}</p>}
      </div>
    </li>
  )
}

/** Approve all and Reject for a set where it waits, such as the start page's band; `what` names it to a screen reader. */
export function SetDecide({ set, what }: { set: ChangeSetSummary; what: string }) {
  const control = useChangeSetControl(set.id)
  const busy = control.approve.isPending || control.reject.isPending
  const error = control.approve.error ?? control.reject.error
  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex gap-1.5">
        <Button kind="solid" onClick={() => control.approve.mutate(undefined)} disabled={busy}>
          Approve all {set.size.toLocaleString('en-US')}
          <span className="sr-only"> of {what}</span>
        </Button>
        <Button
          kind="danger"
          onClick={() => {
            const why = prompt('Why reject it? Whoever asked reads this.')
            if (why !== null) control.reject.mutate(why || undefined)
          }}
          disabled={busy}
        >
          Reject<span className="sr-only"> {what}</span>
        </Button>
      </div>
      {error && (
        <span role="alert" className="whitespace-normal text-[12px] text-red">
          {error.message}
        </span>
      )}
    </div>
  )
}
