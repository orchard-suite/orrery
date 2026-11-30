// Who reads the writes to a thing, on its own page: each activity log whose
// writes resolve to this kind of thing, with when its reader last read it. A
// thing no log covers is unwatched for writes, which is never the same as
// unchanged (ORC-6006).

import { useId } from 'react'
import type { WriteLog } from '../../shared/api.ts'
import { ago, exact } from '../format.ts'
import { Kicker, Lamp, Link, Panel } from './ui.tsx'

export function WriteLogs({ logs }: { logs: WriteLog[] }) {
  const id = useId()
  return (
    <Panel>
      <div className="border-b border-ink-800 px-4 py-2">
        <Kicker>
          <span id={id}>Writes read from</span>
        </Kicker>
      </div>
      {logs.length === 0 ? (
        <p aria-labelledby={id} className="px-4 py-2 text-sm text-ink-300">
          Unwatched for writes: no activity log is read for this kind of thing, so a change made to it by hand is not seen.
        </p>
      ) : (
        <ul aria-labelledby={id} className="divide-y divide-ink-800">
          {logs.map((l) => (
            <li key={l.source} className="flex items-baseline gap-3 px-4 py-2 text-sm">
              <Lamp level={l.status} className="self-center" />
              <Link to={{ page: 'sources', id: l.source }} className="text-ink-100 hover:underline">
                {l.title}
              </Link>
              <span className="font-mono text-[12px] text-ink-300">{l.kind}</span>
              <span className="ml-auto text-[13px] text-ink-300" title={l.lastReadAt ? exact(l.lastReadAt) : undefined}>
                {l.lastReadAt ? `read ${ago(l.lastReadAt)}` : 'never read'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
