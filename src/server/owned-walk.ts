// The walk of what people own, and its move as links come and go, run inside
// the database: the frontier, the walk, and the sets stay there, and only what
// a reader asks for leaves it. Every statement here runs on one connection, in
// one transaction, over scratch tables that connection keeps for itself and
// that empty as the transaction ends. `ownership.ts` decides when each runs.
//
// What is kept is cut at the first hop. A shared owner is an entity a person
// reaches in one hop, at a node of the paths' tree with nodes under it (a team
// they lead, a program they are in): what it reaches below that node is kept
// once, as its own root, however many people reach it. A person is a root too,
// and keeps only their first hop: what it ends on (what they own directly) and
// the shared owners it reaches (their steps at nodes with nodes under them). A
// person's set is their own root's and those of the shared owners they reach.
//
// A root reaches an entity at a node of its span when a live link of the
// node's hop joins it to an entity it reaches at the node's parent: the link
// that wins its relation, between two entities that are not deleted. A
// person's span is the first hop; a shared owner's is every node under its
// own. The steps are kept only at nodes with a node under them
// (`owned_steps`); what a root ends on is kept by entity (`owned`), with the
// roles of every owns path that ends at it, and the blueprints a path that
// opens them ends at it for.

import type pg from 'pg'
import type { Db } from './db.ts'
import { ABOVE } from './read.ts'

/** The paths' tree as the database walks it. */
export interface Shape {
  /** The person blueprint: each person's root is an entity of it. */
  person: string
  /** How many hops the deepest path takes. */
  depth: number
  nodes: { node: number; parent: number; depth: number; relation: string; incoming: boolean; branches: boolean; owning: boolean; ends: boolean }[]
  /** The roles of the owns paths that end at each node, each with the first path's place among the paths. */
  roles: { node: number; role: string; ord: number }[]
  /** The blueprints a path that opens them ends at each node for. */
  opens: { node: number; blueprint: string }[]
  /** The blueprints whose links a node's hop steps along: those that hold its relation, or only its `from` going in. */
  holders: { node: number; blueprint: string }[]
  /** The blueprints an entity a node ends at may be of. */
  reach: { node: number; blueprint: string }[]
  /** By the node a root starts at, the nodes it steps to. */
  span: { top: number; node: number }[]
  /** By the node a root starts at, the nodes whose ends are its own. */
  endsAt: { top: number; node: number }[]
}

/** One root a walk starts from: a person at node 0, or a shared owner at its first-hop node. */
export interface Root {
  id: string
  /** The node it starts at. */
  top: number
  blueprint: string
  key: string
}

/** One depth of a walk: how many hops and relations it read, from how many entities, the links it found, and how long it took. */
export interface DepthSaid {
  hops: number
  relations: number
  from: number
  links: number
  ms: number
}

/** One entity a root ends on. */
export interface OwnedRow {
  root: string
  blueprint: string
  key: string
  owns: boolean
  roles: string[]
  opens: string[]
}

/** A link a walk may step along: the one that wins its relation, between two entities that are not deleted. Read when asked: `read.ts` imports what imports this. */
const live = () => `NOT EXISTS (SELECT 1 FROM relations win WHERE win.blueprint = r.blueprint AND win.key = r.key AND win.relation = r.relation AND win.layer = ANY(${ABOVE}))
  AND EXISTS (SELECT 1 FROM entities es WHERE es.blueprint = r.blueprint AND es.key = r.key AND es.state <> 'deleted')
  AND EXISTS (SELECT 1 FROM entities et WHERE et.blueprint = r.target_blueprint AND et.key = r.target_key AND et.state <> 'deleted')`

/**
 * The two sides of a link a hop steps along: going out it steps from the
 * entity that holds the link to the one it points at, going in the other way.
 * `near` is the side at the node's parent, `far` the side the node reaches.
 */
const SIDES = {
  out: { incoming: 'false', near: { bp: 'r.blueprint', key: 'r.key' }, far: { bp: 'r.target_blueprint', key: 'r.target_key' } },
  in: { incoming: 'true', near: { bp: 'r.target_blueprint', key: 'r.target_key' }, far: { bp: 'r.blueprint', key: 'r.key' } },
} as const
type Way = (typeof SIDES)[keyof typeof SIDES]
const WAYS: Way[] = [SIDES.out, SIDES.in]

