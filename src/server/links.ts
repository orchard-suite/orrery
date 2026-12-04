// The links a relation path steps along, read from the relations table alone:
// only the link that wins its relation counts, and only between entities that
// are not deleted. What a walk needs that reads no value, such as what a
// person owns or where an inherited relation ends, reads through it.

import { parseEntityId, type EntityRef } from '../shared/model.ts'
import type { Hop } from '../shared/filter.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import { ABOVE } from './read.ts'

/** Who links to whom along one hop: [the entity of the step before, the entity the hop reaches]. */
export type Step = readonly [string, string]

/** One hop to step along: `forward` from each of `ids` as an entity of the step before, `back` to each of `ids` as an entity the hop reaches. */
export interface StepAsk {
  hop: Hop
  way: 'forward' | 'back'
  ids: readonly string[]
}

/**
 * The links one hop steps along, where it does: `forward` from each of `ids`
 * as an entity of the step before, `back` to each of `ids` as an entity the
 * hop reaches. In the order of what each reaches, so a walk that keeps the
 * first of several ends keeps the same one each time.
 */
export async function stepsAlong(db: Db, blueprints: Blueprints, hop: Hop, way: 'forward' | 'back', ids: string[]): Promise<Step[]> {
  return (await stepsAlongMany(db, blueprints, [{ hop, way, ids }]))[0]!
}

/** The asks that read one relation from one side: one part of the statement. */
interface Group {
  hop: Hop
  atHolder: boolean
  ids: Set<string>
  holders: Set<string>
  asks: { at: number; ids: Set<string>; holders: Set<string> }[]
}

/**
 * The links of many hops at once, by ask, each as `stepsAlong` gives it. Asks
 * that read the same relation from the same side are one part, over every id
 * and holder they name, and every part is read in one statement whose shape
 * is the same however many parts it holds: a walk reads each depth in one
 * statement, on one connection, however many paths and relations it steps
 * along, and the statement costs no more to plan for more of them.
 */
