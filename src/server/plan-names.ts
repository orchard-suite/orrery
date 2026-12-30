import type { Entity, EntityRef } from '../shared/model.ts'
import { entityId } from '../shared/model.ts'
import { inSentence, type PlannedName } from '../shared/planned.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import type { Reader } from './read.ts'
import type { View } from './visibility.ts'

export interface PlanNamesDeps {
  db: Db
  blueprints: Blueprints
  reader: Pick<Reader, 'hydrated'>
  log: Logger
}

/**
 * Names, from the catalog, what a plan could give only an id for. A thing is
 * known by an id when it is its key, or the value of a field the model marks
 * `identifies`; a key wins over a field. It is read as the plan is read, as
 * its reader, so a thing the catalog learns of after the run was asked is
 * named too, and nothing is said of one the reader may not see. Where an id
 * finds several things, it is named only when they all have one title.
 */
export class PlanNames {
  private readonly deps: PlanNamesDeps

  constructor(deps: PlanNamesDeps) {
    this.deps = deps
  }

  /** Each of these ids the reader's catalog can name, by the id as it was given. */
  async of(ids: readonly string[], view: View): Promise<Map<string, PlannedName>> {
    const out = new Map<string, PlannedName>()
    if (!ids.length) return out
    const lower = new Map(ids.map((id) => [id, id.toLowerCase()]))
    const kinds = this.deps.blueprints.list().filter((b) => view.seesSome(b.id))
    const byKey = await this.deps.db.query<EntityRef>(`SELECT blueprint, key FROM entities WHERE blueprint = ANY($1) AND key = ANY($2) AND state IN ('active', 'missing')`, [kinds.map((b) => b.id), [...new Set([...lower].flat())]])
    const found = group(await this.seen(byKey.rows, view), (e) => [e.key])
    const left = [...new Set(lower.values())].filter((id) => !found.has(id))
    if (left.length) {
      for (const bp of kinds) {
        for (const field of Object.keys(bp.fields).filter((f) => bp.fields[f]!.identifies)) {
          const rows = await this.deps.db.query<EntityRef>('SELECT blueprint, key FROM derived WHERE blueprint = $1 AND lower(fields->>$2) = ANY($3)', [bp.id, field, left])
          // The value is read off the entity as the reader sees it: one kept from them finds nothing.
          group(await this.seen(rows.rows, view), (e) => (typeof e.fields[field] === 'string' ? [e.fields[field]] : []), found)
        }
      }
    }
    let several = 0
    for (const [id, l] of lower) {
      const things = found.get(l) ?? []
      const first = things[0]
      if (!first) continue
      if (things.some((e) => e.title !== first.title)) {
        several++
        continue
      }
      const kind = this.deps.blueprints.get(first.blueprint)
      out.set(id, { title: first.title, entity: entityId(first), ...(first.icon ? { icon: first.icon } : {}), ...(kind ? { about: inSentence(kind.title) } : {}) })
    }
    this.deps.log.debug('what a plan named by id was looked up in the catalog', { ids: ids.length, named: out.size, several })
    return out
  }

  /** These entities as the reader sees them, in the catalog's order of kinds, each kind by key. */
  private async seen(refs: EntityRef[], view: View): Promise<Entity[]> {
    const order = new Map(this.deps.blueprints.list().map((b, i) => [b.id, i]))
    const shown = (await this.deps.reader.hydrated(refs.filter((r) => view.seesEntity(r)))).flatMap((e) => view.entity(e) ?? [])
    return shown.sort((a, b) => order.get(a.blueprint)! - order.get(b.blueprint)! || (a.key < b.key ? -1 : 1))
  }
}

/** The entities by each id they are known by, in lower case, added to `into`. */
function group(entities: Entity[], idsOf: (e: Entity) => string[], into = new Map<string, Entity[]>()): Map<string, Entity[]> {
  for (const e of entities) for (const id of idsOf(e)) into.set(id.toLowerCase(), [...(into.get(id.toLowerCase()) ?? []), e])
  return into
}