/** The scratch tables a connection keeps: each empties as the transaction that filled it ends. */
const SCRATCH = [
  'own_nodes (node INT PRIMARY KEY, parent INT NOT NULL, depth INT NOT NULL, relation TEXT NOT NULL, incoming BOOLEAN NOT NULL, branches BOOLEAN NOT NULL, owning BOOLEAN NOT NULL, ends BOOLEAN NOT NULL)',
  'own_roles (node INT NOT NULL, role TEXT NOT NULL, ord INT NOT NULL)',
  'own_opens (node INT NOT NULL, blueprint TEXT NOT NULL)',
  'own_holders (node INT NOT NULL, blueprint TEXT NOT NULL, PRIMARY KEY (node, blueprint))',
  // Each hop by where it starts, its relation and way, and the blueprint whose links it steps along: a link is read
  // once from what a root reaches at a node, and lands on every node it reaches, never read once a node.
  'own_hop (parent INT NOT NULL, relation TEXT NOT NULL, incoming BOOLEAN NOT NULL, blueprint TEXT NOT NULL, node INT NOT NULL, depth INT NOT NULL, ends BOOLEAN NOT NULL, PRIMARY KEY (parent, relation, incoming, blueprint, node))',
  'own_under (parent INT NOT NULL, relation TEXT NOT NULL, incoming BOOLEAN NOT NULL, depth INT NOT NULL, PRIMARY KEY (parent, relation, incoming))',
  'own_reach (node INT NOT NULL, blueprint TEXT NOT NULL, PRIMARY KEY (blueprint, node))',
  'own_span (top INT NOT NULL, node INT NOT NULL, PRIMARY KEY (top, node))',
  'own_endat (top INT NOT NULL, node INT NOT NULL, PRIMARY KEY (top, node))',
  'own_who (root BIGINT PRIMARY KEY, top INT NOT NULL, node INT NOT NULL, depth INT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL)',
  'own_walk (root BIGINT NOT NULL, depth INT NOT NULL, node INT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL)',
  'own_res (root BIGINT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL, owns BOOLEAN NOT NULL, roles TEXT[] NOT NULL, opens TEXT[] NOT NULL, PRIMARY KEY (root, blueprint, key))',
  'own_moved (blueprint TEXT NOT NULL, key TEXT NOT NULL, relation TEXT, target_blueprint TEXT, target_key TEXT)',
  'own_links (blueprint TEXT NOT NULL, key TEXT NOT NULL, relation TEXT NOT NULL, target_blueprint TEXT NOT NULL, target_key TEXT NOT NULL)',
  'own_chg (depth INT NOT NULL, root BIGINT NOT NULL, node INT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL)',
  'own_cand (root BIGINT NOT NULL, node INT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (root, node, blueprint, key))',
  'own_now (root BIGINT NOT NULL, node INT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (root, node, blueprint, key))',
  'own_pairs (root BIGINT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (root, blueprint, key))',
  'own_found (root BIGINT NOT NULL, node INT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL)',
  'own_ends (root BIGINT NOT NULL, blueprint TEXT NOT NULL, key TEXT NOT NULL, nodes INT[] NOT NULL)',
  'own_sig (nodes INT[] PRIMARY KEY, owns BOOLEAN NOT NULL, roles TEXT[] NOT NULL, opens TEXT[] NOT NULL)',
]

/** The scratch tables one walk fills: emptied before another walk in the same transaction. */
const WALKED = ['own_who', 'own_walk', 'own_res', 'own_ends', 'own_sig']

/** Connections that made the scratch tables already: a temporary table lives as long as its connection. */
const ready = new WeakSet<object>()

/**
 * Runs `work` in a transaction on `db`. A transaction that rolls back takes
 * the scratch tables it made with it, so its connection makes them again.
 */
export async function inTx<T>(db: Db, work: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  let used: pg.PoolClient | null = null
  try {
    return await db.tx((c) => {
      used = c
      return work(c)
    })
  } catch (error) {
    if (used) ready.delete(used)
    throw error
  }
}