export async function stepsAlongMany(db: Db, blueprints: Blueprints, asks: readonly StepAsk[]): Promise<Step[][]> {
  const list = blueprints.list()
  const groups = new Map<string, Group>()
  for (const [at, ask] of asks.entries()) {
    if (!ask.ids.length) continue
    const { hop, way } = ask
    const holders = new Set(list.filter((bp) => !!bp.relations[hop.relation] && (!hop.incoming || !hop.from || bp.id === hop.from)).map((bp) => bp.id))
    if (!holders.size) continue
    // An incoming hop steps from what a link points at to what holds it; an outgoing one the other way.
    const atHolder = hop.incoming ? way === 'back' : way === 'forward'
    const key = `${hop.relation}\n${hop.incoming ? 1 : 0}\n${atHolder ? 1 : 0}`
    let group = groups.get(key)
    if (!group) groups.set(key, (group = { hop, atHolder, ids: new Set(), holders: new Set(), asks: [] }))
    for (const id of ask.ids) group.ids.add(id)
    for (const h of holders) group.holders.add(h)
    group.asks.push({ at, ids: new Set(ask.ids), holders })
  }
  const out: Step[][] = asks.map(() => [])
  // One statement, its shape the same however many hops it reads: each group is a part, numbered so its rows are told
  // apart and come in the order its hop reaches them, and a part is looked up by the side it is asked from.
  const read: Group[] = []
  const asked: { part: number[]; blueprint: string[]; key: string[] } = { part: [], blueprint: [], key: [] }
  const parts: { relation: string[]; incoming: boolean[]; atHolder: boolean[] } = { relation: [], incoming: [], atHolder: [] }
  const held: { part: number[]; blueprint: string[] } = { part: [], blueprint: [] }
  for (const g of groups.values()) {
    const refs = [...g.ids].map((id) => parseEntityId(id)).filter((r): r is EntityRef => !!r)
    if (!refs.length) continue
    const part = read.length
    read.push(g)
    for (const r of refs) {
      asked.part.push(part)
      asked.blueprint.push(r.blueprint)
      asked.key.push(r.key)
    }
    parts.relation.push(g.hop.relation)
    parts.incoming.push(!!g.hop.incoming)
    parts.atHolder.push(g.atHolder)
    for (const h of g.holders) {
      held.part.push(part)
      held.blueprint.push(h)
    }
  }
  if (!read.length) return out
  const rows = await db.query<{ part: number; blueprint: string; key: string; target_blueprint: string; target_key: string }>(
    `WITH asked AS (SELECT * FROM unnest($1::int[], $2::text[], $3::text[]) AS a(part, blueprint, key)),
       part AS (SELECT ord - 1 AS part, relation, incoming, at_holder FROM unnest($4::text[], $5::boolean[], $6::boolean[]) WITH ORDINALITY AS p(relation, incoming, at_holder, ord)),
       held AS (SELECT * FROM unnest($7::int[], $8::text[]) AS h(part, blueprint)),
       step AS (
         SELECT a.part, r.blueprint, r.key, r.relation, r.layer, r.target_blueprint, r.target_key FROM asked a JOIN part p ON p.part = a.part AND p.at_holder
           JOIN relations r ON r.blueprint = a.blueprint AND r.key = a.key AND r.relation = p.relation
         UNION ALL
         SELECT a.part, r.blueprint, r.key, r.relation, r.layer, r.target_blueprint, r.target_key FROM asked a JOIN part p ON p.part = a.part AND NOT p.at_holder
           JOIN relations r ON r.target_blueprint = a.blueprint AND r.target_key = a.key AND r.relation = p.relation
       )
     SELECT DISTINCT r.part, r.blueprint, r.key, r.target_blueprint, r.target_key,
       CASE WHEN p.incoming THEN r.blueprint ELSE r.target_blueprint END AS reached_blueprint, CASE WHEN p.incoming THEN r.key ELSE r.target_key END AS reached_key
     FROM step r JOIN part p ON p.part = r.part
       JOIN held h ON h.part = r.part AND h.blueprint = r.blueprint
       JOIN entities s ON s.blueprint = r.blueprint AND s.key = r.key AND s.state <> 'deleted'
       JOIN entities t ON t.blueprint = r.target_blueprint AND t.key = r.target_key AND t.state <> 'deleted'
     WHERE NOT EXISTS (SELECT 1 FROM relations w WHERE w.blueprint = r.blueprint AND w.key = r.key AND w.relation = r.relation AND w.layer = ANY(${ABOVE}))
     ORDER BY r.part, reached_blueprint, reached_key`,
    [asked.part, asked.blueprint, asked.key, parts.relation, parts.incoming, parts.atHolder, held.part, held.blueprint],
  )
  for (const r of rows.rows) {
    const g = read[r.part]!
    const holder = `${r.blueprint}:${r.key}`
    const target = `${r.target_blueprint}:${r.target_key}`
    const asked = g.atHolder ? holder : target
    const step = g.hop.incoming ? ([target, holder] as const) : ([holder, target] as const)
    for (const a of g.asks) if (a.ids.has(asked) && a.holders.has(r.blueprint)) out[a.at]!.push(step)
  }
  return out
}

/** The ids at the end of `hops` from each of `starts`, by the start's id, each in the order `stepsAlong` reaches them. */
export async function reachAlong(db: Db, blueprints: Blueprints, starts: string[], hops: Hop[]): Promise<Map<string, string[]>> {
  let at = new Map(starts.map((id) => [id, [id]]))
  for (const hop of hops) {
    const here = [...new Set([...at.values()].flat())]
    const steps = await stepsAlong(db, blueprints, hop, 'forward', here)
    const next = new Map<string, string[]>()
    for (const [from, to] of steps) {
      const list = next.get(from)
      if (list) list.push(to)
      else next.set(from, [to])
    }
    at = new Map([...at].map(([start, ids]) => [start, [...new Set(ids.flatMap((id) => next.get(id) ?? []))]]))
  }
  return at
}
