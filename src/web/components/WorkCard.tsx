// What a run or a change set is for (ORC-1032): why it was asked, the work it
// names with how that stands, what the work is part of, and what decided it.
// Every name opens where the work is kept.

import type { ReactNode } from 'react'
import { stateWord, workTitle, type RunAbout, type RunWork, type WorkLink } from '../../shared/run-work.ts'
import { External, Link, Panel } from './ui.tsx'

/** One name, opening at its own address, or in the catalog where it has none. */
function Named({ it }: { it: WorkLink }) {
  const look = 'text-ink-50 underline decoration-ink-500 underline-offset-4 hover:decoration-ink-200'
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

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 sm:grid-cols-[6.5rem_minmax(0,1fr)]">
      <dt className="text-ink-400">{label}</dt>
      <dd className="min-w-0 space-y-1 wrap-anywhere text-ink-100">{children}</dd>
    </div>
  )
}

const Names = ({ of }: { of: WorkLink[] }) => of.map((l) => <div key={`${l.blueprint}:${l.key}`}><Named it={l} /></div>)

/** Each thing once, in the order first named: several pieces of work are often part of one. */
const once = (links: WorkLink[]): WorkLink[] => [...new Map(links.map((l) => [`${l.blueprint}:${l.key}`, l])).values()]

/**
 * `owed` says the reader should be told when no work is named: a run that
 * states a change, or that an agent asked for. On a hub whose admin has named
 * no work blueprint the card holds only what the asker said.
 */
export function WorkCard({ about, found, owed }: { about: RunAbout; found: RunWork | undefined; owed: boolean }) {
  const names = about.work ?? []
  const items = found?.items ?? []
  const missing = !!found && !items.length && (owed || names.length > 0)
  const bare = !found && names.length > 0
  if (!about.why && !items.length && !missing && !bare) return null
  const partOf = once(items.flatMap((i) => i.partOf))
  const decidedIn = once(items.flatMap((i) => i.decidedIn))
  return (
    <Panel className="px-4 py-3">
      <dl aria-label="What it is for" className="space-y-2 text-sm">
        {about.why && <Row label="Why">{about.why}</Row>}
        {items.length > 0 && (
          <Row label="Work">
            {items.map((i) => (
              <div key={i.key}>
                <Named it={i} />
                {i.state && <span className="text-ink-300">, {stateWord(i.state)}</span>}
              </div>
            ))}
          </Row>
        )}
        {bare && <Row label="Work">{names.join(', ')}</Row>}
        {missing && (
          <Row label="Work">
            <span className="font-medium text-amber">{names.length ? 'Work not found' : 'No work named'}</span>
            {names.length > 0 && <span className="text-ink-300">. You can see nothing in the catalog called {names.join(', ')}</span>}
          </Row>
        )}
        {partOf.length > 0 && <Row label="Part of"><Names of={partOf} /></Row>}
        {decidedIn.length > 0 && <Row label="Decided in"><Names of={decidedIn} /></Row>}
      </dl>
    </Panel>
  )
}
