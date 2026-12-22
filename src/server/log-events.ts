// Tells products of what the activity log names (Orchard decisions 1013 and
// 1019): the runs that ended, the entities that changed. Each kind of event
// has a mark of its own in the log. A pass reads the rows of its kinds after
// that mark, takes one name from each, and sends each target one CloudEvent
// that lists the names. The event is a hint: it carries no state, so a
// product reads each thing it cares about with its own token, and a thing
// it missed is caught by the product's own timed read.
//
// A target is a product's event door, called as the hub's app (see
// `product-events.ts`). A target that does not take the event keeps the mark
// where it is, and the next pass sends again.

import { createHash } from 'node:crypto'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { markOf, moveMark, settledCeiling, startMark } from './log-mark.ts'
import { productPost, tellProduct, type ProductTarget } from './product-events.ts'

/** Log rows read in one statement. */
const BATCH = 500

/** One kind of event the hub tells products, and the rows it is read from. */
export interface LogEventsSpec {
  /** The type of event a target is sent. */
  type: string
  /** The name its mark is kept under in the settings. */
  mark: string
  /** The activity rows it reads. */
  kinds: string[]
  /** What one row names, as SQL over the row's own columns. A row that names nothing is left out. */
  name: string
  /** The list the names go under in the event's data. */
  list: string
  /** Names in one event. */
  perEvent: number
  /** What the names are, for the log. */
  what: string
  /** Its first pass starts at the newest row and tells of nothing logged before it: a log read from its start would name everything the hub ever held. */
  fromNow?: boolean
}

export interface LogEventsDeps {
  db: Db
  log: Logger
  post?: typeof fetch
}

interface Row {
  id: string
  name: string
}

export class LogEvents {
  private readonly deps: LogEventsDeps
  private readonly targets: ProductTarget[]
  private readonly spec: LogEventsSpec
  private readonly post: typeof fetch
  /** Rows above the mark this hub already told of: the mark waits for rows to settle, so they come up again until it passes them. */
  private readonly sent = new Set<string>()
  /** Whether this hub has looked for the mark a `fromNow` kind starts with. */
  private started = false

  constructor(deps: LogEventsDeps, targets: ProductTarget[], spec: LogEventsSpec) {
    this.deps = deps
    this.targets = targets
    this.spec = spec
    this.post = deps.post ?? productPost
  }

  /** Tells every target of what the rows since the mark name, then moves the mark to the newest settled row. How many names it sent. */
  async pass(): Promise<number> {
    const { db, log } = this.deps
    const spec = this.spec
    if (spec.fromNow && !this.started) {
      this.started = true
      if (await startMark(db, spec.mark)) return 0
    }
    const from = await markOf(db, spec.mark)
    const ceiling = await settledCeiling(db)
    const fresh: Row[] = []
    for (let after = from; ; ) {
      const rows = await db.query<Row>(`SELECT id, name FROM (SELECT id, ${spec.name} AS name FROM changes WHERE id > $1 AND kind = ANY($2) ORDER BY id LIMIT $3) r`, [after, spec.kinds, BATCH])
      fresh.push(...rows.rows.filter((r) => r.name !== null && !this.sent.has(r.id)))
      if (rows.rows.length < BATCH) break
      after = rows.rows.at(-1)!.id
    }
    const names = [...new Set(fresh.map((r) => r.name))]
    if (names.length) for (const target of this.targets) await this.tell(target, names, fresh.at(-1)!.id)
    for (const r of fresh) this.sent.add(r.id)
    if (await moveMark(db, spec.mark, from, ceiling)) for (const id of this.sent) if (BigInt(id) <= BigInt(ceiling!)) this.sent.delete(id)
    if (names.length) log.info(`${spec.what}; products told`, { named: names.length, targets: this.targets.length })
    else log.debug(`no ${spec.what} since the last pass`)
    return names.length
  }

  /** Sends one target the event, in events of the spec's size. A target that does not take it throws, and the mark stays. */
  private async tell(target: ProductTarget, names: string[], last: string): Promise<void> {
    const token = await target.token()
    for (let i = 0; i < names.length; i += this.spec.perEvent) {
      const chunk = names.slice(i, i + this.spec.perEvent)
      const id = createHash('sha256').update(`${last}\n${chunk.join('\n')}`).digest('hex').slice(0, 32)
      await tellProduct(this.post, target, token, this.spec.type, id, { [this.spec.list]: chunk })
    }
  }
}
