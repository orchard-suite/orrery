// The net under the re-link passes (`rules.ts`): every link the hub computes,
// compared inside the database with what its rule or its path says it is now.
// Only the keys of what differs leave the database, so a look that finds
// nothing wrong costs a few reads of the links, not a read of the estate.
//
// It only names what may be wrong. The passes' own code works each of those
// out again and mends it, so the two never have to agree on more than which
// entities to look at: naming one too many costs a read, and what it must
// never do is miss one. It reads the values the deriver stored; an entity
// whose stored row is behind is on the derive queue, and the pass that follows
// deriving it links it.
//
// Every statement runs on one connection, in one transaction, over scratch
// tables that go as it ends. Entities, blueprints, relations, and sources are
// numbers there, so the walks join and sort no text: an entity's number is its
// place in the order of the ids, so a walk that keeps the first of several
// ends compares numbers. The links are read once, with their ends by number
// and whether each wins its relation between two entities that are not
// deleted, as `stepsAlong` in `links.ts` reads them. A path is walked once for
// every relation of a blueprint that starts with the same steps.

import type pg from 'pg'
import { parsePath } from '../shared/filter.ts'
import { SOURCE_STANDING, inheritCases, type RelationDef } from '../shared/model.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import type { Query } from './query.ts'
import { RELATION_LAYERS } from './read.ts'

/** One inherited relation, and how the entity a fixed case names is called now. */
export interface NetInherited {
  blueprint: string
  relation: string
  def: RelationDef
  source: string
  /** By case, the key of its fixed target, or null for a case that follows a path. */
  targets: (string | null)[]
}

/** One side of a rule: the blueprint, and the path from an entity to the value it matches on. */
export interface NetSide {
  blueprint: string
  path: string[]
}

export interface NetRule {
  source: string
  many: boolean
  from: NetSide
  to: NetSide
}

export interface Wrong {
  /** By the source of an inherited relation, the keys whose links may be wrong. Null is every entity: it could not be told here. */
  inherited: Map<string, string[] | null>
  /** The sources of the rules whose links may be wrong. */
  rules: Set<string>
}

/** The parts every entity has, as `valueAt` in `rules.ts` reads them before any field. */
const PARTS = new Set(['key', 'title', 'state', 'owner'])
/** A step JSON's own path reads another way than a JavaScript object does. */
const ODD_STEP = /^-?\d+$|^length$/

/** Whether what a side matches on can be read from what is stored: not the live facts of the hub's own sources, laid over as they are read. */
const stored = (side: NetSide): boolean => !SOURCE_STANDING.includes(side.blueprint) && !side.path.some((s) => ODD_STEP.test(s))

/** Numbers names as they come: each name once. */
class Numbers {
  private readonly held = new Map<string, number>()
  of(name: string): number {
    let n = this.held.get(name)
    if (n === undefined) this.held.set(name, (n = this.held.size))
    return n
  }
  names(): string[] {
    return [...this.held.keys()]
  }
}

/** The layers a link may sit in, lowest first, as an array. Read when asked: `read.ts` imports what imports this. */
const layers = () => `'{${RELATION_LAYERS.join(',')}}'::text[]`

