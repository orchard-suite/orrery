// Tells the products that show a person's approvals when what waits on
// someone changed (Orchard decision 1013, point 4), so a product keeps what
// `GET /v1/mine/approvals` last answered and asks again only then. Each pass
// reads the activity log after a mark of its own for the writes to records
// of the estate's approvals blueprint, and sends each target one CloudEvent,
// `orrery.approvals.changed`, naming by address the people those records
// name as approvers, and the people a write took off a record's approvers:
// a decided record names none, and its approvers' lists moved most of all.
// A product reads each record with the row actions the person may run on it,
// and those are judged on what people own (`ownership.ts`), which reads a
// write a moment after it commits. So a pass tells only once what people own
// has read every record it found: told sooner, a product's first read finds
// the record without its Approve, and keeps that until its next read. It waits
// for a mark taken when it first found them, never one taken on each pass:
// a mark that moves on with every pass is never reached while nothing else
// moves.
// The event is a hint: it says whose list to read again,
// never what is on it, so a person named who is not one of the record's
// approvers any longer only costs a read, and a person it missed is caught
// by the product's own timed read.
//
// A target is a product's event door. The hub calls it as itself, with an
// app token its workload identity gets for the target's scope, never a
// secret; the event's source names that app. A target that does not take
// the event keeps the mark where it is, and the next pass sends again.

import { createHash } from 'node:crypto'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import type { Reader } from './read.ts'
import { parseEntityId, type PersonSetting } from '../shared/model.ts'
import { markOf, moveMark, settledCeiling } from './log-mark.ts'
import { productPost, tellProduct, type ProductTarget } from './product-events.ts'

/** The type of event a target is sent. */
export const WAITS_EVENT = 'orrery.approvals.changed'
const MARK_KEY = 'approvals.waits.forwarded'
/** Log rows read in one statement. */
const BATCH = 500
/** People named in one event. */
const PEOPLE_PER_EVENT = 1000
/** How long a pass waits for what people own to read the records it found; past it, the next pass tells of them. */
export const OWNED_WAIT_MS = 2000

export interface WaitsEventsDeps {
  db: Db
  reader: Reader
  /** The estate's approvals blueprint, or null when the hub keeps none. */
  approvals: () => Promise<string | null>
  person: () => PersonSetting | null
  /** A mark of now: every write committed before it. */
  ownedMark: () => Promise<bigint | null>
  /** Waits, `ms` at most, until what people own has read every write before `at`. Whether it has. */
  ownedReadPast: (at: bigint | null, ms: number) => Promise<boolean>
  log: Logger
  post?: typeof fetch
}

interface Row {
  id: string
  key: string
  /** The approvers this write took off the record, as entity ids. */
  ended: string[] | null
}

export class WaitsEvents {
  private readonly deps: WaitsEventsDeps
  private readonly targets: ProductTarget[]
  private readonly post: typeof fetch
  /** Rows above the mark this hub already told of: the mark waits for rows to settle, so they come up again until it passes them. */
  private readonly sent = new Set<string>()
  /** The mark the records found so far wait for, and the newest row it covers; a row past it takes a new mark. */
  private held: { at: bigint | null; last: string } | null = null

  constructor(deps: WaitsEventsDeps, targets: ProductTarget[]) {
    this.deps = deps
    this.targets = targets
    this.post = deps.post ?? productPost
  }

  /** Tells every target of the people whose approvals moved since the mark, then moves the mark to the newest settled row. How many people it named. */
  async pass(): Promise<number> {
    const blueprint = await this.deps.approvals()
    const mark = await markOf(this.deps.db, MARK_KEY)
    const ceiling = await settledCeiling(this.deps.db)
    if (!blueprint) {
      await moveMark(this.deps.db, MARK_KEY, mark, ceiling)
      return 0
    }
    const fresh: Row[] = []
    for (let after = mark; ; ) {
      const rows = await this.deps.db.query<Row>(`SELECT id, key, detail->'ended'->'approvers' AS ended FROM changes WHERE id > $1 AND blueprint = $2 AND kind LIKE 'entity.%' ORDER BY id LIMIT $3`, [after, blueprint, BATCH])
      fresh.push(...rows.rows.filter((r) => !this.sent.has(r.id)))
      if (rows.rows.length < BATCH) break
      after = rows.rows.at(-1)!.id
    }
    if (fresh.length) {
      const last = fresh.at(-1)!.id
      if (!this.held || BigInt(last) > BigInt(this.held.last)) this.held = { at: await this.deps.ownedMark(), last }
      if (!(await this.deps.ownedReadPast(this.held.at, OWNED_WAIT_MS))) {
        this.deps.log.info('approvals changed; held until what people own reads them', { records: fresh.length, waitedMs: OWNED_WAIT_MS })
        return 0
      }
    }
    const people = fresh.length ? await this.approversOf(blueprint, [...new Set(fresh.map((r) => r.key))], fresh.flatMap((r) => r.ended ?? [])) : []
    if (people.length) for (const target of this.targets) await this.tell(target, people, fresh.at(-1)!.id)
    for (const r of fresh) this.sent.add(r.id)
    this.held = null
    if (await moveMark(this.deps.db, MARK_KEY, mark, ceiling)) for (const id of this.sent) if (BigInt(id) <= BigInt(ceiling!)) this.sent.delete(id)
    if (people.length) this.deps.log.info('approvals changed; products told', { records: fresh.length, people: people.length, targets: this.targets.length })
    return people.length
  }

  /** The address of each person the records name as approvers, in every layer, and of each one a write took off: the person's key, or their record's address field. */
  private async approversOf(blueprint: string, keys: string[], ended: string[]): Promise<string[]> {
    const setting = this.deps.person()
    if (!setting) return []
    const left = ended.map(parseEntityId).flatMap((ref) => (ref?.blueprint === setting.blueprint ? [ref.key] : []))
    const named = await this.deps.db.query<{ key: string }>(
      `SELECT DISTINCT target_key AS key FROM relations WHERE blueprint = $1 AND key = ANY($2) AND relation = 'approvers' AND target_blueprint = $3`,
      [blueprint, keys, setting.blueprint],
    )
    const people = [...new Set([...named.rows.map((r) => r.key), ...left])]
    if (!setting.field) return [...new Set(people.map((k) => k.toLowerCase()))]
    const field = setting.field
    const records = await this.deps.reader.hydrated(people.map((key) => ({ blueprint: setting.blueprint, key })))
    const addresses = records.flatMap((e) => {
      const v = e.fields[field]
      return (Array.isArray(v) ? v : [v]).filter((a): a is string => typeof a === 'string' && a.includes('@'))
    })
    return [...new Set(addresses.map((a) => a.toLowerCase()))]
  }

  /** Sends one target the event, a thousand people at a time. A target that does not take it throws, and the mark stays. */
  private async tell(target: ProductTarget, people: string[], last: string): Promise<void> {
    const token = await target.token()
    for (let i = 0; i < people.length; i += PEOPLE_PER_EVENT) {
      const chunk = people.slice(i, i + PEOPLE_PER_EVENT)
      const id = createHash('sha256').update(`${last}\n${chunk.join('\n')}`).digest('hex').slice(0, 32)
      await tellProduct(this.post, target, token, WAITS_EVENT, id, { people: chunk })
    }
  }
}