/** Makes the scratch tables on this connection, once, and fills the tree into them for this transaction. */
export async function begin(c: pg.ClientBase, shape: Shape): Promise<void> {
  if (!ready.has(c)) {
    for (const t of SCRATCH) await c.query(`CREATE TEMP TABLE IF NOT EXISTS ${t} ON COMMIT DELETE ROWS`)
    await c.query('CREATE INDEX IF NOT EXISTS own_walk_at ON own_walk (depth)')
    await c.query('CREATE INDEX IF NOT EXISTS own_chg_at ON own_chg (depth)')
    await c.query('CREATE INDEX IF NOT EXISTS own_hop_by ON own_hop (relation, incoming, blueprint)')
    await c.query('CREATE INDEX IF NOT EXISTS own_pairs_of ON own_pairs (blueprint, key)')
    ready.add(c)
  }
  const n = shape.nodes
  await c.query('INSERT INTO own_nodes SELECT * FROM unnest($1::int[], $2::int[], $3::int[], $4::text[], $5::boolean[], $6::boolean[], $7::boolean[], $8::boolean[])', [
    n.map((x) => x.node),
    n.map((x) => x.parent),
    n.map((x) => x.depth),
    n.map((x) => x.relation),
    n.map((x) => x.incoming),
    n.map((x) => x.branches),
    n.map((x) => x.owning),
    n.map((x) => x.ends),
  ])
  await c.query('INSERT INTO own_roles SELECT * FROM unnest($1::int[], $2::text[], $3::int[])', [shape.roles.map((x) => x.node), shape.roles.map((x) => x.role), shape.roles.map((x) => x.ord)])
  await c.query('INSERT INTO own_opens SELECT * FROM unnest($1::int[], $2::text[])', [shape.opens.map((x) => x.node), shape.opens.map((x) => x.blueprint)])
  await c.query('INSERT INTO own_holders SELECT * FROM unnest($1::int[], $2::text[])', [shape.holders.map((x) => x.node), shape.holders.map((x) => x.blueprint)])
  await c.query('INSERT INTO own_reach SELECT * FROM unnest($1::int[], $2::text[])', [shape.reach.map((x) => x.node), shape.reach.map((x) => x.blueprint)])
  await c.query('INSERT INTO own_span SELECT * FROM unnest($1::int[], $2::int[])', [shape.span.map((x) => x.top), shape.span.map((x) => x.node)])
  await c.query('INSERT INTO own_endat SELECT * FROM unnest($1::int[], $2::int[])', [shape.endsAt.map((x) => x.top), shape.endsAt.map((x) => x.node)])
  await c.query('INSERT INTO own_hop SELECT n.parent, n.relation, n.incoming, h.blueprint, n.node, n.depth, n.ends FROM own_nodes n JOIN own_holders h ON h.node = n.node')
  await c.query('INSERT INTO own_under SELECT DISTINCT parent, relation, incoming, depth FROM own_nodes')
  await c.query('ANALYZE own_nodes, own_holders, own_hop, own_under, own_span, own_endat')
}

/** Empties what one walk filled, so another walk runs in the same transaction. */
export async function clear(c: pg.ClientBase): Promise<void> {
  await c.query(`TRUNCATE ${WALKED.join(', ')}`)
}

/** The depth of the node a root starts at. */
function depthOf(shape: Shape, top: number): number {
  return top === 0 ? 0 : shape.nodes.find((n) => n.node === top)!.depth
}

/**
 * Walks every root, each over its own span, a depth a statement for all of
 * them at once, into `own_walk`. What each depth read, for the log.
 */
export async function walk(c: pg.ClientBase, shape: Shape, roots: readonly Root[]): Promise<DepthSaid[]> {
  await c.query('INSERT INTO own_who SELECT * FROM unnest($1::bigint[], $2::int[], $3::int[], $4::int[], $5::text[], $6::text[]) ON CONFLICT DO NOTHING', [
    roots.map((r) => r.id),
    roots.map((r) => r.top),
    roots.map((r) => r.top),
    roots.map((r) => depthOf(shape, r.top)),
    roots.map((r) => r.blueprint),
    roots.map((r) => r.key),
  ])
  let from = (await c.query('INSERT INTO own_walk SELECT root, depth, node, blueprint, key FROM own_who')).rowCount ?? 0
  if (from > MEASURE_ABOVE) await c.query('ANALYZE own_who')
  const depths: DepthSaid[] = []
  const first = Math.min(...roots.map((r) => depthOf(shape, r.top))) + 1
  for (let d = first; d <= shape.depth; d++) {
    const began = performance.now()
    const parts = WAYS.map(
      (way) => `SELECT w.root, hp.node, ${way.far.bp} AS blueprint, ${way.far.key} AS key
        FROM own_walk w JOIN own_who o ON o.root = w.root
        JOIN own_under u ON u.parent = w.node AND u.depth = $1 AND u.incoming = ${way.incoming}
        JOIN relations r ON ${way.near.bp} = w.blueprint AND ${way.near.key} = w.key AND r.relation = u.relation
        JOIN own_hop hp ON hp.parent = u.parent AND hp.relation = u.relation AND hp.incoming = u.incoming AND hp.blueprint = r.blueprint
        JOIN own_span sp ON sp.top = o.top AND sp.node = hp.node
        WHERE w.depth = $1 - 1 AND ${live()}`,
    )
    const links = (await c.query(`INSERT INTO own_walk SELECT root, $1, node, blueprint, key FROM (${parts.join(' UNION ')}) AS s`, [d])).rowCount ?? 0
    // A temporary table has no measure the planner reads: a deep walk is planned on what it holds.
    if (links > MEASURE_ABOVE) await c.query('ANALYZE own_walk')
    const at = shape.nodes.filter((n) => n.depth === d)
    depths.push({ hops: at.length, relations: new Set(at.map((n) => `${n.incoming ? '<-' : ''}${n.relation}`)).size, from, links, ms: Math.round(performance.now() - began) })
    from = links
  }
  return depths
}

