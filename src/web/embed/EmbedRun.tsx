// A run as it stands, for the card that asked for it: who it waits for, the
// one thing the reader can do about it, and what it gave back. Its steps, its
// log, and any change that must be read before a yes are on its own page.

import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { approverInputs } from '../../shared/asked.ts'
import { changeInput, plannedInput } from '../../shared/input-kinds.ts'
import { editsList } from '../../shared/list-change.ts'
import { isFinished, revealsAnswer, secretAnswer, type Action, type ActionRun } from '../../shared/model.ts'
import { outputsOf, targetOf } from '../actions.ts'
import { useActionRun, useActions, useDecideRun, useViewingAs, useWhoAmI } from '../api.ts'
import { SecretRow, ToldAnswer } from '../components/ActionRun.tsx'
import { Button, ErrorNote, External } from '../components/ui.tsx'
import { when } from '../format.ts'
import { onTold, secretRows, toldOf, waitingFor } from '../told.ts'
import type { Bridge } from './bridge.ts'

/** A run's state at the head of a card. */
export function standingWord(run: Pick<ActionRun, 'state' | 'canStart' | 'readyAt' | 'startAt' | 'retryAt'>): string {
  switch (run.state) {
    case 'awaiting':
      return 'Waiting for approval'
    case 'queued':
      return run.readyAt || run.canStart ? 'Ready to start' : run.startAt && run.retryAt ? `Starts ${when(run.retryAt)}` : 'Starting'
    case 'running':
      return 'Running'
    case 'succeeded':
      return 'Done'
    case 'failed':
      return 'Failed'
    case 'declined':
      return 'Declined'
    case 'cancelled':
      return 'Withdrawn'
    case 'returned':
      return 'Sent back'
    default:
      return 'Nobody knows how it ended'
  }
}

const COUNTS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

/** Who can say yes to a run that waits, in a few words. */
export function whoCan(run: Pick<ActionRun, 'heldFor' | 'askerDecides' | 'approvers'>, action: Pick<Action, 'approvers'> | undefined, own: boolean): string {
  const named = run.approvers?.length ? run.approvers : (action?.approvers ?? [])
  if (named.length) {
    // A grant with no path names people themselves; one that follows a relation names whoever is at its end.
    if (named.some((g) => g.path)) return 'Anyone in the groups it names'
    const people = new Set(named.flatMap((g) => g.values)).size
    return people === 1 ? 'The one person it names' : `Any one of the ${COUNTS[people] ?? people} people named`
  }
  if (run.heldFor === 'self') return own ? 'You' : 'The person who asked'
  return own && run.askerDecides ? 'You, or anyone else who approves these' : 'Someone else who approves these'
}

/** Whether a yes needs more than this card shows: a change to read, something to fill in, or a set decided as one. */
export function readFirst(run: Pick<ActionRun, 'changeSet' | 'routed'>, action: Pick<Action, 'inputs'> | undefined): boolean {
  if (!action || run.changeSet || run.routed) return true
  return !!changeInput(action.inputs) || !!plannedInput(action.inputs) || approverInputs(action.inputs).length > 0 || Object.values(action.inputs).some(editsList)
}

function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-[10px] gap-y-[2px]">
      <dt className="w-[130px] text-[13px] text-ink-300">{name}</dt>
      <dd className="min-w-0 flex-1 break-words whitespace-pre-wrap text-ink-100">{children}</dd>
    </div>
  )
}

const Note = ({ children }: { children: ReactNode }) => <p className="text-[12px] text-ink-400">{children}</p>