/** The links that may be other than what these rules and inherited relations work out now. */
export function wrongLinks(db: Db, blueprints: Blueprints, query: Query, inherited: readonly NetInherited[], rules: readonly NetRule[]): Promise<Wrong> {
  return db.tx(async (c) => {
    // The walks hash whole relations: in memory, on this transaction alone. Each statement joins in the order it is written,
    // smallest first: a scratch table's columns say too little of one another for the planner to find it.
    await c.query(`SET LOCAL work_mem = '64MB'`)
    await c.query('SET LOCAL join_collapse_limit = 1')
    // Every join here is of whole tables on numbers: hashed, never sorted, so all the planner needs is which is the smaller.
    await c.query('SET LOCAL default_statistics_target = 1')
    await c.query('SET LOCAL enable_mergejoin = off')
    await c.query('SET LOCAL enable_nestloop = off')
    // Reading the three tables whole is most of the look, and Postgres shares that out where it is told a share costs nothing.
    await c.query('SET LOCAL parallel_setup_cost = 0')
    await c.query('SET LOCAL parallel_tuple_cost = 0')
    const kinds = new Numbers()
    const names = new Numbers()
    const sources = new Numbers()
    const [holders, holds] = blueprints.definedRelations()
    for (const [i, holder] of holders.entries()) {
      kinds.of(holder)
      names.of(holds[i]!)
    }
    for (const d of inherited) {
      kinds.of(d.blueprint)
      kinds.of(d.def.target)
      names.of(d.relation)
      sources.of(d.source)
    }
    for (const r of rules) {
      kinds.of(r.from.blueprint)
      kinds.of(r.to.blueprint)
      sources.of(r.source)
    }
    await c.query(
      `CREATE TEMP TABLE net_entities ON COMMIT DROP AS
       SELECT (row_number() OVER (ORDER BY e.blueprint, e.key))::int AS id, k.kind, e.blueprint, e.key, e.state = 'active' AS active
       FROM entities e LEFT JOIN (SELECT name, (ord - 1)::int AS kind FROM unnest($1::text[]) WITH ORDINALITY AS k(name, ord)) k ON k.name = e.blueprint WHERE e.state <> 'deleted'`,
      [kinds.names()],
    )
    await c.query('ANALYZE net_entities')
    // Every link, its ends by number where they are not deleted. `defined` says its blueprint still defines the relation: a link of one it no longer defines is stepped along by nothing.
    await c.query(
      `CREATE TEMP TABLE net_links ON COMMIT DROP AS
       SELECT n.relation, s.kind, array_position(${layers()}, r.layer) AS layer, o.source, s.id AS holder, t.id AS target, t.kind AS target_kind, CASE WHEN s.id IS NULL THEN r.key END AS gone, d.blueprint IS NOT NULL AS defined
       FROM relations r
         LEFT JOIN (SELECT name, (ord - 1)::int AS relation FROM unnest($1::text[]) WITH ORDINALITY AS n(name, ord)) n ON n.name = r.relation
         LEFT JOIN (SELECT name, (ord - 1)::int AS source FROM unnest($2::text[]) WITH ORDINALITY AS o(name, ord)) o ON o.name = r.source AND r.layer IN ('rule', 'inherited')
         LEFT JOIN unnest($3::text[], $4::text[]) AS d(blueprint, relation) ON d.blueprint = r.blueprint AND d.relation = r.relation
         LEFT JOIN net_entities s ON s.key = r.key AND s.blueprint = r.blueprint
         LEFT JOIN net_entities t ON t.key = r.target_key AND t.blueprint = r.target_blueprint`,
      [names.names(), sources.names(), holders, holds],
    )
    const wrong: Wrong = { inherited: new Map(), rules: new Set() }
    await inheritedWrong(c, query, inherited, { kinds, names, sources }, wrong)
    await rulesWrong(c, rules, sources, wrong)
    return wrong
  })
}

/** One step of a path, shared by every path of the blueprint that starts with the same steps. */
interface Node {
  node: number
  parent: number
  depth: number
  relation: string
  incoming: boolean
  from: string | null
}

