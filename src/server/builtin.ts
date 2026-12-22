// The only model the hub brings itself: its reserved blueprints, and the
// one-time move away from the catalog directory earlier versions loaded as a
// git source. A new hub holds nothing else; the estate brings its own model.

import { PERIOD_ASKED } from '../shared/period.ts'
import type { ModelLayout } from '../shared/api.ts'
import { hasRule } from '../shared/policy.ts'
import { actionTargets, parseDuration, EDITION_BLUEPRINT, REPORT_BLUEPRINT, RUNNER_BLUEPRINT, SAFE_PATH_BLUEPRINT, SAFE_PATH_OF, SCHEDULE_BLUEPRINT, SOURCE_BLUEPRINT, type AccessRule, type Action, type Blueprint, type RelationDef } from '../shared/model.ts'
import { record } from './activity.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import type { Entities } from './entities.ts'
import type { Logger } from './log.ts'

type BlueprintSpec = Omit<Blueprint, 'origin' | 'updatedAt'>

const LEVELS = ['red', 'amber', 'green', 'grey']

/** Sources, runners, and schedules are entities so a dead, stale, or failing one shows like anything else. The hub writes them and nobody else may define them. */
const HUB_BLUEPRINTS: BlueprintSpec[] = [
  {
    id: SOURCE_BLUEPRINT,
    title: 'Source',
    group: 'Orrery',
    description:
      'A writer identity: a pusher, an event source, a git repo of catalog files, the web app, or a runner. The hub keeps these entities itself. Status comes from the last run and the expected cadence: grey means a source with a cadence is stale or never reported (one with none is never grey for being quiet), red means the last run failed, amber means a snapshot dropped too much at once.',
    icon: 'upload',
    status: { field: 'status' },
    fields: {
      class: { type: 'enum', values: ['pusher', 'event', 'git', 'ui', 'runner', 'hub'], overridable: false },
      description: { type: 'markdown' },
      cadence: { type: 'string', title: 'Expected cadence', description: 'How often the source is expected to run, e.g. 3m or 26h.', overridable: false },
      status: { type: 'enum', values: LEVELS, overridable: false },
      status_reason: { type: 'string', overridable: false },
      last_run_at: { type: 'datetime', overridable: false },
      last_seen_at: { type: 'datetime', overridable: false },
      last_error: { type: 'string', overridable: false },
      blueprints: { type: 'array', description: 'Blueprints the source may write.', overridable: false, spread: false },
      notes: { type: 'markdown', description: 'Why this source exists and what breaks if it stops.' },
    },
    relations: {},
  },
  {
    id: RUNNER_BLUEPRINT,
    title: 'Runner',
    group: 'Orrery',
    description: 'A small agent in one network segment that runs health checks and pushes results back. Runners only connect out. A dead runner is grey.',
    icon: 'radar',
    wall: true,
    status: { field: 'status' },
    fields: {
      segment: { type: 'string', description: 'The network the runner sits in, e.g. office-lan or dmz.' },
      status: { type: 'enum', values: LEVELS, overridable: false },
      status_reason: { type: 'string', overridable: false },
      last_seen_at: { type: 'datetime', overridable: false },
      version: { type: 'string', overridable: false },
      notes: { type: 'markdown' },
    },
    relations: {},
  },
  {
    id: SCHEDULE_BLUEPRINT,
    title: 'Schedule',
    group: 'Orrery',
    description:
      'Inventory: an action someone set up to run later or on repeat, one record per schedule that runs, waits for approval, or is paused, kept by the hub within half a minute of any change. One removed, declined, or done drops out. Status is green while it fires and its last firing went well, red when that firing failed, amber when the hub paused it because it can no longer fire, and grey while it waits for approval or a person paused it. Each firing stays on the schedule\'s page, not here. It links to what it runs on, one relation for each kind of thing an action runs on (`on_<blueprint>`): what it names, or what its filter or saved query matched when it was last saved or fired. So the page of each thing lists the schedules that run on it.',
    icon: 'schedule',
    standalone: true,
    status: { field: 'status' },
    fields: {
      action: { type: 'string', title: 'Action', description: 'The id of the action it runs.', overridable: false },
      owner: { type: 'user', title: 'Owner', description: 'Who set it up: each firing runs as them.', overridable: false },
      state: { type: 'enum', values: ['awaiting', 'active', 'paused'], description: 'awaiting approval, active and firing, or paused.', overridable: false },
      status: { type: 'enum', values: LEVELS, overridable: false },
      status_reason: { type: 'string', overridable: false },
      when: { type: 'string', title: 'When', description: 'Its cadence, in words.', overridable: false },
      repeats: { type: 'boolean', description: 'On repeat, rather than once.', overridable: false },
      target: { type: 'string', title: 'Runs on', description: 'What each firing runs on.', overridable: false },
      next_at: { type: 'datetime', title: 'Next firing', overridable: false },
      last_at: { type: 'datetime', title: 'Last firing', overridable: false },
      last_result: { type: 'enum', values: ['succeeded', 'failed', 'mixed', 'running'], title: 'Last result', description: 'How the runs of the last firing went: all succeeded, all failed, some of each, or still running.', overridable: false },
      runs_count: { type: 'number', title: 'Runs per firing', overridable: false },
      firings_per_day: { type: 'number', overridable: false },
      runner_minutes_per_day: { type: 'number', description: 'Runner time its firings take in an average day.', overridable: false },
      decided_by: { type: 'user', title: 'Approved by', overridable: false },
      decided_at: { type: 'datetime', title: 'Approved at', overridable: false },
      note: { type: 'string', description: 'Why it is paused, or why its last firing failed.', overridable: false },
      created_at: { type: 'datetime', overridable: false },
      url: { type: 'url', title: 'Schedule page', overridable: false },
    },
    relations: {},
  },
  {
    id: REPORT_BLUEPRINT,
    title: 'Report',
    group: 'Orrery',
    description:
      'Inventory: a report a team keeps, such as a weekly summary of test runs. Its layout is a short Markdown document of blocks (stats, chart, flow, table, scorecard, narrative) over named data sets: saved queries read as its owner, and runner tools called as them. Each publish keeps an edition (Report edition) that people read and compare later. It belongs to one home, usually a team, through a `home_<blueprint>` relation; whoever owns the home, and its owner, change and publish it, and anyone who may see the home reads it. Its owner always reads it. A report may be closed: then it keeps its home, but only its owner, its readers, and admins see it, and only its owner and admins change it. It may also name readers, who read its published editions, exactly as published, though they may not see its home or its data: people by sign-in address, everyone who signs in, an audience, or the people its home names by a relation (home:lead); audiences and the home are read live. A reader sees no layout, query, preview, or schedule of it. Its schedules are the schedules of its publish action, listed under Schedules. Status is green while its last publish worked, red when it failed, and grey before the first. The hub writes it: change it with its actions, never by hand.',
    icon: 'chart',
    standalone: true,
    status: { field: 'status' },
    fields: {
      owner: { type: 'user', title: 'Owner', description: 'Who the report belongs to. Its data is read as them, so it never shows what they cannot see.', overridable: false },
      layout: { type: 'markdown', title: 'Layout', description: 'The current layout: front matter naming the data sets and the writer, then headings, paragraphs, and fenced blocks.', overridable: false },
      version: { type: 'number', title: 'Version', description: 'The number of the current layout. Every edit, and every restore, makes the next.', overridable: false },
      data_sets: { type: 'array', title: 'Data sets', description: 'What its blocks read, each as name: query <id> or name: tool <id>.', overridable: false, spread: false },
      writer: { type: 'string', title: 'Writer', description: 'The runner tool that writes the prose of its narrative blocks.', overridable: false },
      recipients: { type: 'array', title: 'Recipients', description: 'Who is sent each edition, by sign-in address. Only those who may see the report, or are among its readers, are sent it.', overridable: false, spread: false },
      closed: { type: 'boolean', title: 'Closed', description: 'Closed to its home: nobody who sees or owns its home sees it for that. Only its owner, its readers (its editions alone), and admins see it, and only its owner and admins change it. Opening it again gives its home back what it had.', overridable: false },
      readers: { type: 'array', title: 'Readers', description: 'Who reads its published editions though they may not see its home or the data behind it: a person by sign-in address, everyone (whoever signs in), audience:<id> (the people of an audience of the access policy, read live), home:<relation> (the people its home names by that relation, such as home:lead, read live), or <blueprint>:<key>#<relation> (the people another entity names by that relation, read live). A reader sees the editions as published and nothing live: no layout, query, preview, schedule, or entity its rows point at that they may not see already.', overridable: false, spread: false },
      editions: { type: 'number', title: 'Editions', description: 'How many editions it has published.', overridable: false },
      last_published_at: { type: 'datetime', title: 'Last published', overridable: false },
      summary: { type: 'string', title: 'Summary', description: 'What the newest edition says, in a line.', overridable: false },
      headline: { type: 'object', title: 'Headline', description: 'The newest edition\'s headline numbers, by stat name.', overridable: false },
      status: { type: 'enum', values: LEVELS, overridable: false },
      status_reason: { type: 'string', overridable: false },
      created_at: { type: 'datetime', overridable: false },
      url: { type: 'url', title: 'Report page', overridable: false },
    },
    relations: {},
  },
  {
    id: EDITION_BLUEPRINT,
    title: 'Report edition',
    group: 'Orrery',
    description:
      'History: one published copy of a report, kept for people to read and compare, counted from when it was published and let go when that is older than the hub keeps editions (two years unless the estate says otherwise). It holds what the edition said in a line, its headline numbers, the layout version it used, and who or what started it. Its body and its data, as read then, are kept by the hub beside it and read from its page. Whoever may see the report sees its editions, and a reader the report names reads them on the report\'s page. A run that published nothing is no edition.',
    icon: 'history',
    fields: {
      number: { type: 'number', title: 'Edition', overridable: false },
      published_at: { type: 'datetime', title: 'Published', overridable: false },
      summary: { type: 'string', title: 'Summary', description: 'What the edition says, in a line: its first narrative\'s opening, else its headline numbers, else the first words of its text.', overridable: false },
      headline: { type: 'object', title: 'Headline', description: 'Its headline numbers, by stat name, as published.', overridable: false },
      layout_version: { type: 'number', title: 'Layout version', overridable: false },
      period: { type: 'string', title: 'Period', description: 'The period it covers, such as 2026-03, when its report covers a kind of period.', overridable: false },
      revision: { type: 'number', title: 'Revision', description: 'Which publish of its period it is: 1 for the first. The newest revision of a period is the one shown for it.', overridable: false },
      started_by: { type: 'user', title: 'Started by', description: 'Who asked for the publish, or whose schedule fired it.', overridable: false },
      schedule: { type: 'string', title: 'Schedule', description: 'The schedule that fired it, when one did.', overridable: false },
      run: { type: 'string', title: 'Run', description: 'The run that published it.', overridable: false },
      body_url: { type: 'url', title: 'Body', description: 'The edition drawn as a mail-ready page.', overridable: false },
      data_url: { type: 'url', title: 'Data', description: 'Its data sets, as read when it was published, as JSON.', overridable: false },
      url: { type: 'url', title: 'Edition page', overridable: false },
    },
    relations: {
      report: { target: REPORT_BLUEPRINT, title: 'Report', inverseTitle: 'Editions', description: 'The report it is an edition of.' },
    },
  },
  {
    id: SAFE_PATH_BLUEPRINT,
    title: 'Safe path',
    group: 'Orrery',
    description:
      "Inventory: one way a change reaches one thing without changing it in place, such as a staging slot's swap or a rolling restart, and when the watch last proved it. Having a path is no proof, so a record is made only once a change went through the path and the watch saw what it did: a change the watch saw cause no stop moves `proven_at` forward, one it saw do harm moves `failed_at`, and one it could not see moves neither. Keyed `<blueprint>/<key>/<path>` of its thing, so a judge reads it by blueprint, key, and path. It links to its thing through one relation for each blueprint (`of_<blueprint>`), so each thing's page lists its safe paths. Status is green while the path was proven after it last did harm, and red otherwise. Seen by whoever sees its thing, until an admin says otherwise. The hub writes it from the watch's verdicts: change it by a watched change, never by hand.",
    icon: 'shield',
    standalone: true,
    status: { field: 'status' },
    fields: {
      path: { type: 'string', title: 'Path', description: 'How the change reached the thing: swap, rolling, or a path the estate names. Never in-place.', overridable: false },
      subject_blueprint: { type: 'string', title: 'Thing blueprint', description: 'The blueprint of the thing the path reaches.', overridable: false },
      subject_key: { type: 'string', title: 'Thing key', description: 'The key of the thing the path reaches.', overridable: false },
      proven_at: { type: 'datetime', title: 'Last proven', description: 'When the watch last saw a change through this path cause no stop: the end of its window.', overridable: false },
      proven_run: { type: 'string', title: 'Proven by run', description: 'The run whose change last proved it.', overridable: false },
      failed_at: { type: 'datetime', title: 'Last failed', description: 'When the watch last saw a change through this path do harm: the end of its window.', overridable: false },
      failed_run: { type: 'string', title: 'Failed by run', description: 'The run whose change last did harm through it.', overridable: false },
      status: { type: 'enum', values: LEVELS, overridable: false },
      status_reason: { type: 'string', overridable: false },
    },
    relations: {},
  },
]

