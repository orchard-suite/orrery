// Tells the products that wait on a thing in the catalog when entities
// changed (Orchard decisions 1008 and 1019), so a step in a hub that reads
// one fact of a workload looks again the moment it moves, with nobody
// watching. Each target is sent one CloudEvent, `orrery.entities.changed`,
// naming each entity as `<blueprint>/<key>`. It says nothing of what
// changed. A product reads the entity it waits on with its own token, as
// the person it reads for (`GET /v1/entities/{blueprint}/{key}?for=`), so
// it sees only what that person may. How a pass reads the log and sends is
// `log-events.ts`.

import { LogEvents, type LogEventsDeps } from './log-events.ts'
import type { ProductTarget } from './product-events.ts'

/** The type of event a target is sent. */
export const ENTITIES_CHANGED_EVENT = 'orrery.entities.changed'
/** The activity rows that say an entity is not what it was: made, written, gone, back, folded into another, or shown a new light. */
export const ENTITY_KINDS = ['entity.created', 'entity.updated', 'entity.deleted', 'entity.restored', 'entity.merged', 'entity.missing', 'entity.light']

export type EntityEventsDeps = LogEventsDeps

export class EntityEvents extends LogEvents {
  constructor(deps: EntityEventsDeps, targets: ProductTarget[]) {
    super(deps, targets, { type: ENTITIES_CHANGED_EVENT, mark: 'entities.changed.forwarded', kinds: ENTITY_KINDS, name: `blueprint || '/' || key`, list: 'entities', perEvent: 1000, what: 'entities changed', fromNow: true })
  }
}