/**
 * What each entity a pair names is to its root, from the end nodes `ends`
 * reaches it at (`root, blueprint, key, nodes`), into `own_res`: owned, by
 * which roles, and opened for which blueprints. The few sets of nodes there
 * are are worked out once each, and each is measured before it is joined: a
 * join the planner guesses at runs a pair a set. How long `ends` took.
 */
async function settle(c: pg.ClientBase, ends: string): Promise<number> {
  const began = performance.now()
  const n = (await c.query(`INSERT INTO own_ends ${ends}`)).rowCount ?? 0
  const ms = Math.round(performance.now() - began)
  if (n > MEASURE_ABOVE) await c.query('ANALYZE own_ends')
  await c.query(`INSERT INTO own_sig SELECT s.nodes,
      EXISTS (SELECT 1 FROM own_nodes n WHERE n.node = ANY(s.nodes) AND n.owning),
      ARRAY(SELECT r.role FROM own_roles r WHERE r.node = ANY(s.nodes) GROUP BY r.role ORDER BY min(r.ord), r.role),
      ARRAY(SELECT DISTINCT o.blueprint FROM own_opens o WHERE o.node = ANY(s.nodes) ORDER BY 1)
    FROM (SELECT DISTINCT nodes FROM own_ends) s`)
  await c.query('ANALYZE own_sig')
  await c.query(`INSERT INTO own_res SELECT e.root, e.blueprint, e.key, s.owns, s.roles, s.opens FROM own_ends e JOIN own_sig s ON s.nodes = e.nodes
    WHERE s.owns OR cardinality(s.opens) > 0`)
  await c.query('ANALYZE own_res')
  return ms
}

/** What the walk in `own_walk` found, each root at its own end nodes, into `own_res`. */
export async function result(c: pg.ClientBase): Promise<void> {
  await settle(c, `SELECT w.root, w.blueprint, w.key, array_agg(DISTINCT w.node ORDER BY w.node) AS nodes
    FROM own_walk w JOIN own_who o ON o.root = w.root JOIN own_endat e ON e.top = o.top AND e.node = w.node GROUP BY 1, 2, 3`)
}

/** What `own_res` holds, as a reader takes it. */
export async function results(c: pg.ClientBase): Promise<OwnedRow[]> {
  return (await c.query<OwnedRow>('SELECT root::text AS root, blueprint, key, owns, roles, opens FROM own_res')).rows
}

/** What a pass moved: the roots whose rows or shared owners moved, and the kinds a person gained or lost. */
export interface Moved {
  roots: Set<string>
  kinds: Set<string>
}

/** Notes the roots and kinds of rows that moved, of the roots a reader may have been shown. */
function noting(moved: Moved, known: ReadonlySet<string> | null) {
  return (rows: { root: string; blueprint: string }[]) => {
    for (const r of rows) {
      moved.roots.add(r.root)
      if (!known || known.has(r.root)) moved.kinds.add(r.blueprint)
    }
  }
}

/** Writes `own_res` for the roots it covers: an entity that moved with pass `version`, one no longer reached keeping neither. `scope` names those roots. */
async function keepRows(c: pg.ClientBase, version: string, scope: string, note: (rows: { root: string; blueprint: string }[]) => void): Promise<void> {
  note((await c.query<{ root: string; blueprint: string }>(
    `INSERT INTO owned (root, blueprint, key, owns, roles, opens, version)
     SELECT r.root, r.blueprint, r.key, r.owns, r.roles, r.opens, $1 FROM own_res r
     LEFT JOIN owned o ON o.root = r.root AND o.blueprint = r.blueprint AND o.key = r.key
     WHERE o.root IS NULL OR o.owns <> r.owns OR o.roles <> r.roles OR o.opens <> r.opens
     ON CONFLICT (root, blueprint, key) DO UPDATE SET owns = EXCLUDED.owns, roles = EXCLUDED.roles, opens = EXCLUDED.opens, version = EXCLUDED.version
     RETURNING root::text AS root, blueprint`,
    [version],
  )).rows)
  note((await c.query<{ root: string; blueprint: string }>(
    `UPDATE owned o SET owns = false, roles = '{}', opens = '{}', version = $1
     FROM ${scope} w WHERE o.root = w.root AND o.blueprint = w.blueprint AND o.key = w.key AND (o.owns OR cardinality(o.opens) > 0)
       AND NOT EXISTS (SELECT 1 FROM own_res r WHERE r.root = o.root AND r.blueprint = o.blueprint AND r.key = o.key)
     RETURNING o.root::text AS root, o.blueprint`,
    [version],
  )).rows)
}

