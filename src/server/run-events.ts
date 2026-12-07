// Tells the products that track work waiting on a run when runs ended
// (Orchard decision 1019, point 3), so an item that waits on an approval or
// an apply in the catalog goes on when it ends, with nobody watching. Each
// pass reads the activity log after a mark of its own for the rows that end
// a run (finished, declined, cancelled, sent back) and sends each target one
// CloudEvent, `orrery.runs.ended`, naming those runs by id. The event is a
// hint: it carries no state, so a product reads each run it waits on with
// its own token (`GET /v1/action-runs/{id}?for=`), and a run it missed is
// caught by the product's own timed read.
//
// A target is a product's event door, called as the hub's app (see
// `product-events.ts`). A target that does not take the event keeps the mark
// where it is, and the next pass sends again.

import { createHash } from 'node:crypto'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { markOf, moveMark, settledCeiling } from './log-mark.ts'
import { productPost, tellProduct, type ProductTarget } from './product-events.ts'

/** The type of event a target is sent. */
export const RUNS_ENDED_EVENT = 'orrery.runs.ended'
/** The activity rows that end a run. */
export const ENDING_KINDS = ['action.finished', 'action.declined', 'action.cancelled', 'action.returned']
const MARK_KEY = 'runs.ended.forwarded'
/** Log rows read in one statement. */
const BATCH = 500
/** Runs named in one event. */
const RUNS_PER_EVENT = 1000

export interface RunEventsDeps {
  db: Db
  log: Logger
  post?: typeof fetch
}

interface Row {
  id: string
  run: string
}

export class RunEvents {
  private readonly deps: RunEventsDeps
  private readonly targets: ProductTarget[]
  private readonly post: typeof fetch
  /** Rows above the mark this hub already told of: the mark waits for rows to settle, so they come up again until it passes them. */
  private readonly sent = new Set<string>()

  constructor(deps: RunEventsDeps, targets: ProductTarget[]) {
    this.deps = deps
    this.targets = targets
    this.post = deps.post ?? productPost
  }

  /** Tells every target of the runs that ended since the mark, then moves the mark to the newest settled row. How many runs it named. */
  async pass(): Promise<number> {
    const mark = await markOf(this.deps.db, MARK_KEY)
    const ceiling = await settledCeiling(this.deps.db)
    const fresh: Row[] = []
    for (let after = mark; ; ) {
      const rows = await this.deps.db.query<Row>(`SELECT id, detail->>'run' AS run FROM changes WHERE id > $1 AND kind = ANY($2) AND detail ? 'run' ORDER BY id LIMIT $3`, [after, ENDING_KINDS, BATCH])
      fresh.push(...rows.rows.filter((r) => !this.sent.has(r.id)))
      if (rows.rows.length < BATCH) break
      after = rows.rows.at(-1)!.id
    }
    const runs = [...new Set(fresh.map((r) => r.run))]
    if (runs.length) for (const target of this.targets) await this.tell(target, runs, fresh.at(-1)!.id)
    for (const r of fresh) this.sent.add(r.id)
    if (await moveMark(this.deps.db, MARK_KEY, mark, ceiling)) for (const id of this.sent) if (BigInt(id) <= BigInt(ceiling!)) this.sent.delete(id)
    if (runs.length) this.deps.log.info('runs ended; products told', { runs: runs.length, targets: this.targets.length })
    else this.deps.log.debug('no run ended since the last pass')
    return runs.length
  }

  /** Sends one target the event, a thousand runs at a time. A target that does not take it throws, and the mark stays. */
  private async tell(target: ProductTarget, runs: string[], last: string): Promise<void> {
    const token = await target.token()
    for (let i = 0; i < runs.length; i += RUNS_PER_EVENT) {
      const chunk = runs.slice(i, i + RUNS_PER_EVENT)
      const id = createHash('sha256').update(`${last}\n${chunk.join('\n')}`).digest('hex').slice(0, 32)
      await tellProduct(this.post, target, token, RUNS_ENDED_EVENT, id, { runs: chunk })
    }
  }
}
