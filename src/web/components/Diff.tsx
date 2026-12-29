// The lines of a diff, drawn: what goes and what comes, each on its own ground.

import type { DiffPart, DiffTone } from '../diff.ts'
import { AnsiText } from './RunLog.tsx'

const LOOK: Record<NonNullable<DiffTone>, string> = { add: 'bg-green/12 text-green', remove: 'bg-red/12 text-red', hunk: 'text-orbit' }

/** The parts of a text that holds a diff, for inside a `pre`. Each ground runs the width of the longest line, past what the box shows. */
export function DiffText({ parts }: { parts: DiffPart[] }) {
  return (
    <span className="block w-max min-w-full">
      {parts.map((p, i) => (
        <span key={i} className={`block ${p.tone ? LOOK[p.tone] : ''}`}>
          <AnsiText text={p.text} />
        </span>
      ))}
    </span>
  )
}