/** The prefix of the report blueprint's relations: `home_<blueprint>` links a report to its home, an entity of that blueprint. */
export const HOME_OF = 'home_'

/** The report blueprint's relations: one for each blueprint a report's home is in, made from those blueprints. */
export function reportRelations(homes: readonly string[], blueprints: Pick<Blueprints, 'get' | 'resolve'>): Record<string, RelationDef> {
  const targets = [...new Set(homes.map((id) => blueprints.resolve(id)))].filter((id) => blueprints.get(id)).sort()
  return Object.fromEntries(targets.map((id) => [`${HOME_OF}${id}`, { target: id, title: 'Home', inverseTitle: 'Reports', description: 'The entity the report belongs to, usually a team: whoever owns it changes and publishes the report.' }]))
}

/** How long editions are kept when the estate says nothing. */
export const EDITION_KEEP_DAYS = 730

/** The prefix of the schedule blueprint's relations: `on_<blueprint>` links a schedule to the entities of that blueprint it runs on. */
const RUNS_ON = 'on_'

/**
 * The schedule blueprint's relations: one for each blueprint an action runs
 * on, so a schedule links to what it runs on whatever kind it is. Made from
 * the actions as they stand, and only for a blueprint that exists.
 */
export function scheduleRelations(actions: Pick<Action, 'blueprint'>[], blueprints: Pick<Blueprints, 'get' | 'resolve'>): Record<string, RelationDef> {
  const targets = [...new Set(actions.flatMap((a) => actionTargets(a).map((id) => blueprints.resolve(id))))].sort()
  // Made from the target's id alone, so a change to its title, or anything else of it, moves no relation here.
  return Object.fromEntries(
    targets.filter((id) => blueprints.get(id)).map((id) => [`${RUNS_ON}${id}`, { target: id, many: true, title: 'Runs on', inverseTitle: 'Schedules', description: 'What this schedule runs on: what it names, or what its filter or saved query matched when it was last saved or fired.' }]),
  )
}