async function inheritedWrong(c: pg.PoolClient, query: Query, all: readonly NetInherited[], by: { kinds: Numbers; names: Numbers; sources: Numbers }, wrong: Wrong): Promise<void> {
  const roots = new Map<string, number>()
  const nodes = new Map<string, Node>()
  let last = 0
  const defs: NetInherited[] = []
  const cases: { def: number; ord: number; node: number | null; target: string | null; asks: boolean }[] = []
  const asks: { at: number; blueprint: string; when: NonNullable<ReturnType<typeof inheritCases>[number]['when']> }[] = []
  for (const d of all) {
    const list = inheritCases(d.def)
    let hops
    try {
      hops = list.map((one) => (one.path ? parsePath(one.path) : null))
    } catch {
      wrong.inherited.set(d.source, null)
      continue
    }
    if (SOURCE_STANDING.includes(d.blueprint) && list.some((one) => one.when)) {
      wrong.inherited.set(d.source, null)
      continue
    }
    const def = defs.push(d) - 1
    for (const [ord, one] of list.entries()) {
      let node: number | null = null
      if (hops[ord]) {
        let at = roots.get(d.blueprint)
        if (at === undefined) roots.set(d.blueprint, (at = ++last))
        for (const [i, hop] of hops[ord].entries()) {
          const name = `${at}\n${hop.incoming ? 1 : 0}\n${hop.from ?? ''}\n${hop.relation}`
          let step = nodes.get(name)
          if (!step) nodes.set(name, (step = { node: ++last, parent: at, depth: i + 1, relation: hop.relation, incoming: hop.incoming, from: hop.from }))
          at = step.node
        }
        node = at
      }
      if (one.when) asks.push({ at: cases.length, blueprint: d.blueprint, when: one.when })
      cases.push({ def, ord, node, target: d.targets[ord] ?? null, asks: !!one.when })
    }
  }
  if (!defs.length) return

  const steps = [...nodes.values()]
  // The links a path steps along: the one that wins its relation, whatever became of what a higher one points at.
  // Few relations of a kind are written in more than one layer: only those have a link to beat.
  await c.query(
    `CREATE TEMP TABLE net_steps ON COMMIT DROP AS
     WITH several AS (SELECT kind, relation FROM net_links WHERE holder IS NOT NULL GROUP BY kind, relation HAVING min(layer) < max(layer)),
       top AS (SELECT l.holder, l.relation, max(l.layer) AS layer FROM several s JOIN net_links l ON l.kind = s.kind AND l.relation = s.relation WHERE l.holder IS NOT NULL GROUP BY l.holder, l.relation HAVING min(l.layer) < max(l.layer))
     SELECT l.relation, l.kind, l.holder, l.target, l.target_kind FROM net_links l LEFT JOIN top ON top.holder = l.holder AND top.relation = l.relation
     WHERE l.holder IS NOT NULL AND l.target IS NOT NULL AND l.defined AND l.relation = ANY($1::int[]) AND (top.layer IS NULL OR top.layer = l.layer)`,
    [[...new Set(steps.map((s) => by.names.of(s.relation)))]],
  )
  await c.query('ANALYZE net_steps')
  const rootKind = new Map([...roots].map(([blueprint, root]) => [root, by.kinds.of(blueprint)]))
  // `kind` is what an incoming step must come from, where it says. `root` is the kind a first step leaves.
  await c.query('CREATE TEMP TABLE net_nodes ON COMMIT DROP AS SELECT * FROM unnest($1::int[], $2::int[], $3::int[], $4::int[], $5::boolean[], $6::int[], $7::int[]) AS n(node, parent, depth, relation, incoming, kind, root)', [
    steps.map((s) => s.node), steps.map((s) => s.parent), steps.map((s) => s.depth), steps.map((s) => by.names.of(s.relation)), steps.map((s) => s.incoming), steps.map((s) => (s.from === null ? null : by.kinds.of(s.from))), steps.map((s) => rootKind.get(s.parent) ?? null),
  ])
  // Where each path's steps lead, a depth at a time. `path` is the way taken: the first of several ends is the one whose path comes first, entity by entity.
  await c.query(
    `CREATE TEMP TABLE net_walk ON COMMIT DROP AS
     SELECT n.node, l.holder AS start, ARRAY[l.target] AS path, l.target AS at, l.target_kind AS kind FROM net_nodes n JOIN net_steps l ON l.relation = n.relation AND l.kind = n.root WHERE NOT n.incoming
     UNION ALL
     SELECT n.node, l.target, ARRAY[l.holder], l.holder, l.kind FROM net_nodes n JOIN net_steps l ON l.relation = n.relation AND l.target_kind = n.root WHERE n.incoming AND (n.kind IS NULL OR n.kind = l.kind)`,
  )
  const depth = steps.reduce((most, s) => Math.max(most, s.depth), 0)
  for (let d = 2; d <= depth; d++) {
    await c.query('ANALYZE net_walk')
    const ways = [
      { incoming: false, sql: 'SELECT n.node, w.start, w.path || l.target AS path, l.target AS at, l.target_kind AS kind FROM net_nodes n JOIN net_walk w ON w.node = n.parent JOIN net_steps l ON l.relation = n.relation AND l.holder = w.at WHERE n.depth = $1 AND NOT n.incoming' },
      { incoming: true, sql: 'SELECT n.node, w.start, w.path || l.holder AS path, l.holder AS at, l.kind FROM net_nodes n JOIN net_walk w ON w.node = n.parent JOIN net_steps l ON l.relation = n.relation AND l.target = w.at WHERE n.depth = $1 AND n.incoming AND (n.kind IS NULL OR n.kind = l.kind)' },
    ].filter((way) => steps.some((s) => s.depth === d && s.incoming === way.incoming))
    // Two ways to one entity are one, by the first of them.
    await c.query(`INSERT INTO net_walk SELECT node, start, min(path), at, min(kind) FROM (${ways.map((way) => way.sql).join(' UNION ALL ')}) s GROUP BY node, start, at`, [d])
  }

  await c.query('CREATE TEMP TABLE net_defs ON COMMIT DROP AS SELECT * FROM unnest($1::int[], $2::int[], $3::int[], $4::int[], $5::boolean[], $6::int[]) AS d(def, kind, relation, target, many, source)', [
    defs.map((_, i) => i), defs.map((d) => by.kinds.of(d.blueprint)), defs.map((d) => by.names.of(d.relation)), defs.map((d) => by.kinds.of(d.def.target)), defs.map((d) => !!d.def.many), defs.map((d) => by.sources.of(d.source)),
  ])
  await c.query(
    `CREATE TEMP TABLE net_cases ON COMMIT DROP AS SELECT k.at, k.def, k.ord, k.node, e.id AS fixed, k.asks
     FROM unnest($1::int[], $2::int[], $3::int[], $4::int[], $5::text[], $6::boolean[]) AS k(at, def, ord, node, target, asks) JOIN net_defs d ON d.def = k.def
       LEFT JOIN net_entities e ON e.kind = d.target AND e.key = k.target`,
    [cases.map((_, i) => i), cases.map((k) => k.def), cases.map((k) => k.ord), cases.map((k) => k.node), cases.map((k) => k.target), cases.map((k) => k.asks)],
  )
  // Which entities each case's condition holds of, by the one SQL reading of a filter.
  await c.query('CREATE TEMP TABLE net_fits (at INT NOT NULL, start INT NOT NULL) ON COMMIT DROP')
  if (asks.length) {
    const given: unknown[] = []
    const each = asks.map((ask) => {
      const { sql, values } = query.keysOf(ask.blueprint, ask.when)
      const before = given.length
      given.push(...values)
      return `SELECT ${ask.at} AS at, ${by.kinds.of(ask.blueprint)} AS kind, m.key FROM (${sql.replace(/\$(\d+)/g, (_, n: string) => `$${Number(n) + before}`)}) m`
    })
    await c.query(`INSERT INTO net_fits SELECT f.at, n.id FROM (${each.join(' UNION ALL ')}) f JOIN net_entities n ON n.kind = f.kind AND n.key = f.key`, given)
  }
  await c.query('ANALYZE net_walk')
  const differs = await c.query<{ def: number; key: string }>(
    `WITH reached AS (
        SELECT k.def, k.ord, k.at AS kase, k.asks, d.many, w.start, w.path, w.at FROM net_cases k JOIN net_defs d ON d.def = k.def JOIN net_walk w ON w.node = k.node AND w.kind = d.target
        UNION ALL
        SELECT k.def, k.ord, k.at, k.asks, d.many, e.id, '{}'::int[], k.fixed FROM net_cases k JOIN net_defs d ON d.def = k.def JOIN net_entities e ON e.kind = d.kind WHERE k.fixed IS NOT NULL),
      fits AS (SELECT r.* FROM reached r WHERE NOT r.asks OR EXISTS (SELECT 1 FROM net_fits f WHERE f.at = r.kase AND f.start = r.start)),
      placed AS (SELECT def, start, at, rank() OVER (PARTITION BY def, start ORDER BY ord, CASE WHEN many THEN NULL ELSE path END) AS place FROM fits),
      -- An entity whose relation is set by a rule, a source, a person, or git keeps what it has.
      direct AS (SELECT DISTINCT d.def, l.holder FROM net_defs d JOIN net_links l ON l.kind = d.kind AND l.relation = d.relation WHERE l.layer > 1),
      wanted AS (SELECT p.def, p.start, p.at FROM placed p WHERE p.place = 1 AND NOT EXISTS (SELECT 1 FROM direct x WHERE x.def = p.def AND x.holder = p.start)),
      held AS (SELECT d.def, l.holder, l.target, l.gone FROM net_defs d JOIN net_links l ON l.source = d.source),
      differs AS (SELECT coalesce(w.def, h.def) AS def, coalesce(w.start, h.holder) AS id, h.gone FROM wanted w FULL JOIN held h ON h.def = w.def AND h.holder = w.start AND h.target = w.at WHERE w.def IS NULL OR h.def IS NULL)
     SELECT DISTINCT x.def, coalesce(x.gone, e.key) AS key FROM differs x LEFT JOIN net_entities e ON e.id = x.id`,
  )
  for (const r of differs.rows) {
    const source = defs[r.def]!.source
    const keys = wrong.inherited.get(source)
    if (keys) keys.push(r.key)
    else wrong.inherited.set(source, [r.key])
  }
}

