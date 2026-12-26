// Hygiene problems, computed from the current state. Findings are the to-do
// list that makes the graph richer over time. They read the estate whole, so
// they are worked out only where the background work runs, and kept in
// `findings_kept` for every hub: a hub that only serves reads what was kept,
// and never works them out on a person's request.

import { RUNNER_BLUEPRINT, SOURCE_BLUEPRINT, entityId, type EntityRef, type Finding, type StatusLevel } from '../shared/model.ts'
import type { Blueprints } from './blueprints.ts'
import type { Budgets } from './budgets.ts'
import type { Conventions } from './conventions.ts'
import { unmetConventions } from '../shared/conventions.ts'
import type { Db } from './db.ts'
import type { Lists } from './lists.ts'
import type { Logger } from './log.ts'
import type { Reader } from './read.ts'
import type { Rules } from './rules.ts'
import type { Sources } from './sources.ts'
import { timed } from './metrics.ts'
import { STALE_MS, journalAfter, journalSnapshot } from './journal.ts'
import { isDeepStrictEqual } from 'node:util'
import type pg from 'pg'

const PENDING_TOLERANCE_MS = 24 * 3_600_000
/** The memory a statement that reads every link may hold its hash tables in: an estate of a few hundred thousand links needs some tens of megabytes. */
const WIDE_MEMORY = '64MB'
/** Findings are the hub's, not a reader's: one answer every reader's view is put on. */
const HUB_READER = '\u0000hub'
const WHOLE = Object.freeze({})
/** The one row of `findings_kept`. */
const KEPT_ID = 'estate'

/** More entities than this moved since the last pass: the link scans read everything again, which is then the cheaper read. */
const FOLLOW_MAX = 20_000

/** A link whose far end is not a live entity, as the link scan reads it. */
interface DanglingRow {
  blueprint: string
  key: string
  relation: string
  target_blueprint: string
  target_key: string
  at: Date
  target_state: string | null
  title: string
}

/** A live, shown entity no defined link reaches or leaves. */
interface LonelyRow {
  blueprint: string
  key: string
  title: string
}

/**
 * What the two scans that read every link found, kept between passes, with
 * what they read it for (`model`) and the snapshot they read the link journal
 * in (`seen`): the next pass reads only the rows that snapshot did not show,
 * each once.
 */
interface LinkScans {
  model: string
  seen: string
  lookedAt: number
  dangling: DanglingRow[]
  lonely: LonelyRow[]
}

/** What moved since the last pass, by id: entities that came, went, or whose state, hidden flag, or title moved, and links. */
interface Moved {
  entities: Map<string, EntityRef>
  links: Map<string, LinkRef>
}

/** One link, by both its ends and its relation. */
interface LinkRef {
  blueprint: string
  key: string
  relation: string
  target_blueprint: string
  target_key: string
}

const linkId = (l: LinkRef) => JSON.stringify([l.blueprint, l.key, l.relation, l.target_blueprint, l.target_key])
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const danglingOrder = (a: DanglingRow, b: DanglingRow) => byText(a.blueprint, b.blueprint) || byText(a.key, b.key) || byText(a.relation, b.relation) || byText(a.target_blueprint, b.target_blueprint) || byText(a.target_key, b.target_key)
const lonelyOrder = (a: LonelyRow, b: LonelyRow) => byText(a.blueprint, b.blueprint) || byText(a.title, b.title) || byText(a.key, b.key)

export class Findings {
  private readonly db: Db
  private readonly blueprints: Blueprints
  private readonly sources: Sources
  private readonly rules: Rules
  private readonly reader: Reader
  private readonly lists: Lists
  private readonly budgets: Pick<Budgets, 'findings'>
  private readonly conventions: Pick<Conventions, 'get'>
  private readonly settleMs: number
  private readonly works: boolean
  private readonly log: Logger
  /** The findings last kept in the database, by this hub or another: what a hub that only serves gives, and any hub gives until it worked them out itself. */
  private kept: Finding[] | null = null
  /** The read of what was kept under way, which every asker meanwhile shares. */
  private reading: Promise<void> | null = null
  /** Whether this hub has worked the findings out since it started. */
  private worked = false
  /** What the link scans found at the last pass. */
  private scans: LinkScans | null = null

