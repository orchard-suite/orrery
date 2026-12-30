// What is under way on the desk, a row a line: the run that waited for a word
// keeps its look once it has one, and how far it is stands where the buttons
// were. Many runs asked as one count what ended in the same place.

import { Check, CircleDot, Clock } from 'lucide-react'
import type { ReactNode } from 'react'
import { plannedInput } from '../../shared/input-kinds.ts'
import { ACTION_ICON, addressKey, type ActionRun, type ActionView, type PersonShown } from '../../shared/model.ts'
import { iconOf, targetOf } from '../actions.ts'
import { useBlueprintName, useBlueprints } from '../api.ts'
import { setSaid } from '../change-sets.ts'
import { progressOf, tallyOf } from '../desk.ts'
import { age, when } from '../format.ts'
import { Icon } from '../icons.tsx'
import type { Route } from '../../shared/routes.ts'
import { STATE_WORD, type Line } from './ActionRun.tsx'
import { BAR, batchAsked, batchSize } from './BatchLine.tsx'
import { AskerMark } from './Face.tsx'
import { PlanCounts, WhereChip } from './Planned.tsx'
import { Link } from './ui.tsx'

export interface Asker {
  name: string
  face: string | null
  logo: string | null
}

/** Whoever asked, as a row draws them: their name, or their address, and their own picture, or a machine's logo. The icon every person has says nothing of this one, so then it is null and their initial stands. */
export function useAsker(people: Record<string, PersonShown>, machines: Record<string, string>): (by: string) => Asker {
  const kinds = useBlueprints().data?.blueprints ?? []
  return (by) => {
    const person = people[addressKey(by)]
    return { name: person?.title ?? by, face: person && person.icon !== kinds.find((b) => b.id === person.blueprint)?.icon ? person.icon : null, logo: person ? null : (machines[addressKey(by)] ?? null) }
  }
}

/** One line of what is under way. `now` moves while anything is, so the times keep counting. */
export function UnderWayRow({ line: l, actions, people, machines, now }: { line: Line; actions: ActionView[]; people: Record<string, PersonShown>; machines: Record<string, string>; now: number }) {
  const name = useBlueprintName()
  const askerOf = useAsker(people, machines)
  const of = (id: string) => actions.find((a) => a.id === id)
  const icon = (id: string | undefined) => {
    const a = id === undefined ? undefined : of(id)
    return a ? iconOf(a) : ACTION_ICON
  }
  if (l.kind === 'run') {
    const r = l.run
    const action = of(r.action)
    const title = action?.title ?? r.action
    const on = targetOf(r)
    const planning = plannedInput(action?.inputs)
    const sentence = planning ? r.inputs[planning] : undefined
    return (
      <Row
        icon={icon(r.action)}
        to={{ page: 'action-run', id: r.id }}
        title={on ?? title}
        where={<WhereChip where={r.plan?.where} small />}
        under={[on ? title : null, r.why]}
        counts={r.plan && <PlanCounts plan={r.plan} said={typeof sentence === 'string' ? sentence : undefined} />}
        by={{ ...askerOf(r.by), address: r.by, word: 'Asked', through: r.agent }}
        at={r.createdAt}
        far={<Far run={r} usual={action?.stats?.usualSeconds} now={now} />}
      />
    )
  }
  if (l.kind === 'batch') {
    const b = l.batch
    const size = batchSize(b)
    return (
      <Row
        icon={icon(b.action)}
        to={{ page: 'action-batch', id: b.id }}
        title={of(b.action)?.title ?? b.action}
        under={[`${size.toLocaleString('en-US')} ${name(b.blueprint)}${size === 1 ? '' : 's'}`, batchAsked(b)]}
        by={{ ...askerOf(b.by), address: b.by, word: 'Asked' }}
        at={b.createdAt}
        far={<Tally counts={b.counts} at={b.createdAt} now={now} />}
      />
    )
  }
  if (l.kind === 'set') {
    const s = l.set
    return (
      <Row
        icon={icon(s.actions.length === 1 ? s.actions[0]!.id : undefined)}
        to={{ page: 'action-set', id: s.id }}
        title={s.title}
        under={[setSaid(s)]}
        by={{ ...askerOf(s.by), address: s.by, word: 'Asked' }}
        at={s.createdAt}
        far={<Tally counts={s.counts} at={s.decidedAt ?? s.createdAt} now={now} />}
      />
    )
  }
  const d = l.line
  const action = of(d.action)?.title ?? d.action
  return (
    <Row
      icon={icon(d.action)}
      to={d.title ? { page: 'action-schedules', id: d.schedule } : null}
      title={d.title ?? action}
      under={[d.title && d.title !== action ? action : null, d.targetTitle, d.when ?? 'a removed schedule']}
      by={{ ...askerOf(d.owner), address: d.owner, word: 'Scheduled' }}
      at={d.lastAt}
      far={<Tally counts={d.counts} at={d.lastAt} now={now} />}
    />
  )
}

