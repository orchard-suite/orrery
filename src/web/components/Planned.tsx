// A plan a run was asked with, drawn: the sentence that says it, a bar of how
// it splits, and its changes in groups, riskiest first, one sentence each with
// the things it touches as pictures. A change folds open to the backend's own
// text of it. Folded, the plan is a chip a kind of change. Each act is a sign
// and a word, never its colour alone.

import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { behind, PLANNED_HEADING, plannedCounts, plannedGroups, plannedText, plannedWho, underTitle, type PartHow, type Planned, type PlannedAct, type PlannedEdit, type PlannedGroup, type PlannedItem, type PlannedShort, type PlannedThing, type PlannedWhere } from '../../shared/planned.ts'
import { parseEntityId } from '../../shared/model.ts'
import { holdsDiff } from '../diff.ts'
import { Icon } from '../icons.tsx'
import { DiffView } from './Diff.tsx'
import { Link } from './ui.tsx'

/** Each act as a sign, a word, and its token colours: the text, the fill, a tinted ground, and a border. Whole class names, so the stylesheet keeps each one. */
export const ACT: Record<PlannedAct, { sign: string; word: string; text: string; fill: string; ground: string; edge: string }> = {
  remove: { sign: '−', word: 'remove', text: 'text-red', fill: 'bg-red', ground: 'bg-red/12 border-red/35', edge: 'border-red' },
  replace: { sign: '±', word: 'replace', text: 'text-amber', fill: 'bg-amber', ground: 'bg-amber/12 border-amber/35', edge: 'border-amber' },
  change: { sign: '~', word: 'change', text: 'text-orbit', fill: 'bg-orbit', ground: 'bg-orbit/12 border-orbit/35', edge: 'border-orbit' },
  add: { sign: '+', word: 'add', text: 'text-green', fill: 'bg-green', ground: 'bg-green/12 border-green/35', edge: 'border-green' },
  import: { sign: '⇣', word: 'take in', text: 'text-ink-200', fill: 'bg-ink-400', ground: 'bg-ink-800 border-ink-600', edge: 'border-ink-400' },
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

/** Each group as a row's chip says it: the act that lends its sign and colours, and its word. */
const GROUP_CHIP: Record<PlannedGroup, { act: PlannedAct; word: string }> = {
  removed: { act: 'remove', word: 'destroyed' },
  replaced: { act: 'replace', word: 'replaced' },
  lost: { act: 'remove', word: 'access' },
  given: { act: 'add', word: 'access' },
  changed: { act: 'change', word: 'changed' },
  made: { act: 'add', word: 'created' },
  taken: { act: 'import', word: 'taken in' },
}

/** What a run in a list will do, a worded chip a group, riskiest first, access apart from the rest: "−2 destroyed", "+45 access". `said` is the plan's sentence, read in their place. */
export function PlanCounts({ plan, said }: { plan: PlannedShort; said?: string }) {
  if (!plan.counts.length) return <span className="text-[12px] text-ink-400">Changes nothing</span>
  return (
    <>
      {said && <span className="sr-only">{said}</span>}
      {plan.counts.map(([g, n]) => {
        const { act, word } = GROUP_CHIP[g]
        return (
          <span key={g} aria-hidden={said ? true : undefined} className={`rounded-md border px-1.5 py-px text-[12px] font-medium whitespace-nowrap tabular-nums ${ACT[act].ground} ${ACT[act].text}`}>
            {ACT[act].sign}
            {n.toLocaleString('en-US')} {word}
          </span>
        )
      })}
    </>
  )
}

/** Where the plan lands, as a chip: a place people use is marked, never by colour alone. */
export function WhereChip({ where: w, small }: { where: PlannedWhere | undefined; /** In a list's row, beside a title. */ small?: boolean }) {
  if (!w) return null
  return (
    <span className={`inline-flex items-center rounded-full border text-[12px] font-semibold ${small ? 'shrink-0 gap-1 px-2 leading-4' : 'gap-1.5 px-2.5 py-px'} ${w.live ? 'border-amber/45 text-amber' : 'border-ink-600 text-ink-300'}`} title={w.live ? 'People use what this changes' : undefined}>
      {w.live && (
        <span aria-hidden className={small ? 'text-[13px] leading-none' : ''}>
          ◆
        </span>
      )}
      {w.name}
      {w.live && <span className="sr-only">, in use</span>}
    </span>
  )
}

/** The sentence that says the plan, as the page's heading, and why it was asked for. A plan all about one person or thing shows its id under it. */
export function PlannedHeadline({ planned, as: Tag = 'p' }: { planned: Planned; as?: 'h1' | 'p' }) {
  const who = plannedWho(planned)
  const under = who && underTitle(who)
  return (
    <div>
      <Tag className="font-serif text-[24px] leading-tight font-normal text-ink-50 md:text-[30px]">{plannedText(planned)}</Tag>
      {under && <p className="mt-1 font-mono text-[12px] leading-normal wrap-anywhere text-ink-400">{under}</p>}
      {planned.why && <p className="mt-2 max-w-3xl text-[14px] wrap-anywhere text-ink-200 md:text-[15px]">Why: {planned.why}</p>}
    </div>
  )
}

/** How the plan splits, as a bar and its key: a sign, a count, and a word each. One change splits into nothing, so it has none. */
export function PlannedBar({ planned }: { planned: Planned }) {
  const counts = plannedCounts(planned)
  if (planned.items.length < 2) return null
  return (
    <div className="max-w-[420px] space-y-1.5">
      <div aria-hidden className="flex h-2 gap-[3px] overflow-hidden rounded-full">
        {counts.map(([act, n]) => (
          <span key={act} className={ACT[act].fill} style={{ flexGrow: n, flexBasis: 0, minWidth: '0.5rem' }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3.5 text-[12px] text-ink-300">
        {counts.map(([act, n]) => (
          <span key={act}>
            <span aria-hidden>{ACT[act].sign}</span> {n.toLocaleString('en-US')} {ACT[act].word}
          </span>
        ))}
      </div>
    </div>
  )
}

/** How many lines a group shows before the reader asks for the rest: a plan of hundreds stays light. */
const FIRST = 25

/** The plan's changes in their groups, riskiest first, then the edits that bring them about. */
export function PlannedGroups({ planned }: { planned: Planned }) {
  return (
    <div className="space-y-5">
      {plannedGroups(planned).map(([g, items]) => (
        <Group key={g} group={g} items={items} />
      ))}
      {planned.edits && <Behind edits={planned.edits} />}
    </div>
  )
}

/** The edits that bring a plan about: its cause, apart from what it changes and never counted with it. Each folds open to its own text. */
function Behind({ edits }: { edits: PlannedEdit[] }) {
  return (
    <section aria-labelledby="planned-behind">
      <h2 id="planned-behind" className="mb-2 text-[13px] font-medium text-ink-300">
        {behind(edits.length)}
      </h2>
      <ul className="divide-y divide-ink-800 overflow-hidden rounded-xl border border-ink-800 bg-ink-900">
        {edits.map((e, i) => {
          const line = (
            <span className="min-w-0 text-[14px] wrap-anywhere text-ink-200">
              <span className="font-medium text-ink-50">{e.title}</span>
              {e.says && `: ${e.says}`}
            </span>
          )
          return (
            <li key={i}>
              {e.code ? (
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-start gap-2 px-3.5 py-3 hover:bg-ink-850 [&::-webkit-details-marker]:hidden">
                    <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-400 transition-transform group-open:rotate-90" />
                    {line}
                  </summary>
                  <DiffView text={e.code} className="mx-3.5 mb-3.5" />
                </details>
              ) : (
                <div className="px-3.5 py-3">{line}</div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** The backend's own text of a change: a diff drawn as one, anything else as it was sent. */
function Text({ code }: { code: string }) {
  if (holdsDiff(code)) return <DiffView text={code} className="mx-3.5 mb-3.5" />
  return (
    <pre className="mx-3.5 mb-3.5 overflow-auto rounded-lg border border-ink-800 bg-ink-950 px-3.5 py-3 font-mono text-[12px] leading-relaxed text-ink-200">
      <Code text={code} />
    </pre>
  )
}

function Group({ group, items }: { group: PlannedGroup; items: PlannedItem[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, FIRST)
  const id = `planned-${group}`
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-2 flex items-center gap-2 text-[13px] font-medium text-ink-300">
        {PLANNED_HEADING[group]} <span className="text-ink-400">{items.length.toLocaleString('en-US')}</span>
      </h2>
      <ul className="divide-y divide-ink-800 overflow-hidden rounded-xl border border-ink-800 bg-ink-900">
        {shown.map((item, i) => (
          <li key={i}>
            <Line item={item} />
          </li>
        ))}
      </ul>
      {items.length > FIRST && (
        <button type="button" onClick={() => setAll((a) => !a)} className="btn btn-ghost mt-2">
          {all ? `Show the first ${FIRST}` : `Show all ${items.length.toLocaleString('en-US')}`}
        </button>
      )}
    </section>
  )
}

/** One change as a sentence, its sign before it and its name for the backend after; it opens to the backend's own text, or its parts. */
function Line({ item }: { item: PlannedItem }) {
  const a = ACT[item.act]
  const tag = tagOf(item)
  const more = item.code || (!item.code && item.parts?.length && !said(item))
  const head = (
    <>
      <span aria-label={a.word} className={`mt-[5px] grid size-6 place-items-center rounded-[7px] border-[1.5px] font-bold ${a.edge} ${a.text}`}>
        <span aria-hidden>{a.sign}</span>
      </span>
      <span className="min-w-0 text-[14px] leading-[2.2] text-ink-200 md:text-[15px]">
        <Sentence item={item} />
        {item.detail && <span className="block pb-1 text-[13px] leading-normal wrap-anywhere text-ink-300">{item.detail}</span>}
      </span>
      {tag && <span className="mt-2 hidden font-mono text-[12px] whitespace-nowrap text-ink-400 md:block">{tag}</span>}
    </>
  )
  const row = 'grid grid-cols-[24px_minmax(0,1fr)] items-start gap-3 px-3.5 py-3 md:grid-cols-[28px_minmax(0,1fr)_auto]'
  if (!more) return <div className={row}>{head}</div>
  return (
    <details className="group">
      <summary className={`${row} cursor-pointer list-none hover:bg-ink-850 [&::-webkit-details-marker]:hidden`}>{head}</summary>
      {item.code ? (
        <Text code={item.code} />
      ) : (
        <ul aria-label="Parts that move" className="mx-3.5 mb-3.5 flex flex-wrap gap-1.5">
          {item.parts!.map((p, j) => (
            <li key={j} className={`rounded-md border px-1.5 py-px font-mono text-[12px] ${p.how === 'replaces' ? 'border-red/40 text-red' : 'border-ink-700 text-ink-200'}`}>
              {p.name}
              {p.how && <span className="ml-1.5 font-sans text-ink-400">{HOW[p.how]}</span>}
            </li>
          ))}
        </ul>
      )}
    </details>
  )
}

/** The name for the backend shown after a line: the grant's role, or what happens to the thing. */
function tagOf(i: PlannedItem): string | undefined {
  if (i.access) return i.access.role ?? i.kind
  if (i.act === 'replace') return 'replaced'
  if (i.act === 'remove') return 'removed'
  if (i.act === 'change') return 'in place'
  return i.kind
}

/** Whether the line's sentence already says every part with a value, so its parts need no fold of their own. */
const said = (i: PlannedItem) => !!i.parts?.every((p) => p.was !== undefined || p.now !== undefined)

/** A thing as a chip: its picture and its title, kept whole, and its id, or why it has no name, under the title. One the catalog holds opens its page. */
function Thing({ thing }: { thing: PlannedThing }) {
  const under = underTitle(thing)
  const entity = thing.entity ? parseEntityId(thing.entity) : null
  return (
    <span className={`my-0.5 inline-block max-w-full rounded-[7px] bg-ink-800 py-px pr-2 pl-1 leading-normal font-medium text-ink-50 ${under ? 'align-top' : 'align-middle'}`} title={thing.about}>
      <span className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-1.5">
        <Icon name={thing.icon ?? 'box'} className="mt-[2px] size-[18px]" />
        <span className="wrap-anywhere">
          {entity ? (
            <Link to={{ page: 'entity', ...entity }} title={`Open ${thing.title} in the catalog`} className="underline decoration-ink-500 underline-offset-[3px] hover:decoration-ink-100">
              {thing.title}
            </Link>
          ) : (
            thing.title
          )}
        </span>
        {under && <span className="col-start-2 pb-0.5 font-mono text-[12px] leading-[17px] font-normal wrap-anywhere text-ink-400">{under}</span>}
      </span>
    </span>
  )
}

const thingOf = (i: PlannedItem): PlannedThing => ({ title: i.title ?? i.name, icon: i.icon, about: i.about ?? i.kind })
const valued = (i: PlannedItem) => (i.parts ?? []).filter((p) => p.was !== undefined || p.now !== undefined)
const partName = (p: { name: string; title?: string }) => p.title ?? p.name

/** One change in words, with the things it touches as chips. */
function Sentence({ item }: { item: PlannedItem }) {
  const a = item.access
  if (a) {
    const gone = item.act === 'remove'
    return (
      <>
        <Thing thing={a.who} /> <span className={gone ? 'text-red' : 'text-ink-50'}>{gone ? 'can no longer' : 'can'} {a.can}</span> <Thing thing={a.on} />
        {a.in && ` in ${a.in}`}
        {a.wide && <span className="ml-1.5 text-[12px] whitespace-nowrap text-amber">⚠ {a.wide}</span>}
      </>
    )
  }
  const thing = <Thing thing={thingOf(item)} />
  const quiet = 'text-[13px] text-ink-400'
  if (item.act === 'replace') {
    const why = (item.parts ?? []).filter((p) => p.how === 'replaces')
    const one = why.length === 1 ? why[0]! : null
    return (
      <>
        {thing} <span className="text-amber">is destroyed and made again</span>{' '}
        {one && (one.was !== undefined || one.now !== undefined) ? (
          <span className={quiet}>
            because its {partName(one)} goes from {one.was ?? 'nothing'} to {one.now ?? 'nothing'}
          </span>
        ) : (
          why.length > 0 && <span className={quiet}>because {why.map(partName).join(', ')} change{why.length === 1 ? 's' : ''}</span>
        )}
      </>
    )
  }
  if (item.act === 'change') {
    const parts = valued(item)
    if (!parts.length) return <>{thing} <span className="text-ink-50">is changed</span>{item.parts?.length ? <span className={quiet}> {item.parts.map(partName).join(', ')}</span> : null}</>
    return (
      <>
        {thing}{' '}
        {parts.map((p, i) => (
          <span key={i}>
            {i > 0 && ', '}
            <span className="text-ink-50">{partName(p)}</span> <s className="font-mono text-ink-400">{p.was ?? 'nothing'}</s> → {p.now ?? 'nothing'}
          </span>
        ))}
      </>
    )
  }
  const verb = { add: 'is made', remove: 'is removed', import: 'is taken in' }[item.act]
  return (
    <>
      {thing} <span className="text-ink-50">{verb}</span> {(item.about ?? item.kind) && <span className={quiet}>{item.about ?? item.kind}</span>}
    </>
  )
}

/** A plan's own text, each line coloured by the sign it starts with. */
function Code({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => {
        const t = line.trimStart()
        const tone = t.startsWith('+') ? 'text-green' : t.startsWith('-') ? 'text-red' : t.startsWith('~') ? 'text-orbit' : t.startsWith('#') ? 'text-ink-400' : ''
        return (
          <span key={i} className={tone}>
            {line}
            {'\n'}
          </span>
        )
      })}
    </>
  )
}
