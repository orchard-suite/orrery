// The events that start actions. An action names the event types that start
// it (`on`), what each event's data must hold, and the person each run is
// asked for. An event posted to the hub starts one run of every action one of
// whose entries it meets, judged as that person asking it themselves, on the
// same path and under the same approvals as any run they ask for. Each run an
// event started is kept by its action and the event's id, so an event
// delivered again answers the run it started and starts nothing. A product
// that asks a run in a person's name for an event of its own names the event
// too, and is kept to one run the same way.

import { z } from 'zod'
import type { EventRefusal, EventRun, EventsTakenResponse } from '../shared/api.ts'
import type { Action, ActionRun, ActionTrigger, Identity } from '../shared/model.ts'
import { ActionError, type Actions, type EventClaim } from './actions.ts'
import { actingAs } from './activity.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { recordEvents } from './metrics.ts'
import { Hidden } from './model-edit.ts'
import type { View } from './visibility.ts'

/** The most events one post carries. */
export const EVENTS_MAX = 100

/** A CloudEvents 1.0 envelope in structured mode, as much of it as the hub reads. */
export const cloudEventSchema = z
  .object({
    specversion: z.literal('1.0'),
    id: z.string().min(1).max(256),
    source: z.string().min(1).max(1024),
    type: z.string().min(1).max(256),
    subject: z.string().max(1024).optional(),
    data: z.unknown().optional(),
  })
  .passthrough()
export type CloudEvent = z.infer<typeof cloudEventSchema>

