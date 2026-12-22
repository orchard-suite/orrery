// Releasing a held entity (ORY-2005): who may, and the one release every door
// uses, the Access page's and a `decide` action's on its approvals record alike.

import { holdOn, type AccessPolicy } from '../shared/policy.ts'
import type { EntityRef, Identity } from '../shared/model.ts'
import { record } from './activity.ts'
import type { Db } from './db.ts'
import type { Events } from './events.ts'
import type { Holds } from './holds.ts'
import type { Logger } from './log.ts'
import { AdminOnly, Hidden } from './model-edit.ts'
import type { Reader } from './read.ts'
import type { View } from './visibility.ts'

/** Whether a person releases what is held on a blueprint: an admin, or someone in its vetting audience who holds access.values. Never an agent: a release is a decision. */
export function mayRelease(identity: Identity, view: View, blueprint: string): boolean {
  return !identity.agent && identity.kind === 'user' && (identity.admin || (view.vets(blueprint) && identity.permissions.includes('access.values')))
}

/** An audience a release names that the policy does not hold. */
export class UnknownAudience extends Error {}

export interface VettingDeps {
  db: Db
  holds: Holds
  reader: Reader
  events: Events
  policy: () => AccessPolicy
  log: Logger
}

export class Vetting {
  private readonly deps: VettingDeps

  constructor(deps: VettingDeps) {
    this.deps = deps
  }

  /**
   * Releases one held entity as this person: to everyone its blueprint lets
   * in (`to` null), or to the audiences named. False when it changed nothing:
   * not held, or released the same way already. Refused for an agent, for
   * someone who may not release it, and for an audience the policy lacks.
   */
  async release(identity: Identity, view: View, at: EntityRef, to: string[] | null, actor: string | null = null): Promise<{ released: boolean; to: string[] | null }> {
    if (identity.agent) {
      this.deps.log.info('release refused: an agent never releases a held entity', { actor: identity.name, agent: identity.agent, ...at })
      throw new AdminOnly('An agent never releases a held entity: a person decides what is vetted')
    }
    const policy = this.deps.policy()
    const hold = holdOn(policy, at.blueprint)
    const entity = await this.deps.reader.get(at)
    if (!hold || !entity || !view.seesEntity(at)) throw new Hidden(`Unknown entity "${at.blueprint}:${at.key}"`)
    if (!mayRelease(identity, view, at.blueprint)) {
      this.deps.log.info('release refused: not an admin, or not a vetting member who holds access.values', { actor: identity.name, ...at, audience: hold.audience })
      throw new AdminOnly(`Only an admin, or someone in the audience "${hold.audience}" who holds access.values, releases what is held on ${at.blueprint}`)
    }
    const known = new Set(policy.audiences.map((a) => a.id))
    const unknown = (to ?? []).filter((a) => !known.has(a))
    if (unknown.length) throw new UnknownAudience(`No audience ${unknown.map((a) => `"${a}"`).join(', ')}`)
    const released = await this.deps.holds.release(at, to, identity.name, entity.fields)
    if (!released) {
      this.deps.log.info('release changed nothing: not held, or released the same way already', { actor: identity.name, ...at })
      return { released: false, to }
    }
    await record(this.deps.db, 'access.released', at, null, actor, { to: released.to ?? 'everyone', heldAt: released.heldAt })
    this.deps.log.info('held entity released', { actor: identity.name, ...at, to: released.to ?? 'everyone' })
    // Who sees it moved: every open page asks again, and every kept answer is built again.
    this.deps.events.emit({ type: 'access' })
    this.deps.events.emit({ type: 'entity', blueprint: at.blueprint, key: at.key, titled: true })
    return { released: true, to: released.to }
  }
}