/** The safe path blueprint's relations: one for each blueprint a safe path's thing is in, and only for a blueprint that exists. */
export function safePathRelations(things: readonly string[], blueprints: Pick<Blueprints, 'get' | 'resolve'>): Record<string, RelationDef> {
  const targets = [...new Set(things.map((id) => blueprints.resolve(id)))].filter((id) => blueprints.get(id)).sort()
  return Object.fromEntries(targets.map((id) => [`${SAFE_PATH_OF}${id}`, { target: id, title: 'Thing', inverseTitle: 'Safe paths', description: 'The thing this path reaches: a change through it was watched there.' }]))
}

/**
 * The rule a hub blueprint is written with. Subjects are the hub's to name:
 * an admin opens a hub blueprint to whoever sees what its entities link to,
 * or not, and the rule names every relation the blueprint has then.
 */
function ruleOf(id: string, given: AccessRule | undefined, relations: Record<string, RelationDef>): AccessRule {
  // An edition is seen by whoever sees its report, whatever an admin opened: it is the report's, read later.
  if (id === EDITION_BLUEPRINT) return { grants: [], subjects: ['report'] }
  // A report is seen by whoever sees its home until an admin says otherwise: a team's report is the team's to read.
  given ??= id === REPORT_BLUEPRINT ? { grants: [], subjects: ['home'] } : undefined
  // A safe path is seen by whoever sees its thing until an admin says otherwise: it is a fact about the thing.
  given ??= id === SAFE_PATH_BLUEPRINT ? { grants: [], subjects: ['thing'] } : undefined
  if (!given) return ADMINS_ONLY
  const { subjects, named: _named, closedBy: _closedBy, ...rest } = given
  const all = Object.keys(relations)
  const rule = subjects?.length && all.length ? { ...rest, subjects: all } : rest
  // Whatever an admin opens, a report's owner sees it, and a closed one is seen by its owner alone (ORY-2009).
  return id === REPORT_BLUEPRINT ? { ...rule, named: ['owner'], closedBy: 'closed' } : rule
}