/** A field of an event's data read as text: a string as it is, a number or a true or false as written, anything else as JSON. Null when it is not there. */
export function textOf(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

function dataOf(event: CloudEvent): Record<string, unknown> {
  return event.data && typeof event.data === 'object' && !Array.isArray(event.data) ? (event.data as Record<string, unknown>) : {}
}

/** Whether an entry of an action's `on` is met by an event: its type, and every field its `where` names equal, as text. */
export function meets(trigger: ActionTrigger, event: CloudEvent): boolean {
  if (trigger.event !== event.type) return false
  const data = dataOf(event)
  return Object.entries(trigger.where ?? {}).every(([field, value]) => Object.hasOwn(data, field) && textOf(data[field]) === value)
}

/**
 * The inputs a run an event starts is asked with, for the inputs the action
 * declares alone: `item` is the data's item, else the event's subject;
 * `event` is the event's id; any other is the data's field of that name, as
 * text. An input the event says nothing of is left for the action's own
 * default, or its refusal.
 */
export function inputsFrom(action: Pick<Action, 'inputs'>, event: CloudEvent): Record<string, string> {
  const data = dataOf(event)
  const inputs: Record<string, string> = {}
  for (const name of Object.keys(action.inputs)) {
    const value = name === 'event' ? event.id : name === 'item' ? (textOf(data.item) ?? event.subject ?? null) : Object.hasOwn(data, name) ? textOf(data[name]) : null
    if (value !== null) inputs[name] = value
  }
  return inputs
}

/**
 * An event of the hub's own as the person an entry names sees it: its data
 * for what the action's inputs ask, read through their view. Throws `Hidden`,
 * with why, when they may not see what the event says.
 */
export type SeenEvent = (event: CloudEvent, action: Action, view: View) => CloudEvent

/** Why an event could not start a run of one action. Nothing is kept for it. */
class NotStarted extends Error {}

export interface TriggersDeps {
  db: Db
  actions: Pick<Actions, 'list' | 'request'>
  /** The person behind a sign-in address as the hub judges them now, or null when they no longer sign in. */
  identityFor: (email: string) => Identity | null
  viewOf: (identity: Identity) => Promise<View>
  log: Logger
}

export class Triggers {
  private readonly deps: TriggersDeps

  constructor(deps: TriggersDeps) {
    this.deps = deps
  }

  /** The actions one event type starts, each with only its entries of that type. */
  startedBy(type: string): { action: Action; on: ActionTrigger[] }[] {
    return this.deps.actions.list().flatMap((action) => {
      const on = (action.on ?? []).filter((t) => t.event === type)
      return on.length ? [{ action, on }] : []
    })
  }

  /**
   * Takes the events `sender` posted, in order: each starts a run of every
   * action it meets, once. `seen` is for the hub's own events alone: what each
   * says to the person a run is asked for. A failure that is no refusal stops
   * after the event it came on, once every other action it meets was asked.
   */
  async take(events: CloudEvent[], sender: string, seen?: SeenEvent): Promise<EventsTakenResponse> {
    const taken: EventsTakenResponse = { events: events.length, runs: [], refused: [] }
    for (const event of events) {
      const met = this.deps.actions.list().flatMap((action) => {
        // One run an action an event meets, asked for the first entry it meets.
        const trigger = action.on?.find((t) => meets(t, event))
        return trigger ? [{ action, trigger }] : []
      })
      const runs: EventRun[] = []
      const refused: EventRefusal[] = []
      const failed: unknown[] = []
      for (const { action, trigger } of met) {
        try {
          const answer = await this.start(action, trigger, event, sender, seen)
          if ('error' in answer) refused.push(answer)
          else runs.push(answer)
        } catch (error) {
          this.deps.log.error('event failed to start a run of an action it names', { action: action.id, event: event.id, type: event.type, error })
          failed.push(error)
        }
      }
      const repeats = runs.filter((r) => r.repeat).length
      recordEvents('started', runs.length - repeats)
      recordEvents('repeat', repeats)
      recordEvents('refused', refused.length)
      if (!met.length) recordEvents('unmatched', 1)
      const facts = { sender, type: event.type, id: event.id, source: event.source, runs: runs.map((r) => r.run), repeats, refused: refused.map((r) => r.action) }
      if (met.length) this.deps.log.info('event taken: it started what names it', facts)
      else this.deps.log.info('event taken: no action names it', facts)
      if (failed.length) throw failed[0]
      taken.runs.push(...runs)
      taken.refused.push(...refused)
    }
    return taken
  }

  /**
   * The run `ask` starts for one action and one event's id, or the run started
   * for them before. The same event at the same time waits its turn, and
   * finds the run. `ask` hands the claim on to the run it asks, which writes
   * it in the transaction that writes the run: a hub that stops in between
   * never leaves a run nobody finds, and a run that is refused claims nothing.
   */
  async once(action: string, event: string, type: string, ask: (claim: EventClaim) => Promise<ActionRun>): Promise<{ run: string; repeat: boolean }> {
    return this.deps.db.tx(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`event:${action}:${event}`])
      const run = (await client.query<{ run: string }>('SELECT run FROM action_event_runs WHERE action = $1 AND event = $2', [action, event])).rows[0]?.run
      if (run) {
        this.deps.log.info('event delivered again: the run it started stands', { action, event, type, run })
        return { run, repeat: true }
      }
      const asked = await ask({ event, type })
      // An ask answered by a run that already stood wrote no run, so its claim is written here.
      await client.query('INSERT INTO action_event_runs (action, event, run, type) VALUES ($1, $2, $3, $4) ON CONFLICT (action, event) DO NOTHING', [action, event, asked.id, type])
      return { run: asked.id, repeat: false }
    })
  }

  /** One run of `action` for `event`, or the run it started before. */
  private async start(action: Action, trigger: ActionTrigger, event: CloudEvent, sender: string, seen?: SeenEvent): Promise<EventRun | EventRefusal> {
    try {
      const started = await this.once(action.id, event.id, event.type, async (claim) => {
        const person = this.deps.identityFor(trigger.as)
        if (!person) throw new NotStarted(`${trigger.as}, whom the action's on names, no longer signs in to the hub`)
        const view = await this.deps.viewOf(person)
        const inputs = inputsFrom(action, seen ? seen(event, action, view) : event)
        // The person asks it, so every row it writes is theirs; the row names the sender that carried the event.
        const run = await actingAs({ kind: 'user', name: person.name }, () => this.deps.actions.request(action.id, { inputs }, person, view, { via: 'tool', through: sender, event: event.type, claim }))
        this.deps.log.info('event started a run', { action: action.id, event: event.id, type: event.type, run: run.id, as: person.name, state: run.state, inputs: Object.keys(inputs) })
        return run
      })
      return { event: event.id, action: action.id, run: started.run, ...(started.repeat ? { repeat: true as const } : {}) }
    } catch (error) {
      if (!(error instanceof NotStarted || error instanceof ActionError || error instanceof Hidden)) throw error
      this.deps.log.warn('event started no run of an action it names', { action: action.id, event: event.id, type: event.type, as: trigger.as, reason: error.message })
      return { event: event.id, action: action.id, error: error.message }
    }
  }
}