export function EmbedRun({ id, bridge }: { id: string; bridge: Bridge }) {
  const run = useActionRun(id)
  const actions = useActions()
  const me = useWhoAmI()
  const viewing = useViewingAs()
  const decide = useDecideRun(id, run.data?.statementDigest)
  const told = useSyncExternalStore(onTold, () => toldOf(id), () => undefined)
  const waiting = useSyncExternalStore(onTold, () => waitingFor(id), () => undefined)
  const r = run.data
  const action = actions.data?.actions.find((a) => a.id === r?.action)
  const standing = r && actions.data ? JSON.stringify({ run: r.id, state: r.state, word: standingWord(r), over: isFinished(r.state), title: action?.title ?? r.action, on: targetOf(r) }) : null
  const gone = !!run.error || (!run.isLoading && !r)
  useEffect(() => {
    if (standing) bridge.say({ type: 'run', ...(JSON.parse(standing) as Omit<Extract<Parameters<Bridge['say']>[0], { type: 'run' }>, 'type'>) })
  }, [standing, bridge])
  useEffect(() => {
    if (gone) bridge.say({ type: 'missing', why: 'This run is gone from Orrery, or you may no longer see it.' })
  }, [gone, bridge])
  if (!r || !actions.data) return null
  const own = me.data?.identity.name === r.by
  const page = `${location.origin}/actions/runs/${encodeURIComponent(r.id)}`
  const mayDecide = !!r.canDecide && !viewing
  const reads = readFirst(r, action)
  const busy = decide.approve.isPending || decide.start.isPending || decide.withdraw.isPending
  const secret = action ? secretAnswer(action) : null
  const outputs = outputsOf(r)
  const asPerson = action?.backend.type === 'webhook' && !!action.backend.onBehalf
  // How a webhook that worked answered is the log's to say: the card shows what came of it.
  const summary = r.state === 'succeeded' && action?.backend.type === 'webhook' ? null : r.summary
  const withdraws = own && !viewing && !r.changeSet && (r.state === 'awaiting' || r.state === 'queued')
  return (
    <div className="flex flex-col gap-3 text-sm">
      {r.state === 'awaiting' && (
        <dl className="space-y-1.5">
          <Line name="Who can approve">{whoCan(r, action, own)}</Line>
          {asPerson && <Line name="Runs as">{own ? 'You' : r.by}</Line>}
          {r.startAt && <Line name="Starts">{when(r.startAt)}</Line>}
        </dl>
      )}
      {r.state === 'queued' && r.canStart && <p className="text-ink-200">It runs as you, so you start it.{secret ? ' What it gives back shows here, to you alone.' : ''}</p>}
      {waiting && <p role="status" className="text-ink-200">{waiting.lost ? 'The connection dropped before the answer came, so it is gone.' : `${waiting.step?.message ?? 'Waiting for the answer.'} Keep this page open: it comes here once.`}</p>}
      {told &&
        (told.secret ? (
          <>
            <dl className="space-y-1.5">
              {secretRows(told.answer, told.secret).map((row, i) => (
                <SecretRow key={i} row={row} beside />
              ))}
            </dl>
            <Note>Only you can see this. Sprout cannot. It is gone when you leave.</Note>
          </>
        ) : (
          <ToldAnswer told={told} />
        ))}
      {r.state === 'succeeded' && !told && !waiting && action && revealsAnswer(action) && <p className="text-ink-300">What it gave back was shown once, and it is gone.</p>}
      {outputs.length > 0 && (
        <dl className="space-y-1.5">
          {outputs.map(([name, value]) => (
            <Line key={name} name={name}>
              {value}
            </Line>
          ))}
        </dl>
      )}
      {summary && <p className="whitespace-pre-line text-ink-200">{r.summary}</p>}
      {r.note && ['declined', 'returned'].includes(r.state) && <p className="whitespace-pre-wrap text-ink-200">{r.note}</p>}
      <ErrorNote error={decide.approve.error ?? decide.start.error ?? decide.withdraw.error} />
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {mayDecide && !reads && (
          <Button kind="solid" onClick={() => decide.approve.mutate(undefined)} disabled={busy}>
            Approve
          </Button>
        )}
        {mayDecide && reads && (
          <External href={page} className="btn btn-solid">
            Read it in Orrery
          </External>
        )}
        {r.canStart && !viewing && (
          <Button kind="solid" onClick={() => decide.start.mutate()} disabled={busy}>
            Start it
          </Button>
        )}
        {withdraws && (
          <Button onClick={() => decide.withdraw.mutate()} disabled={busy}>
            Withdraw
          </Button>
        )}
        {['failed', 'unknown', 'returned'].includes(r.state) && (
          <External href={page} className="btn btn-ghost">
            See what happened
          </External>
        )}
      </div>
    </div>
  )
}
