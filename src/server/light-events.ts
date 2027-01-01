// A budget light that moves, made an event an action names (Orchard decision
// 1015, point 3). The deriver writes an `entity.light` row to the activity
// log as the light moves, and this pass hands each row to the triggers as
// one CloudEvent, `orrery.light.moved`, its id the row's: so a run starts on
// the path every event's does, once for each row, asked for the person the
// action names. The values are read as the entity stands when the pass hands
// the row on, through that person's view, and a person who may not see what
// the event says starts nothing. The hub alone makes these events: the door
// for posted ones refuses their type.

import pg from 'pg'
import type { Action, Entity, EntityRef } from '../shared/model.ts'
import { boundsOf } from '../shared/budget.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { markOf, moveMark, settledCeiling, startMark } from './log-mark.ts'
import { Hidden } from './model-edit.ts'
import type { Reader } from './read.ts'
import type { CloudEvent, Triggers } from './triggers.ts'
import type { View } from './visibility.ts'

/** The types of event the hub makes of its lights. No sender may post one. */
export const LIGHT_EVENTS = 'orrery.light.'
/** The type of event a light that moved is. */
export const LIGHT_MOVED_EVENT = `${LIGHT_EVENTS}moved`
/** The source of an event the hub makes, and who its runs say carried it. */
const HUB = 'orrery'
/** The name the pass's mark is kept under in the settings. */
export const LIGHT_MARK = 'lights.moved.handed'
/** Log rows read in one statement. */
const BATCH = 500
/** Passes a row is tried on when what failed is not the database: about a minute of them. */
export const LIGHT_TRIES = 12

/** What the event always says. An entity's field of one of these names never stands in for it. */
const SAID = ['entity', 'blueprint', 'key', 'title', 'number', 'light', 'from', 'to', 'value', 'max', 'min']

interface LightRow {
  id: string
  blueprint: string
  key: string
  detail: { field: string; of: string; from: string; to: string }
}

export interface LightEventsDeps {
  db: Db
  triggers: Pick<Triggers, 'startedBy' | 'take'>
  reader: Pick<Reader, 'hydrated'>
  blueprints: Pick<Blueprints, 'get' | 'refOf'>
  log: Logger
}

export class LightEvents {
  private readonly deps: LightEventsDeps
  /** Rows above the mark this hub already handed on: the mark waits for rows to settle, so they come up again until it passes them. */
  private readonly handed = new Set<string>()
  /** How often the row that holds the mark has failed. */
  private failing: { id: string; tries: number } | null = null
  /** Whether this hub knows the mark is there. */
  private started = false

  constructor(deps: LightEventsDeps) {
    this.deps = deps
  }

  /** Hands on every light that moved since the mark, then moves the mark to the newest settled row. How many it handed on. */
  async pass(): Promise<number> {
    const { db, log, triggers } = this.deps
    if (!this.started) {
      // The first pass of all starts at the newest row: a light that moved before the hub did this starts nothing.
      const fresh = await startMark(db, LIGHT_MARK)
      this.started = true
      if (fresh) return 0
    }
    const from = await markOf(db, LIGHT_MARK)
    const ceiling = await settledCeiling(db)
    let handed = 0
    // With no action to start, the rows are passed over unread.
    if (triggers.startedBy(LIGHT_MOVED_EVENT).length) {
      for (let after = from; ; ) {
        const { rows } = await db.query<LightRow>(`SELECT id, blueprint, key, detail FROM changes WHERE id > $1 AND kind = 'entity.light' ORDER BY id LIMIT $2`, [after, BATCH])
        for (const row of rows) {
          if (this.handed.has(row.id)) continue
          await this.hand(row)
          this.handed.add(row.id)
          handed++
        }
        if (rows.length < BATCH) break
        after = rows.at(-1)!.id
      }
    }
    if (await moveMark(db, LIGHT_MARK, from, ceiling)) for (const id of this.handed) if (BigInt(id) <= BigInt(ceiling!)) this.handed.delete(id)
    if (handed) log.info('budget lights that moved handed to the actions they start', { lights: handed })
    else log.debug('no budget light to hand on since the last pass')
    return handed
  }

