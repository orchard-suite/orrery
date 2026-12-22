// Tells the products that track work waiting on a run when runs ended
// (Orchard decision 1019, point 3), so an item that waits on an approval or
// an apply in the catalog goes on when it ends, with nobody watching. Each
// target is sent one CloudEvent, `orrery.runs.ended`, naming by id the runs
// the activity log says ended (finished, declined, cancelled, sent back).
// A product reads each run it waits on with its own token
// (`GET /v1/action-runs/{id}?for=`). How a pass reads the log and sends is
// `log-events.ts`.

import { LogEvents, type LogEventsDeps } from './log-events.ts'
import type { ProductTarget } from './product-events.ts'

/** The type of event a target is sent. */
export const RUNS_ENDED_EVENT = 'orrery.runs.ended'
/** The activity rows that end a run. */
export const ENDING_KINDS = ['action.finished', 'action.declined', 'action.cancelled', 'action.returned']

export type RunEventsDeps = LogEventsDeps

export class RunEvents extends LogEvents {
  constructor(deps: RunEventsDeps, targets: ProductTarget[]) {
    super(deps, targets, { type: RUNS_ENDED_EVENT, mark: 'runs.ended.forwarded', kinds: ENDING_KINDS, name: `detail->>'run'`, list: 'runs', perEvent: 1000, what: 'runs ended' })
  }
}