  /**
   * `settleMs` is the least time from one answer to working out the next:
   * every write moves them, and they read the estate whole. `works` says the
   * hub does background work and so works them out; a hub that only serves
   * reads what the others kept.
   */
  constructor(db: Db, blueprints: Blueprints, sources: Sources, rules: Rules, reader: Reader, lists: Lists, budgets: Pick<Budgets, 'findings'>, conventions: Pick<Conventions, 'get'>, opts: { settleMs?: number; works?: boolean; log: Logger }) {
    this.settleMs = opts.settleMs ?? 0
    this.works = opts.works ?? true
    this.log = opts.log
    this.conventions = conventions
    this.budgets = budgets
    this.db = db
    this.blueprints = blueprints
    this.sources = sources
    this.rules = rules
    this.reader = reader
    this.lists = lists
  }

  /**
   * Every finding. A hub that works them out does so once until something
   * moves and no more often than `settleMs`, the last ones given while the
   * next are worked out, and until its first are, what was kept. A hub that
   * only serves gives what was kept, and none while nothing was.
   */
  async list(): Promise<Finding[]> {
    if (!this.works) {
      if (!this.kept) await this.load()
      return this.kept ?? []
    }
    const fresh = this.lists.recent('findings', HUB_READER, WHOLE, () => timed('findings', () => this.collect()), { settle: this.settleMs })
    if (this.worked) return fresh
    if (!this.kept) await this.load()
    if (!this.kept) return fresh
    // What another hub, or this one before it started, kept is given while this hub works out its first.
    fresh.catch(() => undefined)
    return this.kept
  }

  /** Reads the findings kept in the database: at the first ask, and when another hub kept new ones. */
  load(): Promise<void> {
    this.reading ??= (async () => {
      try {
        const row = await this.db.query<{ findings: Finding[]; built_at: Date }>('SELECT findings, built_at FROM findings_kept WHERE id = $1', [KEPT_ID])
        const found = row.rows[0]
        this.kept = found?.findings ?? this.kept
        this.log.debug('read the findings kept', { kept: !!found, findings: found?.findings.length ?? 0, builtAt: found?.built_at.toISOString() ?? null })
      } finally {
        this.reading = null
      }
    })()
    return this.reading
  }

  /** Works the findings out and keeps them for every hub; a write only when they moved. */
  private async collect(): Promise<Finding[]> {
    const began = performance.now()
    const found = await this.work()
    this.worked = true
    this.kept = found
    const stored = await this.db.query(
      `INSERT INTO findings_kept (id, findings, built_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET findings = EXCLUDED.findings, built_at = EXCLUDED.built_at WHERE findings_kept.findings IS DISTINCT FROM EXCLUDED.findings`,
      [KEPT_ID, JSON.stringify(found)],
    )
    this.log.debug('worked out the findings', { findings: found.length, ms: Math.round(performance.now() - began), kept: !!stored.rowCount })
    return found
  }