/**
 * Keeps what the walk found for the roots in `own_who`: their rows, their
 * steps, and their row in `owned_roots`. A person whose shared owners moved
 * has them noted in `own_chg` at depth 1, and the shared owners they now
 * reach that are not kept yet are walked and kept in the same transaction.
 */
export async function store(c: pg.ClientBase, shape: Shape, version: string): Promise<Moved> {
  const moved: Moved = { roots: new Set(), kinds: new Set() }
  // A root walked for the first time moved nothing anyone was shown.
  const known = new Set((await c.query<{ id: string }>('SELECT r.id::text AS id FROM owned_roots r JOIN own_who w ON w.root = r.id WHERE r.built > 0')).rows.map((r) => r.id))
  await keepRows(c, version, '(SELECT o.root, o.blueprint, o.key FROM owned o JOIN own_who w ON w.root = o.root)', noting(moved, known))
  // What a person's first hop reaches that has nodes under it: the shared owners they reach, before and after.
  const now = `SELECT DISTINCT w.root, w.node, w.blueprint, w.key FROM own_walk w JOIN own_who o ON o.root = w.root AND o.top = 0 JOIN own_nodes n ON n.node = w.node AND n.branches`
  const was = `SELECT s.root, s.node, s.blueprint, s.key FROM owned_steps s JOIN own_who o ON o.root = s.root AND o.top = 0 WHERE s.node <> 0`
  await c.query(`INSERT INTO own_chg SELECT 1, root, node, blueprint, key FROM ((${was} EXCEPT ${now}) UNION ALL (${now} EXCEPT ${was})) AS d`)
  await c.query('DELETE FROM owned_steps s USING own_who w WHERE s.root = w.root')
  await c.query(`INSERT INTO owned_steps SELECT DISTINCT w.root, w.node, w.blueprint, w.key FROM own_walk w JOIN own_who o ON o.root = w.root
    LEFT JOIN own_nodes n ON n.node = w.node
    WHERE w.node = o.node OR (n.branches AND EXISTS (SELECT 1 FROM own_span sp WHERE sp.top = o.top AND sp.node = w.node))`)
  for (const r of (await c.query<{ root: string }>('SELECT DISTINCT root::text AS root FROM own_chg WHERE depth = 1')).rows) moved.roots.add(r.root)
  await c.query(
    `UPDATE owned_roots r SET built = $1, version = CASE WHEN r.built = 0 OR r.id = ANY($2::bigint[]) THEN $1 ELSE r.version END FROM own_who w WHERE r.id = w.root`,
    [version, [...moved.roots]],
  )
  await reached(c, shape, version, known, moved)
  return moved
}

/**
 * The shared owners the people in `own_chg` now reach that are not kept, made
 * and walked; and the kinds a person who was shown their set gained or lost
 * with the shared owners they reach.
 */
async function reached(c: pg.ClientBase, shape: Shape, version: string, known: ReadonlySet<string> | null, moved: Moved): Promise<void> {
  const fresh = (await c.query<{ id: string; node: number; blueprint: string; key: string }>(
    `INSERT INTO owned_roots (node, blueprint, key, version)
     SELECT DISTINCT g.node, g.blueprint, g.key, 0 FROM own_chg g
     WHERE g.depth = 1 AND EXISTS (SELECT 1 FROM owned_steps s WHERE s.root = g.root AND s.node = g.node AND s.blueprint = g.blueprint AND s.key = g.key)
     ON CONFLICT (node, blueprint, key) DO NOTHING RETURNING id::text AS id, node, blueprint, key`,
  )).rows
  for (let i = 0; i < fresh.length; i += SHARED_AT_ONCE) {
    await clear(c)
    await walk(c, shape, fresh.slice(i, i + SHARED_AT_ONCE).map((r) => ({ id: r.id, top: r.node, blueprint: r.blueprint, key: r.key })))
    await result(c)
    await store(c, shape, version)
  }
  const kinds = await c.query<{ blueprint: string }>(
    `SELECT DISTINCT o.blueprint FROM own_chg g JOIN owned_roots r ON r.node = g.node AND r.blueprint = g.blueprint AND r.key = g.key
     JOIN owned o ON o.root = r.id WHERE g.depth = 1 AND (o.owns OR cardinality(o.opens) > 0)${known ? ' AND g.root = ANY($1::bigint[])' : ''}`,
    known ? [[...known]] : [],
  )
  for (const k of kinds.rows) moved.kinds.add(k.blueprint)
}

