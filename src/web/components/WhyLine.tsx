// What a run or a change set is for (ORC-1032), as one slim line: why it was
// asked and the work it names. It opens to how that work stands, what it is
// part of, and what decided it. Every name opens where the work is kept.

import { ChevronDown, Flag } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { stateWord, workTitle, type RunAbout, type RunWork, type WorkLink } from '../../shared/run-work.ts'
import { External, Link } from './ui.tsx'

/** One name, opening at its own address, or in the catalog where it has none. */
function Named({ it }: { it: WorkLink }) {
  const look = 'underline decoration-ink-500 underline-offset-[3px] hover:decoration-ink-100'
  return it.url ? (
    <External href={it.url} className={look}>
      {workTitle(it.title)}
    </External>
  ) : (
    <Link to={{ page: 'entity', blueprint: it.blueprint, key: it.key }} className={look}>
      {workTitle(it.title)}
    </Link>
  )
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt className="text-ink-400">{label}</dt>
    <dd className="mb-1.5 min-w-0 wrap-anywhere text-ink-200 last:mb-0 sm:mb-0">{children}</dd>
  </>
)

const Names = ({ of }: { of: WorkLink[] }) => of.map((l) => <div key={`${l.blueprint}:${l.key}`}><Named it={l} /></div>)

/** Each thing once, in the order first named: several pieces of work are often part of one. */
const once = (links: WorkLink[]): WorkLink[] => [...new Map(links.map((l) => [`${l.blueprint}:${l.key}`, l])).values()]

export interface WhyProps {
  about: RunAbout
  found: RunWork | undefined
  /**
   * The reader should be told when no work is named: a run that states a
   * change, or that an agent asked for. On a hub whose admin has named no
   * work blueprint the line holds only what the asker said.
   */
  owed: boolean
}

/** Whether the line has anything to say. */
export const saysWhy = ({ about, found, owed }: WhyProps): boolean => !!about.why || !!about.work?.length || !!found?.items.length || (!!found && owed)

/** One line of a card: the page that holds it draws the card round it. */
export function WhyLine(props: WhyProps) {
  const { about, found, owed } = props
  const [open, setOpen] = useState(false)
  const id = useId()
  if (!saysWhy(props)) return null
  const names = about.work ?? []
  const items = found?.items ?? []
  const [first, ...rest] = items
  const partOf = once(items.flatMap((i) => i.partOf))
  const decidedIn = once(items.flatMap((i) => i.decidedIn))
  const unseen = !!found && !items.length && names.length > 0
  const opens = rest.length > 0 || !!first?.state || partOf.length > 0 || decidedIn.length > 0 || unseen
  const label = <span className="mr-2 text-ink-400">{about.why ? 'Why' : 'Work'}</span>
  // With nothing to open the reason is read whole where it stands; else the line is one line until it is opened.
  const reason = `min-w-0 text-left text-ink-100 ${opens && !open ? 'truncate' : 'wrap-anywhere'}`
  return (
    <div className="text-[14px]">
      <div className={`relative flex min-h-10 items-center gap-2.5 px-4 py-1.5 ${opens ? 'hover:bg-ink-850' : ''}`}>
        <Flag aria-hidden className="mx-px size-[18px] shrink-0 text-ink-400" strokeWidth={1.7} />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-x-2.5 sm:flex-row sm:items-baseline">
          {opens ? (
            <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className={`${reason} max-w-full after:absolute after:inset-0 sm:shrink-[1]`}>
              {label}
              {about.why ?? (first ? null : <span className="sr-only">it is for</span>)}
            </button>
          ) : (
            <p className={reason}>
              {label}
              {about.why}
            </p>
          )}
          {first ? (
            <span className={`relative z-1 max-w-full min-w-0 text-ink-300 sm:shrink-[2] ${open ? 'wrap-anywhere' : 'truncate'}`}>
              <Named it={first} />
              {rest.length > 0 && ` and ${rest.length} more`}
            </span>
          ) : unseen || (found && owed) ? (
            <span className="shrink-0 font-medium text-amber">{unseen ? 'Work not found' : 'No work named'}</span>
          ) : (
            names.length > 0 && <span className="max-w-full min-w-0 wrap-anywhere text-ink-300">{names.join(', ')}</span>
          )}
        </div>
        {opens && <ChevronDown aria-hidden className={`size-4 shrink-0 text-ink-400 ${open ? 'rotate-180' : ''}`} />}
      </div>
      {open && opens && (
        <dl id={id} aria-label="What it is for" className="grid gap-x-4 gap-y-1 px-4 pt-0.5 pb-3 text-[13px] sm:grid-cols-[5.5rem_minmax(0,1fr)] sm:pl-[46px]">
          {rest.length > 0 ? (
            <Row label="Work">
              {items.map((i) => (
                <div key={i.key}>
                  <Named it={i} />
                  {i.state && <span className="text-ink-300">, {stateWord(i.state)}</span>}
                </div>
              ))}
            </Row>
          ) : (
            first?.state && <Row label="State">{stateWord(first.state)}</Row>
          )}
          {unseen && <Row label="Work">You can see nothing in the catalog called {names.join(', ')}</Row>}
          {partOf.length > 0 && <Row label="Part of"><Names of={partOf} /></Row>}
          {decidedIn.length > 0 && <Row label="Decided in"><Names of={decidedIn} /></Row>}
        </dl>
      )}
    </div>
  )
}