/** Where an admin's choice of who sees each of the hub's own blueprints is kept, by blueprint id. */
const HUB_ACCESS_KEY = 'hub.access'

/** A rule with no grants lets nobody in, so only an admin sees the blueprint. That is where every hub blueprint starts. */
const ADMINS_ONLY: AccessRule = { grants: [] }

export function isHubBlueprint(id: string): boolean {
  return HUB_BLUEPRINTS.some((spec) => spec.id === id)
}

async function hubAccess(db: Db): Promise<Record<string, AccessRule>> {
  const row = await db.query<{ value: Record<string, AccessRule> }>('SELECT value FROM settings WHERE key = $1', [HUB_ACCESS_KEY])
  return row.rows[0]?.value ?? {}
}

/** What of the hub's blueprints follows the estate: each part left out keeps what the blueprint holds. */
export interface HubShape {
  /** The schedule blueprint's relations, from the actions (`scheduleRelations`). */
  schedules?: Record<string, RelationDef>
  /** The report blueprint's relations, from the reports' homes (`reportRelations`). */
  reports?: Record<string, RelationDef>
  /** The safe path blueprint's relations, from the things safe paths are of (`safePathRelations`). */
  safePaths?: Record<string, RelationDef>
  /** Days an edition is kept, from when it was published. */
  editionKeepDays?: number
}