  private async work(): Promise<Finding[]> {
    const out: Finding[] = []
    const scans = await this.linkScans()
    out.push(...this.danglingRelations(scans.dangling))
    out.push(...(await this.missingRequired()))
    out.push(...this.noRelations(scans.lonely))
    out.push(...(await this.unmatchedRules()))
    out.push(...this.staleSources())
    out.push(...(await this.massDrops()))
    out.push(...(await this.clearedOverrides()))
    out.push(...(await this.fieldConflicts()))
    out.push(...(await this.schemaMismatches()))
    out.push(...this.brokenPaths())
    out.push(...this.unmetConventions())
    out.push(...(await this.budgets.findings()))
    const order: Record<StatusLevel, number> = { red: 0, amber: 1, grey: 2, green: 3 }
    return out.sort((a, b) => order[a.level] - order[b.level] || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title))
  }

  async counts(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {}
    for (const f of await this.list()) counts[f.kind] = (counts[f.kind] ?? 0) + 1
    return counts
  }

  /**
   * The blueprints the link scans read from, and those they may find at the far end. A kind whose entities leave by
   * age (`lifecycle.expire`) holds records of what happened, often by the million: what one points at is history,
   * and one that points at nothing is no gap, so neither scan reads it. It is still read where another kind points.
   */
  private scanned(): { from: string[]; to: string[]; relations: [string[], string[]] } {
    const [bps, rels] = this.blueprints.definedRelations()
    const keep = bps.map((b) => !this.blueprints.get(b)?.lifecycle?.expire)
    const relations: [string[], string[]] = [bps.filter((_, i) => keep[i]), rels.filter((_, i) => keep[i])]
    const from = this.blueprints.list().filter((b) => !b.lifecycle?.expire).map((b) => b.id)
    const to = new Set(relations[0])
    relations[0].forEach((b, i) => {
      const target = this.blueprints.get(b)?.relations[relations[1][i]!]?.target
      if (target) to.add(target)
    })
    return { from, to: [...to], relations }
  }

  /**
   * A statement that reads every link of the estate: its hash tables are
   * held in memory (`WIDE_MEMORY`), where the default would write them out
   * to disk and read them back on every pass.
   */
  private wide<R extends pg.QueryResultRow>(text: string, values: unknown[]): Promise<pg.QueryResult<R>> {
    return this.db.tx(async (c) => {
      await c.query(`SET LOCAL work_mem = '${WIDE_MEMORY}'`)
      return c.query<R>(text, values)
    })
  }

  /**
   * The link scans, read again only where something moved: the first pass,
   * one after the model moved, one after none for longer than the journal
   * keeps, and one after more moved than is worth following read
   * everything. Any other reads the link journal from where the last
   * stopped, and reads again only the entities it names: either end of a
   * link that moved, and an entity that came, went, or whose state, hidden
   * flag, or title moved. Nothing moved, nothing is read.
   */
  private async linkScans(): Promise<LinkScans> {
    const scanned = this.scanned()
    const skipped = new Set([SOURCE_BLUEPRINT, RUNNER_BLUEPRINT, ...this.blueprints.list().filter((b) => b.standalone).map((b) => b.id)])
    const lonelyFrom = scanned.from.filter((b) => !skipped.has(b))
    const defined = this.blueprints.definedRelations()
    const model = JSON.stringify([scanned, lonelyFrom, defined])
    const was = this.scans
    const looked = was && was.model === model && Date.now() - was.lookedAt <= STALE_MS ? await journalAfter(this.db, [was.seen], { shown: true }) : null
    // An entity that moved changes every link it leaves or reaches; a link that moved changes itself, and whether either end stands alone.
    const moved: Moved = { entities: new Map(), links: new Map() }
    const ends = new Map<string, EntityRef>()
    for (const m of looked?.moved ?? []) {
      const ref = { blueprint: m.blueprint, key: m.key }
      if (m.relation === null || m.targetBlueprint === null || m.targetKey === null) {
        moved.entities.set(entityId(ref), ref)
        ends.set(entityId(ref), ref)
        continue
      }
      const link = { blueprint: m.blueprint, key: m.key, relation: m.relation, target_blueprint: m.targetBlueprint, target_key: m.targetKey }
      moved.links.set(linkId(link), link)
      const target = { blueprint: m.targetBlueprint, key: m.targetKey }
      ends.set(entityId(ref), ref)
      ends.set(entityId(target), target)
    }
    const count = moved.entities.size + moved.links.size
    if (!was || !looked || count > FOLLOW_MAX) {
      const seen = await journalSnapshot(this.db)
      const dangling = await this.danglingRows(scanned, null)
      const lonely = await this.lonelyRows(lonelyFrom, defined, null)
      this.scans = { model, seen, lookedAt: Date.now(), dangling, lonely }
      if (looked) this.log.info('read every link again: more moved than is worth following', { entities: moved.entities.size, links: moved.links.size })
      return this.scans
    }
    let { dangling, lonely } = was
    if (count) {
      const at = (r: { blueprint: string; key: string }) => moved.entities.has(entityId(r))
      dangling = [...dangling.filter((r) => !at(r) && !at({ blueprint: r.target_blueprint, key: r.target_key }) && !moved.links.has(linkId(r))), ...(await this.danglingRows(scanned, moved))].sort(danglingOrder)
      lonely = [...lonely.filter((r) => !ends.has(entityId(r))), ...(await this.lonelyRows(lonelyFrom, defined, [...ends.values()]))].sort(lonelyOrder)
      this.log.debug('read again the links that moved', { entities: moved.entities.size, links: moved.links.size, dangling: dangling.length, lonely: lonely.length })
    }
    this.scans = { model, seen: looked.snapshot, lookedAt: Date.now(), dangling, lonely }
    return this.scans
  }

  /**
   * Every link of a defined relation whose far end is not a live entity, of
   * a live entity; with `at`, only those leaving or reaching one of them.
   */
  private async danglingRows(scanned: ReturnType<Findings['scanned']>, moved: Moved | null): Promise<DanglingRow[]> {
    const { to, relations } = scanned
    if (!moved) {
      // The live entities of the kinds either end may be are read once and both ends of every relation are matched
      // against that one read. Asked per relation instead, each end is a lookup by key: two for every relation in the
      // estate, to name the few whose far end is gone. Only those few then look up what state the far end is in.
      const rows = await this.wide<DanglingRow>(
        `WITH live AS MATERIALIZED (SELECT blueprint, key, title FROM entities WHERE blueprint = ANY($3) AND state = 'active')
         SELECT DISTINCT ON (r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key)
           r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key, r.at, t.state AS target_state, e.title
         FROM relations r JOIN live e ON e.blueprint = r.blueprint AND e.key = r.key
         LEFT JOIN entities t ON t.blueprint = r.target_blueprint AND t.key = r.target_key
         WHERE NOT EXISTS (SELECT 1 FROM live a WHERE a.blueprint = r.target_blueprint AND a.key = r.target_key)
           AND (r.blueprint, r.relation) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
        [...relations, to],
      )
      return rows.rows.sort(danglingOrder)
    }
    // What moved: each link by its key, and every link an entity that moved leaves or reaches, each found by its index.
    // A link is found from the end it leaves (`OFFSET 0` keeps it there): its far end may be reached by thousands.
    const entities = [...moved.entities.values()]
    const links = [...moved.links.values()]
    const rows = await this.db.query<DanglingRow>(
      `WITH defined AS (SELECT * FROM unnest($1::text[], $2::text[]) AS d(blueprint, relation)),
       at AS (SELECT * FROM unnest($4::text[], $5::text[]) AS a(blueprint, key)),
       link AS (SELECT * FROM unnest($6::text[], $7::text[], $8::text[], $9::text[], $10::text[]) AS l(blueprint, key, relation, target_blueprint, target_key)),
       moved AS MATERIALIZED (
         SELECT r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key, r.at FROM at JOIN relations r ON r.blueprint = at.blueprint AND r.key = at.key
         WHERE (r.blueprint, r.relation) IN (SELECT * FROM defined)
         UNION
         SELECT r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key, r.at FROM at JOIN relations r ON r.target_blueprint = at.blueprint AND r.target_key = at.key
         WHERE (r.blueprint, r.relation) IN (SELECT * FROM defined)
         UNION
         SELECT r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key, r.at FROM link
         CROSS JOIN LATERAL (SELECT * FROM relations r WHERE r.blueprint = link.blueprint AND r.key = link.key AND r.relation = link.relation OFFSET 0) r
         WHERE r.target_blueprint = link.target_blueprint AND r.target_key = link.target_key AND (r.blueprint, r.relation) IN (SELECT * FROM defined))
       SELECT DISTINCT ON (r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key)
         r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key, r.at, t.state AS target_state, e.title
       FROM moved r JOIN entities e ON e.blueprint = r.blueprint AND e.key = r.key AND e.state = 'active' AND e.blueprint = ANY($3)
       LEFT JOIN entities t ON t.blueprint = r.target_blueprint AND t.key = r.target_key
       WHERE NOT coalesce(t.state = 'active' AND t.blueprint = ANY($3), false)
       ORDER BY r.blueprint, r.key, r.relation, r.target_blueprint, r.target_key, r.at`,
      [
        ...relations,
        to,
        entities.map((r) => r.blueprint),
        entities.map((r) => r.key),
        links.map((l) => l.blueprint),
        links.map((l) => l.key),
        links.map((l) => l.relation),
        links.map((l) => l.target_blueprint),
        links.map((l) => l.target_key),
      ],
    )
    return rows.rows
  }

  private danglingRelations(rows: readonly DanglingRow[]): Finding[] {
    const now = Date.now()
    const out: Finding[] = []
    for (const r of rows) {
      const ref = { blueprint: r.blueprint, key: r.key }
      const target = `${r.target_blueprint}:${r.target_key}`
      if (r.target_state === null) {
        if (now - r.at.getTime() < PENDING_TOLERANCE_MS) continue
        out.push({ kind: 'dangling_relation', level: 'amber', title: `${r.title} → ${target} never arrived`, detail: `Relation "${r.relation}" has pointed at ${target} since ${r.at.toISOString()} and no source has written it.`, entity: ref, target: { blueprint: r.target_blueprint, key: r.target_key } })
      } else {
        out.push({ kind: 'dangling_relation', level: 'amber', title: `${r.title} → ${target} is ${r.target_state}`, detail: `Relation "${r.relation}" points at an entity that is ${r.target_state}.`, entity: ref, target: { blueprint: r.target_blueprint, key: r.target_key } })
      }
    }
    return out
  }

  private async missingRequired(): Promise<Finding[]> {
    const out: Finding[] = []
    for (const bp of this.blueprints.list()) {
      const required = Object.entries(bp.relations).filter(([, r]) => r.required)
      if (!required.length) continue
      for (const [name, def] of required) {
        const rows = await this.db.query<{ blueprint: string; key: string; title: string }>(
          `SELECT e.blueprint, e.key, e.title FROM entities e JOIN derived d ON d.blueprint = e.blueprint AND d.key = e.key
           WHERE e.blueprint = $1 AND e.state = 'active' AND NOT e.hidden AND jsonb_array_length(coalesce(d.relations->$2::text, '[]'::jsonb)) = 0 ORDER BY e.title, e.key`,
          [bp.id, name],
        )
        for (const e of rows.rows) out.push({ kind: 'missing_required_relation', level: 'amber', title: `${e.title} has no ${def.title ?? name}`, detail: `Blueprint "${bp.id}" requires relation "${name}" to ${def.target}.`, entity: e })
      }
    }
    return out
  }

  /** Every live, shown entity of `from` that no defined link leaves or reaches; with `at`, only those of them. */
  private async lonelyRows(from: string[], defined: [string[], string[]], at: EntityRef[] | null): Promise<LonelyRow[]> {
    const text = `WITH defined AS (SELECT * FROM unnest($2::text[], $3::text[]) AS d(blueprint, relation))
       SELECT e.blueprint, e.key, e.title FROM entities e${at ? ' JOIN unnest($4::text[], $5::text[]) AS a(blueprint, key) ON a.blueprint = e.blueprint AND a.key = e.key' : ''}
       WHERE e.state = 'active' AND e.hidden = false AND e.blueprint = ANY($1)
         AND NOT EXISTS (SELECT 1 FROM relations r WHERE r.blueprint = e.blueprint AND r.key = e.key AND (r.blueprint, r.relation) IN (SELECT * FROM defined))
         AND NOT EXISTS (SELECT 1 FROM relations r WHERE r.target_blueprint = e.blueprint AND r.target_key = e.key AND (r.blueprint, r.relation) IN (SELECT * FROM defined))`
    // Every entity is read in one pass that holds every link in memory; a few are looked up one by one.
    const rows = at ? await this.db.query<LonelyRow>(text, [from, ...defined, at.map((r) => r.blueprint), at.map((r) => r.key)]) : await this.wide<LonelyRow>(text, [from, ...defined])
    return rows.rows.sort(lonelyOrder)
  }

  private noRelations(rows: readonly LonelyRow[]): Finding[] {
    return rows.map((r) => ({ kind: 'no_relations', level: 'grey', title: `${r.title} (${r.blueprint}) is connected to nothing`, detail: 'No relation points at it and it points at nothing. Add a relation, a relation rule, or a note on why it stands alone.', entity: { blueprint: r.blueprint, key: r.key, title: r.title } }))
  }

  private async unmatchedRules(): Promise<Finding[]> {
    const out: Finding[] = []
    for (const rule of this.rules.list()) {
      if (rule.optional) continue
      const rows = await this.db.query<{ blueprint: string; key: string; title: string }>(
        `SELECT e.blueprint, e.key, e.title FROM entities e JOIN derived d ON d.blueprint = e.blueprint AND d.key = e.key
         WHERE e.blueprint = $1 AND e.state = 'active' AND NOT e.hidden AND jsonb_array_length(coalesce(d.relations->$2::text, '[]'::jsonb)) = 0 ORDER BY e.title, e.key`,
        [rule.blueprint, rule.relation],
      )
      for (const e of rows.rows) out.push({ kind: 'unmatched_rule', level: 'grey', title: `${e.title} matched no ${rule.match.target}`, detail: `Rule "${rule.id}" (${rule.match.where}) found no target for relation "${rule.relation}".`, entity: e })
    }
    return out
  }

  private staleSources(): Finding[] {
    return this.sources
      .list()
      .filter((s) => s.class !== 'ui' && s.class !== 'hub' && s.status !== 'green' && s.status !== 'amber')
      .map((s) => ({ kind: 'stale_source', level: s.status === 'red' ? 'red' : 'grey', title: `Source ${s.id} is ${s.status}`, detail: s.statusReason ?? 'No run recorded.', source: s.id, entity: { blueprint: SOURCE_BLUEPRINT, key: s.id } }))
  }

  private async massDrops(): Promise<Finding[]> {
    const rows = await this.db.query<{ id: string; source: string; scope: string; counts: { missing?: number }; started_at: Date }>(`SELECT id, source, scope, counts, started_at FROM runs WHERE mass_drop = true AND started_at > now() - interval '7 days' ORDER BY started_at DESC`)
    const out: Finding[] = []
    const seen = new Set<string>()
    for (const r of rows.rows) {
      const k = `${r.source}|${r.scope}`
      if (seen.has(k)) continue
      seen.add(k)
      const still = await this.db.query<EntityRef>(`SELECT blueprint, key FROM entities WHERE owner = $1 AND scope = $2 AND state = 'missing' AND grace_until IS NOT NULL ORDER BY blueprint, key`, [r.source, r.scope])
      if (!still.rows.length) continue
      out.push({
        kind: 'mass_drop',
        level: 'amber',
        title: `${still.rows.length} ${still.rows.length === 1 ? 'entity' : 'entities'} vanished at once from ${r.source} (${r.scope})`,
        detail: `Run ${r.id} at ${r.started_at.toISOString()} removed more than ${30}% of its scope. They are held with extended grace: a permissions blip heals on the next run; a real removal expires by itself. Delete now if the removal is real.`,
        source: r.source,
        run: r.id,
        entities: still.rows,
      })
    }
    return out
  }

  private async clearedOverrides(): Promise<Finding[]> {
    const rows = await this.db.query<{ blueprint: string; key: string; at: Date; detail: { field: string; basis: unknown; pushed: unknown; override: unknown } }>(`SELECT blueprint, key, at, detail FROM changes WHERE kind = 'override.cleared' AND at > now() - interval '30 days' ORDER BY at DESC`)
    // A source that now sends what the person set lost them nothing: there is nothing to re-apply.
    return rows.rows.filter((r) => !isDeepStrictEqual(r.detail.pushed, r.detail.override)).map((r) => ({
      kind: 'cleared_override',
      level: 'grey',
      title: `Override on ${r.blueprint}:${r.key}.${r.detail.field} cleared`,
      detail: `At ${r.at.toISOString()} the pushed value moved from ${JSON.stringify(r.detail.basis)} to ${JSON.stringify(r.detail.pushed)}, so the override ${JSON.stringify(r.detail.override)} was dropped. Re-apply it if it still holds.`,
      entity: { blueprint: r.blueprint, key: r.key },
      field: r.detail.field,
    }))
  }

  /** A source wrote a field another source had written: one of them is pushing what is not its own. */
  private async fieldConflicts(): Promise<Finding[]> {
    const rows = await this.db.query<{ blueprint: string; key: string; source: string; at: Date; detail: { overwrote: Record<string, string> } }>(
      `SELECT blueprint, key, source, at, detail FROM changes WHERE kind = 'entity.updated' AND at > now() - interval '24 hours' AND detail ? 'overwrote' ORDER BY at DESC LIMIT 5000`,
    )
    const perField = new Map<string, { entity: EntityRef; field: string; by: string; from: string; at: Date; times: number }>()
    for (const r of rows.rows) {
      for (const [field, from] of Object.entries(r.detail.overwrote)) {
        const k = `${r.blueprint}:${r.key}|${field}`
        const seen = perField.get(k)
        if (seen) seen.times++
        else perField.set(k, { entity: { blueprint: r.blueprint, key: r.key }, field, by: r.source, from, at: r.at, times: 1 })
      }
    }
    return [...perField.values()].map((v) => ({
      kind: 'field_conflict',
      level: 'amber',
      title: `${entityId(v.entity)}.${v.field}: ${v.by} overwrote ${v.from}`,
      detail: `${v.times === 1 ? 'Once' : `${v.times} times`} in 24 hours, last at ${v.at.toISOString()}. The value was accepted. Decide which source owns the field and stop the other from sending it.`,
      entity: v.entity,
      field: v.field,
      source: v.by,
    }))
  }

  /** A mirror, an aggregation, a rollup, or an inherited relation whose path names something the model no longer has. */
  private brokenPaths(): Finding[] {
    return this.blueprints.brokenPaths().map((b) => ({ kind: 'broken_path', level: 'amber', title: `Blueprint ${b.blueprint} reads a path that does not exist`, detail: b.reason }))
  }

  /** A blueprint of a group a relation convention holds that lacks one of the convention's relations. */
  private unmetConventions(): Finding[] {
    return unmetConventions(this.conventions.get().conventions, this.blueprints.list()).map((u) => ({
      kind: 'unmet_convention',
      level: 'amber',
      title: `${this.blueprints.get(u.blueprint)?.title ?? u.blueprint} has no ${u.missing.join(' or ')}`,
      detail: `Convention "${u.convention.title ?? u.convention.id}" asks every blueprint in ${u.convention.groups.join(', ')} for ${u.convention.relations.join(', ')}. Add ${u.missing.join(' and ')} to blueprint "${u.blueprint}".`,
      blueprint: u.blueprint,
    }))
  }

  private async schemaMismatches(): Promise<Finding[]> {
    // A run's refused writes count until a later run of the same source and scope commits: that run sent what it sends now.
    // The errors are compared with the empty list, which Postgres can estimate: it then expects the few runs that
    // have any, and looks up each one's later runs rather than reading every run to match them.
    const rows = await this.db.query<{ id: string; source: string; errors: { blueprint?: string; key?: string; field?: string; reason: string }[] }>(
      `SELECT r.id, r.source, r.errors FROM runs r
       WHERE r.started_at > now() - interval '24 hours' AND r.errors <> '[]'::jsonb
         AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.source = r.source AND n.scope = r.scope AND n.state = 'committed' AND n.started_at > r.started_at)
       ORDER BY r.started_at DESC`,
    )
    const grouped = new Map<string, { source: string; run: string; count: number; example: string; blueprint: string; field?: string }>()
    for (const r of rows.rows) {
      for (const e of r.errors) {
        // A failed run keeps its reason in the same list, with no blueprint: that is the run failing, not the model refusing a write.
        if (!e.blueprint) continue
        const k = `${r.source}|${e.blueprint}|${e.field ?? ''}|${e.reason}`
        const cur = grouped.get(k)
        if (cur) cur.count++
        else grouped.set(k, { source: r.source, run: r.id, blueprint: e.blueprint, field: e.field, count: 1, example: `${e.blueprint}:${e.key ?? '?'}${e.field ? `.${e.field}` : ''}: ${e.reason}` })
      }
    }
    return [...grouped.values()].map((g) => ({ kind: 'schema_mismatch', level: 'amber', title: `${g.source} sent ${g.count} write(s) the blueprint refused`, detail: g.example, source: g.source, run: g.run, blueprint: g.blueprint, ...(g.field ? { field: g.field } : {}) }))
  }
}

export { entityId }
