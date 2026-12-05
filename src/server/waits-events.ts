// Tells the products that show a person's approvals when what waits on
// someone changed (Orchard decision 1013, point 4), so a product keeps what
// `GET /v1/mine/approvals` last answered and asks again only then. Each pass
// reads the activity log after a mark of its own for the writes to records
// of the estate's approvals blueprint, and sends each target one CloudEvent,
// `orrery.approvals.changed`, naming by address the people those records
// name as approvers. The event is a hint: it says whose list to read again,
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
import type { PersonSetting } from '../shared/model.ts'
import { markOf, moveMark, settledCeiling } from './log-mark.ts'
import { fetchTimed } from './metrics.ts'

/** The type of event a target is sent. */
export const WAITS_EVENT = 'orrery.approvals.changed'
const MARK_KEY = 'approvals.waits.forwarded'
/** Log rows read in one statement. */
const BATCH = 500
/** People named in one event. */
const PEOPLE_PER_EVENT = 1000

/** One product to tell: its event door, the app token's source, and the event's source. */
export interface WaitsTarget {
  url: string
  token: () => Promise<string>
  /** The event's source: the app whose token sends it. */
  source: string
}

export interface WaitsEventsDeps {
  db: Db
  reader: Reader
  /** The estate's approvals blueprint, or null when the hub keeps none. */
  approvals: () => Promise<string | null>
  person: () => PersonSetting | null
  log: Logger
  post?: typeof fetch
}

interface Row {
  id: string
  key: string
}

export class WaitsEvents {
  private readonly deps: WaitsEventsDeps
  private readonly targets: WaitsTarget[]
  private readonly post: typeof fetch
  /** Rows above the mark this hub already told of: the mark waits for rows to settle, so they come up again until it passes them. */
  private readonly sent = new Set<string>()

  constructor(deps: WaitsEventsDeps, targets: WaitsTarget[]) {
    this.deps = deps
    this.targets = targets
    this.post = deps.post ?? ((input, init) => fetchTimed('products', input as string | URL, init))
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
      const rows = await this.deps.db.query<Row>(`SELECT id, key FROM changes WHERE id > $1 AND blueprint = $2 AND kind LIKE 'entity.%' ORDER BY id LIMIT $3`, [after, blueprint, BATCH])
      fresh.push(...rows.rows.filter((r) => !this.sent.has(r.id)))
      if (rows.rows.length < BATCH) break
      after = rows.rows.at(-1)!.id
    }
    const people = fresh.length ? await this.approversOf(blueprint, [...new Set(fresh.map((r) => r.key))]) : []
    if (people.length) for (const target of this.targets) await this.tell(target, people, fresh.at(-1)!.id)
    for (const r of fresh) this.sent.add(r.id)
    if (await moveMark(this.deps.db, MARK_KEY, mark, ceiling)) for (const id of this.sent) if (BigInt(id) <= BigInt(ceiling!)) this.sent.delete(id)
    if (people.length) this.deps.log.info('approvals changed; products told', { records: fresh.length, people: people.length, targets: this.targets.length })
    return people.length
  }

  /** The address of each person the records name as approvers, in every layer: the person's key, or their record's address field. */
  private async approversOf(blueprint: string, keys: string[]): Promise<string[]> {
    const setting = this.deps.person()
    if (!setting) return []
    const named = await this.deps.db.query<{ key: string }>(
      `SELECT DISTINCT target_key AS key FROM relations WHERE blueprint = $1 AND key = ANY($2) AND relation = 'approvers' AND target_blueprint = $3`,
      [blueprint, keys, setting.blueprint],
    )
    const people = named.rows.map((r) => r.key)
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
  private async tell(target: WaitsTarget, people: string[], last: string): Promise<void> {
    const token = await target.token()
    for (let i = 0; i < people.length; i += PEOPLE_PER_EVENT) {
      const chunk = people.slice(i, i + PEOPLE_PER_EVENT)
      const id = createHash('sha256').update(`${last}\n${chunk.join('\n')}`).digest('hex').slice(0, 32)
      const event = { specversion: '1.0', id, source: target.source, type: WAITS_EVENT, time: new Date().toISOString(), datacontenttype: 'application/json', data: { people: chunk } }
      const res = await this.post(target.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/cloudevents+json' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`${target.url} answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
    }
  }
}