/**
 * Writes the hub's own blueprints as this version defines them. Everything
 * about them is the hub's except who sees them: that is the access an admin
 * gave, and admins only until one does; a report is seen by whoever sees its
 * home until then, and an edition always by whoever sees its report. What
 * follows the estate (`HubShape`) is written when given; left out, what the
 * blueprint holds is kept, so a hub that starts before it reads its actions
 * or its reports drops no link.
 */
export async function ensureHubBlueprints(db: Db, blueprints: Blueprints, entities: Entities, shape: HubShape = {}): Promise<void> {
  const given = await hubAccess(db)
  for (const spec of HUB_BLUEPRINTS) {
    const held = blueprints.get(spec.id)
    const follows = spec.id === SCHEDULE_BLUEPRINT ? shape.schedules : spec.id === REPORT_BLUEPRINT ? shape.reports : spec.id === SAFE_PATH_BLUEPRINT ? shape.safePaths : undefined
    const relations = spec.id === SCHEDULE_BLUEPRINT || spec.id === REPORT_BLUEPRINT || spec.id === SAFE_PATH_BLUEPRINT ? (follows ?? held?.relations ?? {}) : spec.relations
    const days = shape.editionKeepDays ?? (held?.lifecycle?.expire ? Math.round(parseDuration(held.lifecycle.expire.after) / 86_400_000) : EDITION_KEEP_DAYS)
    const lifecycle = spec.id === EDITION_BLUEPRINT ? { lifecycle: { expire: { after: `${days}d`, field: 'published_at' } } } : {}
    await blueprints.save({ ...spec, ...lifecycle, relations, access: ruleOf(spec.id, given[spec.id], relations) }, { kind: 'hub' }, 'hub', (bp, field) => entities.valuesOf(bp, field))
  }
}