/** The row every line of what is under way is drawn as. It folds by the width of its list, as the row that waits does: what it changes goes under its name, then how far it is under both. */
function Row({ icon, to, title, where, under, counts, by, at, far }: { icon: string; to: Route | null; title: string; where?: ReactNode; under: (string | null | undefined)[]; counts?: ReactNode; by: Asker & { address: string; word: string; through?: string | null }; at: string; far: ReactNode }) {
  const second = under.filter(Boolean).join(' · ')
  const said = `${by.word} by ${by.name}${by.name === by.address ? '' : ` (${by.address})`}${by.through ? `, through ${by.through}` : ''}, ${when(at)}`
  const named = 'min-w-0 truncate text-sm font-semibold text-ink-50 @max-[561px]:[overflow-wrap:anywhere] @max-[561px]:whitespace-normal'
  return (
    <li className="relative grid grid-cols-[24px_minmax(0,1fr)_auto_22px_210px] items-center gap-x-3 py-2 focus-within:bg-ink-850 hover:bg-ink-850 @max-[861px]:grid-cols-[24px_minmax(0,1fr)_22px_190px] @max-[861px]:gap-y-[7px] @max-[561px]:grid-cols-[24px_minmax(0,1fr)_22px]">
      <span aria-hidden className="grid size-6 place-items-center text-ink-300 @max-[861px]:mt-1 @max-[861px]:self-start">
        <Icon name={icon} className="size-6" />
      </span>
      <div className={`min-w-0 ${counts ? '@max-[561px]:col-span-2' : ''}`}>
        <div className="flex min-w-0 items-center gap-x-2 gap-y-0.5 @max-[561px]:flex-wrap">
          {to ? (
            <Link to={to} className={`${named} after:absolute after:inset-0 after:content-[''] hover:underline`}>
              {title}
            </Link>
          ) : (
            <span className={named}>{title}</span>
          )}
          {where}
        </div>
        {second && (
          <p className="truncate text-[12px] text-ink-400 @max-[561px]:whitespace-normal" title={second}>
            {second}
          </p>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-1.5 @max-[861px]:col-start-2 @max-[861px]:row-start-2 @max-[861px]:justify-start @max-[861px]:empty:hidden">{counts}</div>
      <span title={said} className={`relative z-10 @max-[861px]:col-start-3 @max-[861px]:row-start-1 ${counts ? '@max-[861px]:row-span-2 @max-[561px]:row-span-1 @max-[561px]:row-start-2' : ''}`}>
        <AskerMark name={by.name} face={by.face} logo={by.logo} />
        <span className="sr-only">{said}</span>
      </span>
      <div className={`min-w-0 @max-[861px]:col-start-4 @max-[861px]:row-start-1 @max-[561px]:col-span-2 @max-[561px]:col-start-2 ${counts ? '@max-[861px]:row-span-2 @max-[561px]:row-span-1 @max-[561px]:row-start-3' : '@max-[561px]:row-start-2'}`}>{far}</div>
    </li>
  )
}

/** The step a run is on, how long it has run, and a bar of that time against the usual. No bar where the hub does not know the usual, so nothing is guessed. */
function Far({ run, usual, now }: { run: ActionRun; usual: number | null | undefined; now: number }) {
  const p = progressOf(run, usual, now)
  return (
    <Gauge
      said={p.said}
      mark={p.waits ? <Clock className="size-3.5" /> : p.icon ? <Icon name={p.icon} className="size-3.5" /> : <CircleDot className="size-3.5 text-orbit" />}
      word={p.word}
      time={p.time}
      loud={p.long}
      parts={p.share === null ? null : [{ key: 'time', share: p.share, className: p.long ? 'bg-amber' : 'bg-orbit' }]}
    />
  )
}

/** How many runs asked as one have ended, of how many, with a bar that counts them. */
function Tally({ counts, at, now }: { counts: Parameters<typeof tallyOf>[0]; at: string; now: number }) {
  const t = tallyOf(counts)
  const done = `${t.ended.toLocaleString('en-US')} of ${t.total.toLocaleString('en-US')} done`
  const each = Object.entries(counts).map(([s, n]) => `${n.toLocaleString('en-US')} ${STATE_WORD[s as keyof typeof STATE_WORD]}`)
  return (
    <Gauge
      said={`${done}: ${each.join(', ')}`}
      mark={<Check className="size-3.5" />}
      word={done}
      time={t.failed ? `${t.failed.toLocaleString('en-US')} failed` : age(at, now)}
      parts={t.parts.map((p) => ({ key: p.state, share: p.share, className: BAR[p.state] }))}
    />
  )
}

/** A word, a time, and a bar, read aloud as the one sentence that holds them. */
function Gauge({ said, mark, word, time, loud = false, parts }: { said: string; mark: ReactNode; word: string; time: string; loud?: boolean; parts: { key: string; share: number; className: string }[] | null }) {
  return (
    <div title={said}>
      <span className="sr-only">{said}</span>
      <div aria-hidden className="flex items-center gap-1.5 text-[12px] whitespace-nowrap text-ink-400">
        <span className="shrink-0">{mark}</span>
        <span className="min-w-0 truncate text-[13px] font-semibold text-ink-100">{word}</span>
        <span className={`ml-auto shrink-0 tabular-nums ${loud ? 'font-semibold text-amber' : ''}`}>{time}</span>
      </div>
      {parts && (
        <div aria-hidden className="mt-1.5 flex h-[5px] overflow-hidden rounded-full bg-ink-700">
          {parts.map((p) => (
            <span key={p.key} className={p.className} style={{ width: `${p.share * 100}%` }} />
          ))}
        </div>
      )}
    </div>
  )
}