/** A root's link at a node, as `EXISTS`: a live link of its hop from what it reaches at its parent to `x`. */
function reaches(way: Way, x: { root: string; blueprint: string; key: string }, n = 'n'): string {
  return `EXISTS (SELECT 1 FROM relations r
    JOIN own_holders h ON h.node = ${n}.node AND h.blueprint = r.blueprint
    JOIN owned_steps s ON s.root = ${x.root} AND s.node = ${n}.parent AND s.blueprint = ${way.near.bp} AND s.key = ${way.near.key}
    WHERE ${way.far.bp} = ${x.blueprint} AND ${way.far.key} = ${x.key} AND r.relation = ${n}.relation AND ${live()})`
}

/** The most links a move works through: past it, walking everyone afresh costs less than following them. */
export const MOVE_MOST_LINKS = 20_000
/** The most entities a move checks again, over every depth: past it, the same. */
export const MOVE_MOST_CANDIDATES = 1_000_000
/** A scratch table that holds more rows than this is measured before the next statement reads it. */
const MEASURE_ABOVE = 2000
/** How many shared owners one walk takes. */
export const SHARED_AT_ONCE = 200

/** What one pass of moves read and changed, for the log. */
export interface MoveSaid {
  /** Set when the move reached so far that walking everyone afresh costs less: nothing was moved. */
  whole?: boolean
  links: number
  candidates: number
  steps: number
  pairs: number
  depths: { candidates: number; changed: number; ms: number }[]
  /** How long reading the links that moved took. */
  linksMs: number
  /** How long working out the end nodes of the pairs took. */
  endsMs?: number
  /** How long keeping what moved took: the pairs' rows, the roots' versions, and the shared owners newly reached. */
  keepMs: number
}

/**
 * Moves every kept root to match what the journal rows name, depth by depth,
 * against the database as it stands. Only what reaches through a link that
 * moved, or an entity that came, went, or crossed into or out of deleted, is
 * worked out again: the far end of every link of the same relation on the
 * same holder (one may now win over another), and of every link on an entity
 * that moved, for whichever root reaches its near end at the node's parent
 * within its span; and below it, for whichever root gained or lost an entity
 * a node above, through its links as they stand and as the journal says they
 * stood. A team that moves is worked out again once, in each shared owner
 * that reaches it, never once a person.
 */
