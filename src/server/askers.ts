// Who asks, as a filter names them (`Asker` in src/shared/filter.ts). This is
// the one place the hub works out what `@me` and the day names stand for: the
// caller's address, their own entity, and each day's start on their clock, or
// on the clock a caller is read on (a report's, ORY-5012). Every door that
// reads a filter, a query's conditions, or a view a caller sent or saved asks
// it at the moment it reads: the query code, the grid, an action's filters,
// and the agent's tools.

import { askerTimes, forAsker, namesAsker, type Asker } from '../shared/filter.ts'
import { entityId, type EntityRef, type Filter, type Identity } from '../shared/model.ts'

export interface AskersDeps {
  /** The entity that is this person, by their address, when the estate holds one. */
  personOf: (address: string) => Promise<EntityRef | null>
  /** The time zone a person keeps their day in, or null when they set none. */
  zoneOf: (address: string) => Promise<string | null>
}

/** How one ask is read: on another clock than the caller's own, and with their own entity only where the reader may see it. */
export interface AskedOn {
  /** The zone the days are read in, in place of the caller's own: a report's. */
  zone?: string
  /** Whether the reader may see their own entity; left out, they may. */
  sees?: (ref: EntityRef) => boolean
  now?: Date
}

export type Caller = Pick<Identity, 'kind' | 'name'>

export class Askers {
  private readonly deps: AskersDeps

  constructor(deps: AskersDeps) {
    this.deps = deps
  }

  /** Who asks, now: a person's address, entity, and days on their own clock (UTC when they keep none); a token or a source is its name, with no entity, on UTC. */
  async of(who: Caller, on: AskedOn = {}): Promise<Asker> {
    const person = who.kind === 'user'
    const [ref, kept] = await Promise.all([person ? this.deps.personOf(who.name) : null, person && !on.zone ? this.deps.zoneOf(who.name) : null])
    return { address: who.name, person: ref && (!on.sees || on.sees(ref)) ? entityId(ref) : null, times: askerTimes(on.now ?? new Date(), on.zone ?? kept ?? 'UTC') }
  }

  /** A filter with who asks filled in, worked out only when it names them. A filter that names the caller's own entity, when the catalog holds none for them, throws `FilterError`. */
  async fill(filter: Filter | undefined, who: Caller, on: AskedOn = {}): Promise<Filter | undefined> {
    return filter && namesAsker(filter) ? forAsker(filter, await this.of(who, on)) : filter
  }
}