/** Steps as Postgres writes an array of text. */
const arrayOf = (steps: readonly string[]): string => `{${steps.map((s) => `"${s.replace(/["\\]/g, '\\$&')}"`).join(',')}}`

async function rulesWrong(c: pg.PoolClient, all: readonly NetRule[], sources: Numbers, wrong: Wrong): Promise<void> {
  const rules: { rule: NetRule; from: number; to: number }[] = []
  const sides = new Map<string, { side: number } & NetSide>()
  const sideOf = (s: NetSide): number => {
    // `fields.x` and `x` are one value.
    const path = s.path[0] === 'fields' ? s.path : PARTS.has(s.path[0]!) ? s.path : ['fields', ...s.path]
    const name = [s.blueprint, ...path].join('\u0000')
    let held = sides.get(name)
    if (!held) sides.set(name, (held = { side: sides.size, blueprint: s.blueprint, path }))
    return held.side
  }
  for (const rule of all) {
    if (!stored(rule.from) || !stored(rule.to) || (rule.from.path[0] === 'fields' && rule.from.path.length === 1) || (rule.to.path[0] === 'fields' && rule.to.path.length === 1)) wrong.rules.add(rule.source)
    else rules.push({ rule, from: sideOf(rule.from), to: sideOf(rule.to) })
  }
  if (!rules.length) return
  const fields = [...sides.values()].filter((s) => !PARTS.has(s.path[0]!))
  // The stored fields a side matches on: read out of each row where the row is read, and only then put to its entity's number.
  // `lax $[*]` gives a list's members each with its place and one value alone as itself, as `evaluateRule` reads them.
  await c.query(
    `CREATE TEMP TABLE net_values ON COMMIT DROP AS
     SELECT s.side, n.id, m.ord::int AS ord, m.v
     FROM unnest($1::int[], $2::text[], $3::text[]) AS s(side, blueprint, path) JOIN derived d ON d.blueprint = s.blueprint
       CROSS JOIN LATERAL jsonb_path_query(d.fields #> s.path::text[], 'lax $[*]') WITH ORDINALITY AS m(v, ord)
       JOIN net_entities n ON n.key = d.key AND n.blueprint = d.blueprint
     WHERE jsonb_typeof(m.v) <> 'null'`,
    [fields.map((s) => s.side), fields.map((s) => s.blueprint), fields.map((s) => arrayOf(s.path.slice(1)))],
  )
  // The parts every entity has. One steps no further: a path past it reads nothing, as it does in a pass.
  for (const part of PARTS) {
    const read = [...sides.values()].filter((s) => s.path[0] === part && s.path.length === 1)
    if (!read.length) continue
    await c.query(
      `INSERT INTO net_values SELECT s.side, n.id, 1, to_jsonb(${part === 'key' ? 'n.key' : `e.${part}`})
       FROM net_entities n JOIN unnest($1::int[], $2::text[]) AS s(side, blueprint) ON s.blueprint = n.blueprint${part === 'key' ? '' : ' JOIN entities e ON e.key = n.key AND e.blueprint = n.blueprint'}`,
      [read.map((s) => s.side), read.map((s) => s.blueprint)],
    )
  }
  const differs = await c.query<{ rule: number }>(
    `WITH rules AS MATERIALIZED (SELECT * FROM unnest($1::int[], $2::int[], $3::boolean[], $4::int[], $5::int[]) AS r(rule, source, many, from_side, to_side)),
      found AS (SELECT r.rule, r.many, s.id AS holder, s.ord, t.id AS target FROM rules r JOIN net_values s ON s.side = r.from_side JOIN net_values t ON t.side = r.to_side AND t.v = s.v),
      -- A relation that holds one target takes what the first member that finds anything finds, and only where that is one, or one still seen.
      first AS (SELECT DISTINCT rule, many, holder, target FROM (SELECT f.*, CASE WHEN many THEN 1 ELSE rank() OVER (PARTITION BY rule, holder ORDER BY ord) END AS place FROM found f) f WHERE place = 1),
      counted AS (SELECT f.rule, f.many, f.holder, f.target, e.active, count(*) OVER (PARTITION BY f.rule, f.holder) AS n, count(*) FILTER (WHERE e.active) OVER (PARTITION BY f.rule, f.holder) AS seen FROM first f JOIN net_entities e ON e.id = f.target),
      wanted AS (SELECT rule, holder, target FROM counted WHERE many OR n = 1 OR (seen = 1 AND active)),
      held AS (SELECT r.rule, l.holder, l.target FROM rules r JOIN net_links l ON l.source = r.source)
     SELECT DISTINCT coalesce(w.rule, h.rule) AS rule FROM wanted w FULL JOIN held h ON h.rule = w.rule AND h.holder = w.holder AND h.target = w.target WHERE w.rule IS NULL OR h.rule IS NULL`,
    [rules.map((_, i) => i), rules.map((r) => sources.of(r.rule.source)), rules.map((r) => r.rule.many), rules.map((r) => r.from), rules.map((r) => r.to)],
  )
  for (const r of differs.rows) wrong.rules.add(rules[r.rule]!.rule.source)
}