/** Sets who sees one of the hub's own blueprints. Null puts it back to admins only. */
export async function setHubAccess(db: Db, blueprints: Blueprints, entities: Entities, id: string, rule: AccessRule | null, log: Logger): Promise<void> {
  const given = await hubAccess(db)
  if (rule && (hasRule(rule) || rule.subjects?.length)) given[id] = rule
  else delete given[id]
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [HUB_ACCESS_KEY, JSON.stringify(given)])
  await ensureHubBlueprints(db, blueprints, entities)
  log.info('access to a hub blueprint changed', { blueprint: id, grants: given[id]?.grants.length ?? 0, bySubjects: !!given[id]?.subjects?.length, adminsOnly: !given[id] })
}

const RENAMED: Record<string, string> = { source: SOURCE_BLUEPRINT, runner: RUNNER_BLUEPRINT }

/**
 * Earlier versions loaded a catalog directory from the image as the `builtin`
 * git source. Where that source is still registered, everything it defined is
 * handed to the web app as editable, its `source` and `runner` blueprints
 * move to their reserved ids with every entity they hold, and the source is
 * dropped. Runs before anything is cached.
 */
export async function retireBuiltinCatalog(db: Db, log: Logger): Promise<void> {
  const found = await db.query(`SELECT 1 FROM sources WHERE id = 'builtin'`)
  if (!found.rowCount) return
  const moved: string[] = []
  const handed = await db.tx(async (client) => {
    for (const [from, to] of Object.entries(RENAMED)) {
      const old = await client.query(`DELETE FROM blueprints WHERE id = $1 AND origin->>'source' = 'builtin'`, [from])
      if (!old.rowCount) continue
      moved.push(from)
      for (const table of ['entities', 'relations', 'changes', 'grid_layouts', 'scorecard_history', 'field_history', 'check_results', 'alerts', 'relation_rules', 'alert_rules']) {
        await client.query(`UPDATE ${table} SET blueprint = $2 WHERE blueprint = $1`, [from, to])
      }
      await client.query(`UPDATE relations SET target_blueprint = $2 WHERE target_blueprint = $1`, [from, to])
      await client.query(`UPDATE relation_rules SET target = $2 WHERE target = $1`, [from, to])
      await client.query(`UPDATE scorecards SET spec = jsonb_set(spec, '{blueprint}', to_jsonb($2::text)) WHERE spec->>'blueprint' = $1`, [from, to])
      const others = await client.query<{ id: string; spec: BlueprintSpec }>('SELECT id, spec FROM blueprints')
      for (const bp of others.rows) {
        const targets = Object.values(bp.spec.relations ?? {}).filter((r) => r.target === from)
        if (!targets.length) continue
        for (const r of targets) r.target = to
        await client.query('UPDATE blueprints SET spec = $2 WHERE id = $1', [bp.id, JSON.stringify(bp.spec)])
      }
      const layout = await client.query<{ value: ModelLayout }>(`SELECT value FROM settings WHERE key = 'model.layout'`)
      const value = layout.rows[0]?.value
      if (value) {
        const positions = Object.fromEntries(Object.entries(value.positions).map(([id, p]) => [id === from ? to : id, p]))
        const next: ModelLayout = { positions, hidden: value.hidden.map((id) => (id === from ? to : id)) }
        await client.query(`UPDATE settings SET value = $1 WHERE key = 'model.layout'`, [JSON.stringify(next)])
      }
    }
    let count = 0
    for (const table of ['blueprints', 'relation_rules', 'scorecards', 'alert_rules']) {
      const res = await client.query(`UPDATE ${table} SET origin = '{"kind":"ui"}' WHERE origin->>'source' = 'builtin'`)
      count += res.rowCount ?? 0
    }
    await client.query(`DELETE FROM tokens WHERE source = 'builtin'`)
    await client.query(`DELETE FROM sources WHERE id = 'builtin'`)
    await record(client, 'source.changed', null, 'builtin', null, { removed: true })
    return count
  })
  log.info('built-in catalog retired: its definitions are now editable in the web app', { definitions: handed, movedToReservedIds: moved })
}