export async function move(c: pg.ClientBase, shape: Shape, version: string, rows: { blueprint: string; key: string; relation: string | null; targetBlueprint: string | null; targetKey: string | null }[]): Promise<{ moved: Moved; said: MoveSaid }> {
  const said: MoveSaid = { links: 0, candidates: 0, steps: 0, pairs: 0, depths: [], linksMs: 0, keepMs: 0 }
  const began = performance.now()
  const moved: Moved = { roots: new Set(), kinds: new Set() }
  if (!rows.length) return { moved, said }
  await c.query('INSERT INTO own_moved SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])', [rows.map((r) => r.blueprint), rows.map((r) => r.key), rows.map((r) => r.relation), rows.map((r) => r.targetBlueprint), rows.map((r) => r.targetKey)])
  said.links = (await c.query(
    `INSERT INTO own_links SELECT DISTINCT l.* FROM (
       SELECT blueprint, key, relation, target_blueprint, target_key FROM own_moved WHERE relation IS NOT NULL
       UNION SELECT r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key FROM own_moved m JOIN relations r ON r.blueprint = m.blueprint AND r.key = m.key AND r.relation = m.relation WHERE m.relation IS NOT NULL
       UNION SELECT r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key FROM own_moved m JOIN relations r ON r.blueprint = m.blueprint AND r.key = m.key WHERE m.relation IS NULL
       UNION SELECT r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key FROM own_moved m JOIN relations r ON r.target_blueprint = m.blueprint AND r.target_key = m.key WHERE m.relation IS NULL
     ) l WHERE l.relation IN (SELECT relation FROM own_nodes)`,
  )).rowCount ?? 0
  said.linksMs = Math.round(performance.now() - began)
  if (said.links > MOVE_MOST_LINKS) return { moved, said: { ...said, whole: true } }
  if (said.links > MEASURE_ABOVE) await c.query('ANALYZE own_links')
  // Only what lies in the span of the root that reaches it: a person's first hop, or the nodes under a shared owner's.
  const inSpan = 'JOIN owned_roots o ON o.id = x.root JOIN own_span sp ON sp.top = o.node AND sp.node = x.node'
  for (let d = 1; d <= shape.depth; d++) {
    const began = performance.now()
    const parts: string[] = []
    for (const way of WAYS) {
      const link = `own_links l JOIN own_hop n ON n.depth = $1 AND n.incoming = ${way.incoming} AND n.relation = l.relation AND n.blueprint = l.blueprint`
      const near = { bp: way.near.bp.replace('r.', 'l.'), key: way.near.key.replace('r.', 'l.') }
      const far = { bp: way.far.bp.replace('r.', 'l.'), key: way.far.key.replace('r.', 'l.') }
      // Whichever root reaches the near end of a link that moved, at the node's parent.
      parts.push(`SELECT s.root, n.node, ${far.bp} AS blueprint, ${far.key} AS key FROM ${link} JOIN owned_steps s ON s.node = n.parent AND s.blueprint = ${near.bp} AND s.key = ${near.key}`)
      // What an entity a root gained or lost at the node's parent links to, whether or not the link counts, through
      // the links as they stand and as they stood: a root that lost the near end no longer reaches it above.
      parts.push(`SELECT g.root, hp.node, ${way.far.bp}, ${way.far.key} FROM own_chg g JOIN own_under u ON u.parent = g.node AND u.depth = $1 AND u.incoming = ${way.incoming}
        JOIN relations r ON ${way.near.bp} = g.blueprint AND ${way.near.key} = g.key AND r.relation = u.relation
        JOIN own_hop hp ON hp.parent = u.parent AND hp.relation = u.relation AND hp.incoming = u.incoming AND hp.blueprint = r.blueprint WHERE g.depth = $1 - 1`)
      parts.push(`SELECT g.root, hp.node, ${far.bp}, ${far.key} FROM own_chg g
        JOIN own_under u ON u.parent = g.node AND u.depth = $1 AND u.incoming = ${way.incoming}
        JOIN own_links l ON ${near.bp} = g.blueprint AND ${near.key} = g.key AND l.relation = u.relation
        JOIN own_hop hp ON hp.parent = u.parent AND hp.relation = u.relation AND hp.incoming = u.incoming AND hp.blueprint = l.blueprint WHERE g.depth = $1 - 1`)
    }
    // A node with nodes under it keeps its steps, checked node by node; what an end node reaches is kept by entity,
    // so there it is a pair to check across every end node once the depths are done.
    const found = (await c.query(`INSERT INTO own_found SELECT x.root, x.node, x.blueprint, x.key FROM (${parts.join(' UNION ALL ')}) AS x(root, node, blueprint, key) ${inSpan}`, [d])).rowCount ?? 0
    if (found > MEASURE_ABOVE) await c.query('ANALYZE own_found')
    const candidates = (await c.query(`INSERT INTO own_cand SELECT DISTINCT f.root, f.node, f.blueprint, f.key FROM own_found f JOIN own_nodes n ON n.node = f.node AND n.branches ON CONFLICT DO NOTHING`)).rowCount ?? 0
    said.pairs += (await c.query(
      `INSERT INTO own_pairs SELECT DISTINCT f.root, f.blueprint, f.key FROM own_found f JOIN owned_roots o ON o.id = f.root JOIN own_endat e ON e.top = o.node AND e.node = f.node ON CONFLICT DO NOTHING`,
    )).rowCount ?? 0
    await c.query('TRUNCATE own_found')
    said.candidates += candidates
    if (said.candidates + said.pairs > MOVE_MOST_CANDIDATES) return { moved, said: { ...said, whole: true } }
    // A temporary table has no measure the planner reads: what a move holds is planned on what it holds.
    if (candidates > MEASURE_ABOVE) await c.query('ANALYZE own_cand')
    let changed = 0
    if (candidates) {
      // Which of them each reaches now, through what it reaches at the node's parent as it stands.
      await c.query(
        `INSERT INTO own_now SELECT c.root, c.node, c.blueprint, c.key FROM own_cand c JOIN own_nodes n ON n.node = c.node
         WHERE n.depth = $1 AND ((NOT n.incoming AND ${reaches(SIDES.out, { root: 'c.root', blueprint: 'c.blueprint', key: 'c.key' })}) OR (n.incoming AND ${reaches(SIDES.in, { root: 'c.root', blueprint: 'c.blueprint', key: 'c.key' })}))`,
        [d],
      )
      // The steps move, and what moved is worked out again below it.
      changed += (await c.query(
        `WITH gone AS (
           DELETE FROM owned_steps s USING own_cand c, own_nodes n
           WHERE n.node = c.node AND n.depth = $1 AND s.root = c.root AND s.node = c.node AND s.blueprint = c.blueprint AND s.key = c.key
             AND NOT EXISTS (SELECT 1 FROM own_now m WHERE m.root = c.root AND m.node = c.node AND m.blueprint = c.blueprint AND m.key = c.key)
           RETURNING s.root, s.node, s.blueprint, s.key)
         INSERT INTO own_chg SELECT $1, root, node, blueprint, key FROM gone`,
        [d],
      )).rowCount ?? 0
      changed += (await c.query(
        `WITH came AS (
           INSERT INTO owned_steps SELECT m.root, m.node, m.blueprint, m.key FROM own_now m JOIN own_nodes n ON n.node = m.node AND n.depth = $1
           ON CONFLICT DO NOTHING RETURNING root, node, blueprint, key)
         INSERT INTO own_chg SELECT $1, root, node, blueprint, key FROM came`,
        [d],
      )).rowCount ?? 0
    }
    said.steps += changed
    said.depths.push({ candidates, changed, ms: Math.round(performance.now() - began) })
  }
  if (said.pairs) {
    if (said.pairs > MEASURE_ABOVE) await c.query('ANALYZE own_pairs')
    // Every end node each pair is reached at now within its root's span, read by the pair's own links and what the root
    // reaches at their near end; and a shared owner's own node, where the pair is the owner itself. It is led from the
    // pairs: their own live links are a step of their own, taken first, so the planner never starts from what a root
    // reaches, which may be thousands at a node, and only asks of that by key.
    const links = WAYS.map(
      (way, i) => `pl${i} AS MATERIALIZED (SELECT p.root, p.blueprint, p.key, r.relation, r.blueprint AS holder, ${way.near.bp} AS near_bp, ${way.near.key} AS near_key
        FROM own_pairs p JOIN relations r ON ${way.far.bp} = p.blueprint AND ${way.far.key} = p.key
        WHERE r.relation IN (SELECT n.relation FROM own_nodes n WHERE n.ends AND n.incoming = ${way.incoming}) AND ${live()})`,
    )
    const at = WAYS.map(
      (way, i) => `SELECT pl.root, pl.blueprint, pl.key, hp.node FROM pl${i} pl
        JOIN owned_roots o ON o.id = pl.root
        JOIN own_hop hp ON hp.relation = pl.relation AND hp.incoming = ${way.incoming} AND hp.blueprint = pl.holder AND hp.ends
        JOIN own_endat e ON e.top = o.node AND e.node = hp.node
        WHERE EXISTS (SELECT 1 FROM owned_steps s WHERE s.root = pl.root AND s.node = hp.parent AND s.blueprint = pl.near_bp AND s.key = pl.near_key)`,
    )
    at.push(`SELECT p.root, p.blueprint, p.key, o.node FROM own_pairs p JOIN owned_roots o ON o.id = p.root AND o.blueprint = p.blueprint AND o.key = p.key
      JOIN own_endat e ON e.top = o.node AND e.node = o.node`)
    said.endsMs = await settle(c, `WITH ${links.join(', ')} SELECT root, blueprint, key, array_agg(DISTINCT node ORDER BY node) AS nodes FROM (${at.join(' UNION ALL ')}) AS a GROUP BY 1, 2, 3`)
    const kept = performance.now()
    await keepRows(c, version, 'own_pairs', noting(moved, null))
    said.keepMs = Math.round(performance.now() - kept)
  }
  const keeping = performance.now()
  for (const r of (await c.query<{ root: string }>('SELECT DISTINCT root::text AS root FROM own_chg WHERE depth = 1')).rows) moved.roots.add(r.root)
  if (moved.roots.size) await c.query('UPDATE owned_roots SET version = $1 WHERE id = ANY($2::bigint[])', [version, [...moved.roots]])
  await reached(c, shape, version, null, moved)
  said.keepMs += Math.round(performance.now() - keeping)
  return { moved, said }
}