  /**
   * Hands one row to the triggers. What an action refuses they log, and the
   * row is done. Anything else throws, and the row is tried again on the next
   * pass: for as long as the database fails, and for `LIGHT_TRIES` passes
   * when something else does, so a fault of one row never holds the rest.
   */
  private async hand(row: LightRow): Promise<void> {
    const { log, triggers, reader, blueprints } = this.deps
    try {
      const ref = blueprints.refOf({ blueprint: row.blueprint, key: row.key })
      const [entity] = await reader.hydrated([ref])
      if (!entity) {
        log.warn('budget light starts nothing: its entity is gone', { change: row.id, blueprint: row.blueprint, key: row.key })
        return
      }
      if (blueprints.get(entity.blueprint)?.fields[row.detail.field]?.light !== row.detail.of) {
        // Whether a person may see the field is no longer said anywhere, so nobody is told of it.
        log.warn('budget light starts nothing: the model no longer holds the light', { change: row.id, blueprint: row.blueprint, key: row.key, field: row.detail.field })
        return
      }
      await triggers.take([this.event(row, entity)], HUB, (event, action, view) => this.seen(row, entity, event, action, view))
      this.failing = null
    } catch (error) {
      const tries = this.failing?.id === row.id ? this.failing.tries + 1 : 1
      this.failing = { id: row.id, tries }
      if (error instanceof pg.DatabaseError || tries < LIGHT_TRIES) throw error
      log.error('budget light passed over: it failed on every try', { change: row.id, blueprint: row.blueprint, key: row.key, tries, error })
      this.failing = null
    }
  }

  /** The event one row is, as the hub itself reads it: what an entry's `where` is held against. */
  private event(row: LightRow, entity: Entity): CloudEvent {
    const name = nameOf(entity)
    return { specversion: '1.0', id: `light-${row.id}`, source: HUB, type: LIGHT_MOVED_EVENT, subject: name, data: this.data(row, entity) }
  }

  private data(row: LightRow, entity: Entity): Record<string, unknown> {
    const number = row.detail.of
    const bounds = boundsOf(this.deps.blueprints.get(entity.blueprint)?.fields[number]?.budget, entity.fields)
    return { entity: nameOf(entity), blueprint: entity.blueprint, key: entity.key, title: entity.title, number, light: row.detail.field, from: row.detail.from, to: row.detail.to, value: entity.fields[number], max: bounds?.max, min: bounds?.min }
  }

  /**
   * The event as one person sees it, with the fields of the entity the
   * action's inputs name. Refused when they may not see the entity, what
   * happened to it, the number, or its light. A light reads every amount its
   * budget does, so whoever sees it sees the bounds.
   */
  private seen(row: LightRow, entity: Entity, event: CloudEvent, action: Pick<Action, 'inputs'>, view: View): CloudEvent {
    const theirs = view.entity(entity)
    if (!theirs) throw new Hidden(`whom the action's on names may not see ${nameOf(entity)}`)
    if (!view.readsTimeline(entity.blueprint)) throw new Hidden(`whom the action's on names may not see what happened to ${nameOf(entity)}`)
    const hidden = view.hiddenOn(entity)
    const withheld = [row.detail.of, row.detail.field].find((name) => hidden.has(name))
    if (withheld) throw new Hidden(`whom the action's on names may not see "${withheld}" of ${nameOf(entity)}`)
    const asked = Object.keys(action.inputs).filter((name) => !SAID.includes(name) && Object.hasOwn(theirs.fields, name))
    return { ...event, data: { ...Object.fromEntries(asked.map((name) => [name, theirs.fields[name]])), ...this.data(row, theirs) } }
  }
}

const nameOf = (e: EntityRef): string => `${e.blueprint}/${e.key}`