/**
 * The actions the hub brings: the ones its own reports are made, changed,
 * previewed, published, closed and opened, handed over, moved to another home, and removed with. Each is a `report`
 * run, judged in `reports.ts` as the person who asked, so they are open to
 * everyone and refuse there whoever may not change the report. The reports
 * page and a report's own page offer them. An estate that wants one behind an approval defines its own beside it.
 */
/** The period a report's publish or preview covers (ORY-5012): its key, `current` for the one under way, or empty for the one that last closed. */
const PERIOD_INPUT = { type: 'string', title: 'Period', description: 'The period to cover, such as 2026-03-05 for a day, 2026-W10 for a week, 2026-03 for a month, or 2026-Q1 for a quarter. Say current for the period under way when the run is asked, read so far: a weekly schedule on a monthly report publishes the month so far, each firing its next revision. Leave it empty for the period that last closed, where the layout covers a kind of period; a layout that covers days reads today.', pattern: PERIOD_ASKED.source }

export const HUB_ACTIONS: Record<string, unknown>[] = [
  {
    id: 'orrery_report_new',
    title: 'New report',
    description: 'Makes a report owned by whoever asks, in one home, at its first layout version.',
    icon: 'chart',
    access: { everyone: true },
    inputs: {
      title: { type: 'string', required: true, title: 'Title' },
      home: { type: 'string', required: true, title: 'Home', description: 'The entity the report belongs to, as blueprint:key: usually a team.' },
      layout: { type: 'markdown', required: true, title: 'Layout' },
      recipients: { type: 'email', many: true, title: 'Recipients' },
      closed: { type: 'boolean', title: 'Closed to its home', description: 'Made closed, so it is never open for a moment: only you, its readers, and admins see it, though it belongs to its home.' },
    },
    backend: { type: 'report', verb: 'create' },
  },
  {
    id: 'orrery_report_edit',
    title: 'Edit layout',
    description: 'Changes a report\'s layout, kept as its next version.',
    icon: 'file',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true },
    inputs: { layout: { type: 'markdown', required: true, title: 'Layout', default: '{{ entity.fields.layout }}' }, note: { type: 'string', title: 'What changed' } },
    backend: { type: 'report', verb: 'edit' },
  },
  {
    id: 'orrery_report_restore',
    title: 'Put a version back',
    description: 'Makes an older layout version the report\'s next version.',
    icon: 'history',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true },
    inputs: { version: { type: 'number', required: true, title: 'Version' } },
    backend: { type: 'report', verb: 'edit' },
  },
  {
    id: 'orrery_report_preview',
    title: 'Preview',
    description: 'Draws the next edition without keeping or sending it. Saved queries are read afresh; a tool\'s rows come from the newest edition unless fresh is asked.',
    icon: 'eye',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true, tiers: ['read'] },
    inputs: { fresh: { type: 'boolean', title: 'Read everything afresh' }, period: PERIOD_INPUT },
    backend: { type: 'report', verb: 'preview' },
  },
  {
    id: 'orrery_report_publish',
    title: 'Publish',
    description: 'Publishes the report\'s next edition and sends it to its recipients. A report that covers a kind of period publishes the one that last closed, or the period named; publishing a period again makes its next revision.',
    icon: 'rocket',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    schedule: { min: '1h' },
    access: { everyone: true, tiers: ['read'] },
    inputs: { period: PERIOD_INPUT },
    backend: { type: 'report', verb: 'publish' },
  },
  {
    id: 'orrery_report_recipients',
    title: 'Change recipients',
    description: 'Sets who each edition is sent to.',
    icon: 'mail',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true },
    inputs: { recipients: { type: 'email', many: true, required: true, title: 'Recipients', default: '{{ entity.fields.recipients }}' } },
    backend: { type: 'report', verb: 'recipients' },
  },
  {
    id: 'orrery_report_readers',
    title: 'Change readers',
    description: 'Sets who reads the report\'s published editions though they may not see its home or its data: people, everyone who signs in, an audience, or the people its home names by a relation. A reader sees the editions as published and nothing live.',
    icon: 'eye',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true },
    inputs: { readers: { type: 'string', many: true, title: 'Readers', description: 'Each a sign-in address, everyone, audience:<id> for an audience of the access policy, home:<relation> for the people its home names by that relation (home:lead), or <blueprint>:<key>#<relation> for the people another entity names (team:quality#lead). Audiences and entities are read live. Leave it empty to name no reader.', current: '{{ entity.fields.readers }}' } },
    backend: { type: 'report', verb: 'readers' },
  },
  {
    id: 'orrery_report_close',
    title: 'Close or open',
    description: 'Closes the report to its home, or opens it again. While closed it keeps its home, but nobody sees it for seeing or owning the home: only its owner, its readers (its editions alone), and admins see it, and only its owner and admins change it.',
    icon: 'lock',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true },
    inputs: { closed: { type: 'boolean', required: true, title: 'Closed to its home', description: 'On to close it, off to open it to its home again.' } },
    backend: { type: 'report', verb: 'close' },
  },
  {
    id: 'orrery_report_hand',
    title: 'Hand over',
    description: 'Gives the report, and every schedule that publishes it, to a new owner. Its data is read as them from then on.',
    icon: 'handshake',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true },
    inputs: { owner: { type: 'email', required: true, title: 'New owner', description: 'Their sign-in address. They must be able to read everything it names; they see the report as its owner, closed or open.' } },
    backend: { type: 'report', verb: 'hand' },
  },
  {
    id: 'orrery_report_move',
    title: 'Move home',
    description: 'Moves the report to another home, keeping its owner, editions, and schedules. Whoever sees the new home reads it from then on, and whoever saw it only through the old one no longer does.',
    icon: 'home',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true },
    inputs: { home: { type: 'string', required: true, title: 'New home', description: 'The entity the report belongs to from now on, as blueprint:key: usually a team. You must be able to see it.' } },
    backend: { type: 'report', verb: 'move' },
  },
  {
    id: 'orrery_report_remove',
    title: 'Remove report',
    description: 'Removes the report, its editions, and what they keep.',
    icon: 'file',
    blueprint: REPORT_BLUEPRINT,
    listed: false,
    access: { everyone: true },
    backend: { type: 'report', verb: 'remove' },
  },
]
