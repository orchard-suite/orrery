// Wires every part of the hub together. main.ts and the tests share it.

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Hono } from 'hono'
import { Access, parseAliases } from './access.ts'
import { Actions, sendsSecret } from './actions.ts'
import { guardOwnPorts } from './outbound.ts'
import { Batches } from './batches.ts'
import { ChangeSets } from './change-sets.ts'
import { Queries } from './queries.ts'
import { Schedules } from './schedules.ts'
import { Reports } from './reports.ts'
import { Approvals } from './approvals.ts'
import { Explains } from './explain.ts'
import { Works } from './work.ts'
import { ScheduleRecords } from './schedule-records.ts'
import type { Identity } from '../shared/model.ts'
import { pruneActivity } from './activity.ts'
import { accessTokenIdentity, identityOf, LOCAL, type AppEnv } from './auth.ts'
import { Alerts } from './alerts.ts'
import { Blueprints } from './blueprints.ts'
import { Bridge } from './bridge.ts'
import { Deriver } from './derive.ts'
import { ensureHubBlueprints, HUB_ACTIONS, retireBuiltinCatalog } from './builtin.ts'
import { SafePaths } from './safe-paths.ts'
import { Verdicts } from './verdicts.ts'
import { Triggers } from './triggers.ts'
import { LogWrites } from './log-writes.ts'
import { Datasets } from './datasets.ts'
import { Checks } from './checks.ts'
import { Scorecards } from './scorecards.ts'
import type { Config } from './config.ts'
import { connectionOf, Db } from './db.ts'
import { Entities } from './entities.ts'
import { Events } from './events.ts'
import { Lists } from './lists.ts'
import { Findings } from './findings.ts'
import { GitSources } from './git.ts'
import { Icons } from './icons.ts'
import { Pictures } from './pictures.ts'
import { createApp } from './http.ts'
import { AGENT_TOOLS } from './mcp.ts'
import { createLogger, type Logger } from './log.ts'
import { Budgets } from './budgets.ts'
import { Previews } from './previews.ts'
import { Load } from './load.ts'
import { Cardinality } from './cardinality.ts'
import { Presence } from './presence.ts'
import { Pins } from './pins.ts'
import { Stars } from './stars.ts'
import { Walks } from './walks.ts'
import { Preferences } from './preferences.ts'
import { Askers } from './askers.ts'
import { Welcome } from './welcome.ts'
import { Reader } from './read.ts'
import { Rules } from './rules.ts'
import { Runs } from './runs.ts'
import { SecretBox } from './secrets.ts'
import { Sources } from './sources.ts'
import { idTokenVerifier, type IdTokenVerifier } from './signin.ts'
import { Behalf, parseDelegates, takesOwnSignIn } from './behalf.ts'
import { identityFromEnv, type WorkloadIdentity } from './workload.ts'
import { Holds } from './holds.ts'
import { Vetting } from './vetting.ts'
import { Visibility } from './visibility.ts'
import { WALK_CONNECTIONS } from './ownership.ts'
import { audienceGrants, holdOn } from '../shared/policy.ts'
import { Writes } from './writes.ts'
import { ColumnStandards } from './standard.ts'
import { Conventions } from './conventions.ts'
import { FieldHistory } from './history.ts'
import { Past } from './past.ts'
import { PlanNames } from './plan-names.ts'
import { ValueHistory } from './value-history.ts'
import { BROWSER_EVENTS, CHANGE_EVENTS, HUB_EVENTS } from '../shared/usage.ts'
import { observeHub, observeRunners, seedCounts, timeQueries, timed } from './metrics.ts'
import { changeJudge } from './judge.ts'
import { OAuth } from './oauth.ts'
import { Watch } from './watch.ts'

export interface Hub {
  app: Hono<AppEnv>
  watch: Watch
  db: Db
  /** The database as the walks of what people own reach it: connections of their own. */
  walks: Db
  blueprints: Blueprints
  standards: ColumnStandards
  conventions: Conventions
  welcome: Welcome
  preferences: Preferences
  entities: Entities
  reader: Reader
  rules: Rules
  runs: Runs
  sources: Sources
  writes: Writes
  load: Load
  cardinality: Cardinality
  budgets: Budgets
  previews: Previews
  holds: Holds
  access: Access
  findings: Findings
  git: GitSources
  scorecards: Scorecards
  history: FieldHistory
  /** The history of every stored value and link, and the catalog read as of a moment (ORY-3004). */
  values: ValueHistory
  past: Past
  alerts: Alerts
  checks: Checks
  actions: Actions
  batches: Batches
  changeSets: ChangeSets
  queries: Queries
  schedules: Schedules
  reports: Reports
  datasets: Datasets
  approvals: Approvals
  works: Works
  scheduleRecords: ScheduleRecords
  safePaths: SafePaths
  triggers: Triggers
  /** Everyone enrolled, as the hub judges each now. */
  people: () => Identity[]
  events: Events
  lists: Lists
  icons: Icons
  pictures: Pictures
  visibility: Visibility
  deriver: Deriver
  log: Logger
  webDir: string | null
  /** The periodic pass: lifecycle, scorecard and field history, stale alerts, check results for gone checks, action runs nobody reported on, old activity. */
  tick(): Promise<void>
  /**
   * Reads again everything the hub keeps in memory, and drops every kept
   * answer and every browser's: another hub that served beside this one may
   * have changed any of it. Run when this hub takes the lead.
   */
  catchUp(): Promise<void>
  /** What this hub and the others on its database tell each other. Started by whoever runs the hub, and stopped with it. */
  bridge: Bridge
  /** Stops asking for traffic: `/readyz` answers 503 from here on. */
  drain(): void
  close(): Promise<void>
}

export async function createHub(config: Config, version: string, opts: { reset?: boolean; idTokens?: IdTokenVerifier; judgeFetch?: typeof fetch } = {}): Promise<Hub> {
  const log = createLogger('orrery')
  guardOwnPorts([config.PORT, config.INGEST_PORT])
  const dataDir = resolve(config.DATA_DIR)
  const dbLog = createLogger('db')
  const db = new Db(connectionOf(config), dbLog, { max: config.DATABASE_POOL_MAX, statementSeconds: config.DATABASE_STATEMENT_SECONDS })
  // The ledger is made from the database, so the statements are counted through a holder it fills once it is there.
  const spent: { note: Load['note'] } = { note: () => undefined }
  timeQueries(db.pool, dbLog, (work, ms, rows) => spent.note('db', work, { calls: 1, ms, rows }))
  // What a person owns is read before a page answers: its reads and the keeper's passes have connections of their own, so a slow read
  // never holds the ones they wait for, and they never hold a page's.
  const walking = new Db(connectionOf(config), dbLog, { max: WALK_CONNECTIONS, statementSeconds: config.DATABASE_STATEMENT_SECONDS })
  timeQueries(walking.pool, dbLog, (work, ms, rows) => spent.note('db', work, { calls: 1, ms, rows }))
  await db.migrate(log)
  if (opts.reset) await db.reset()
  const secrets = SecretBox.load(config.SECRET_KEY, dataDir, log)
  const events = new Events()
  const blueprints = new Blueprints(db, createLogger('blueprints'))
  const writes = new Writes(db, createLogger('writes'))
  await writes.load()
  const load = new Load(db, createLogger('load'))
  spent.note = (kind, name, add) => load.note(kind, name, add)
  const budgets = new Budgets(db, load, createLogger('budgets'))
  await budgets.read()
  const previews = new Previews(db, createLogger('previews'))
  await previews.read()
  const sources = new Sources(db, secrets, writes, createLogger('sources'))
  await retireBuiltinCatalog(db, log)
  await blueprints.load()
  const standards = new ColumnStandards(db, createLogger('standards'))
  await standards.load()
  const conventions = new Conventions(db, createLogger('conventions'))
  await conventions.load()
  const welcome = new Welcome(db, createLogger('welcome'))
  await welcome.load()
  await sources.load()
  await sources.ensureBuiltins()
  const access = new Access(db, events, createLogger('access'), parseAliases(config.EMAIL_DOMAIN_ALIASES))
  await access.load()
  const entities = new Entities(db, blueprints, events, writes, load, createLogger('entities'))
  entities.full = (blueprint) => budgets.full(blueprint)
  await ensureHubBlueprints(db, blueprints, entities, { editionKeepDays: config.REPORT_KEEP_DAYS })
  const webDir = resolve(import.meta.dirname, '../../dist/web')
  // The built-in brand files: the web app's source beside the server where it is there, the web app's build in the image.
  const brandDir = [resolve(import.meta.dirname, '../web/public/icons'), resolve(webDir, 'icons')].find((dir) => existsSync(dir)) ?? null
  const icons = new Icons(db, events, createLogger('icons'), brandDir)
  await icons.load()
  const reader = new Reader(db, blueprints, sources, icons)
  const pictures = new Pictures(db, createLogger('pictures'))
  await pictures.load()
  reader.pictures = pictures
  const lists = new Lists(reader, events, load, createLogger('lists'), db, version)
  const rules = new Rules(db, blueprints, reader, events, createLogger('rules'), load)
  await rules.load()
  const runs = new Runs(db, blueprints, sources, entities, rules, events, createLogger('runs'))
  await runs.load()
  reader.seenAt = (row) => runs.seenAt(row)
  const findings = new Findings(db, blueprints, sources, rules, reader, lists, budgets, conventions, { settleMs: config.FINDINGS_SETTLE_SECONDS * 1000, works: config.ROLE !== 'api', log: createLogger('findings') })
  const checks = new Checks(db, blueprints, secrets, events, createLogger('checks'))
  const alerts = new Alerts(db, blueprints, reader, entities, events, createLogger('alerts'))
  await alerts.load()
  reader.attach({ checks, alerts })
  const scorecards = new Scorecards(db, blueprints, reader, createLogger('scorecards'))
  await scorecards.load()
  const history = new FieldHistory(db, blueprints, reader, events, createLogger('history'))
  const cardinality = new Cardinality(db, blueprints, createLogger('cardinality'))
  if (config.ROLE !== 'worker') observeRunners(() => actions.runnerReadings(), log)
  seedCounts([...Object.values(CHANGE_EVENTS).flatMap((e) => (e ? [{ event: e, source: 'api' as const }] : [])), ...HUB_EVENTS.map((e) => ({ event: e, source: 'api' as const })), ...BROWSER_EVENTS.map((e) => ({ event: e, source: 'web' as const }))], AGENT_TOOLS)
  const presence = new Presence(db, createLogger('presence'))
  const pins = new Pins(db, createLogger('pins'))
  const stars = new Stars(db)
  const walks = new Walks(db, createLogger('walks'))
  const preferences = new Preferences(db, createLogger('preferences'))
  observeHub({ queued: async () => Number((await db.query<{ n: string }>('SELECT count(*)::text AS n FROM derive_queue')).rows[0]?.n ?? 0), present: () => presence.count() }, version, log)
  const askers = new Askers({ personOf: (address) => visibility.personOf(address), zoneOf: async (address) => (await preferences.of(address)).timeZone })
  const visibility = new Visibility(db, walking, blueprints, reader, events, createLogger('visibility'), config.ROLE !== 'api')
  await visibility.load()
  // Held entities (ORY-2005): the view leaves out what waits to be vetted, and a write holds what arrives on a held blueprint.
  const holds = new Holds(db, createLogger('holds'))
  await holds.load()
  visibility.attachHolds(holds)
  entities.holding = { held: (blueprint) => !!holdOn(visibility.accessPolicy(), blueprint), hold: (client, refs, at) => holds.hold(client, refs, at) }
  const vetting = new Vetting({ db, holds, reader, events, policy: () => visibility.accessPolicy(), log: createLogger('vetting') })
  pictures.person = () => visibility.personSetting()
  pictures.peopleOf = async (address) => {
    const ref = await visibility.personOf(address)
    return ref ? [ref] : []
  }
  pictures.custom = (name) => icons.has(name)
  // Derived state: every writer queues what it touched, the leader derives and stores it, and reads are lookups.
  const deriver = new Deriver({ db, reader, blueprints, sources, rules, events, load, log: createLogger('derive') }, { batch: config.DERIVE_BATCH, budgetMs: config.DERIVE_BUDGET_MS, inlineMax: config.DERIVE_INLINE_MAX })
  for (const part of [entities, rules, runs, checks, alerts, history, sources, pictures]) part.queue = deriver
  reader.onUnderived = (refs) => void deriver.enqueue(db, refs).catch((error) => log.warn('could not queue underived rows', { error }))
  reader.ensureDerived = (blueprint, staleBefore, keys) => deriver.ensure(blueprint, staleBefore, keys)
  // A model change moves every entity of the blueprint and of everything that reads it; a scorecard change moves what it scores.
  const dependents = (ids: string[]) => blueprints.list().filter((bp) => ids.includes(bp.id) || [...(reader.readsFor(bp.id) ?? new Set(blueprints.list().map((b) => b.id)))].some((r) => ids.includes(r))).map((bp) => bp.id)
  blueprints.onChanged = (ids) => deriver.enqueueBlueprints(db, dependents(ids))
  scorecards.onChanged = (ids) => deriver.enqueueBlueprints(db, dependents(ids))
  // A blueprint's order of sources moved: what its entities show follows it before the save answers.
  blueprints.onRanked = async (id, actor) => {
    await entities.rerank(id, actor)
  }
  entities.guard((blueprint, names, source) => visibility.refusesForeignWrite(blueprint, names, source))
  visibility.attachScorecards(scorecards)
  visibility.attachRules(rules)
  rules.onLoad(() => visibility.refresh())
  // A run asked for by a person carries only what that person may see; one asked for by a machine token is not restricted.
  const viewOf = (requester: string) => {
    const person = access.find(requester)
    return visibility.view(person ? { kind: 'user', name: person.email, admin: person.admin, roles: person.roles, permissions: [] } : { kind: 'token', name: requester, admin: false, roles: [], permissions: [] })
  }
  const delegates = parseDelegates(config.AUTH_DELEGATES)
  let behalfIdentity: WorkloadIdentity | null = null
  // A delegate that takes the hub's own sign-in is handed it as it is; only one that needs its token traded needs the pod's identity.
  const traded = Object.keys(delegates).filter((name) => !takesOwnSignIn(delegates[name]!, config.AUTH_AUDIENCE))
  if (Object.keys(delegates).length) log.info('the hub may call other APIs as the person who asked', { delegates: Object.keys(delegates), traded })
  if (traded.length) {
    try {
      behalfIdentity = identityFromEnv(process.env)
    } catch (error) {
      log.warn('delegates are set but the hub has no workload identity: a run that calls as a person will fail', { delegates: traded, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  const behalf = new Behalf(delegates, behalfIdentity, secrets, undefined, undefined, config.AUTH_AUDIENCE ?? null)
  // Everyone who signs in, as the hub judges each now. With no sign-in, every request is the local admin, so a run asked as them acts as them.
  const people = (): Identity[] => [...(config.AUTH_MODE === 'none' ? [LOCAL] : []), ...access.listUsers().map((u) => identityOf(u, access))]
  const planNames = new PlanNames({ db, blueprints, reader, log: createLogger('plan-names') })
  const actions = new Actions({ planNames, identityFor: (email) => people().find((p) => p.name === email) ?? null, db, blueprints, reader, sources, checks, events, viewOf, person: () => visibility.personSetting()?.blueprint ?? null, mayRun: (identity, action) => visibility.mayRun(identity, action), grantsLetIn: (address, grants) => visibility.grantsLetIn(address, grants), gate: (identity, action) => visibility.gate(identity, action), owned: (who) => visibility.ownedKept(who), asker: (who) => askers.of(who), entities, decides: (blueprint, names) => visibility.refusesRecordWrite(blueprint, names), pinned: async (identity) => (identity.kind === 'user' ? new Set((await pins.of(identity.name)).flatMap((p) => (p.kind === 'action' ? [p.id] : []))) : null), people: () => access.listUsers().map((u) => { const judged = identityOf({ ...u, admin: false }, access); return { ...judged, permissions: judged.permissions.filter((p) => p !== 'actions.approve') } }), deciding: async () => [...people(), ...(await sources.listTokens()).filter((t) => t.kind === 'access').map((t) => accessTokenIdentity(t, access))], seenBy: (identity) => visibility.view(identity), log: createLogger('actions'), publicUrl: config.PUBLIC_URL, githubApi: config.GITHUB_API_URL, behalf, timeoutMinutes: config.ACTION_TIMEOUT_MINUTES, judge: changeJudge(config.JUDGE_URL, config.JUDGE_TOKEN, createLogger('judge'), opts.judgeFetch), agentPersonDecides: config.AGENT_PERSON_DECIDES, version })
  await actions.load()
  await actions.ensureBuiltins(HUB_ACTIONS)
  await checks.nameOrigins(actions.list().flatMap((a) => sendsSecret(a, config.GITHUB_API_URL) ?? []))
  visibility.attach(actions)
  const batches = new Batches({ db, actions, reader, events, log: createLogger('batches') })
  const changeSets = new ChangeSets({ db, actions, events, people, viewOf: (identity) => visibility.view(identity), log: createLogger('change-sets') })
  actions.controlsSetsWith(changeSets)
  const datasets = new Datasets({ db, actions, reader, log: createLogger('datasets') })
  const values = new ValueHistory({ db, months: config.HISTORY_MONTHS, fineDays: config.HISTORY_FINE_DAYS, log: createLogger('value-history') })
  // When the history began is said as the hub first starts on its database, before anything is written (ORY-3004).
  await values.since()
  const past = new Past({ db, blueprints, sources, icons, history: values, model: reader, most: config.PAST_ENTITIES_MAX, atOnce: config.PAST_READS_AT_ONCE, waiting: config.PAST_READS_WAITING, log: createLogger('past') })
  const queries = new Queries({ db, actions, reader, blueprints, datasets, visibility, askers, past, history: values, log: createLogger('queries') })
  const schedules = new Schedules({ db, actions, batches, queries, reader, blueprints, identityFor: (email) => people().find((p) => p.name === email) ?? null, viewOf: (identity) => visibility.view(identity), events, log: createLogger('schedules') })
  const explains = new Explains({ behalf, actions, publicUrl: config.PUBLIC_URL, log: createLogger('explain') })
  const works = new Works({ db, blueprints, reader, log: createLogger('work') })
  const approvals = new Approvals({ works, db, blueprints, entities, reader, sources, actions, schedules, sets: changeSets, holds, held: (blueprint) => holdOn(visibility.accessPolicy(), blueprint), people, viewOf: (identity) => visibility.view(identity), person: () => visibility.personSetting(), personOf: (address) => visibility.personOf(address), publicUrl: config.PUBLIC_URL, log: createLogger('approvals') })
  actions.controlsSchedulesWith(schedules)
  actions.controlsHoldsWith(vetting)
  const reports = new Reports({ db, entities, reader, blueprints, sources, queries, actions, schedules, events, identityFor: (email) => people().find((p) => p.name.toLowerCase() === email.toLowerCase()) ?? null, arriving: (email) => identityOf({ email: email.toLowerCase(), admin: false, roles: [], firstSeenAt: null, lastSeenAt: null }, access), viewOf: (identity) => visibility.view(identity), viewNamed: (identity, ref) => visibility.viewNamed(identity, [ref]), zoneOf: async (person) => (await preferences.of(person)).timeZone, owns: (identity, home) => visibility.homeLetsIn(identity, home, true), grantsLetIn: (address, grants) => visibility.grantsLetIn(address, grants), audience: (id) => (visibility.accessPolicy().audiences.some((a) => a.id === id) ? audienceGrants(visibility.accessPolicy(), [id]) : null), publicUrl: config.PUBLIC_URL, icon: (name, theme) => icons.image(name, theme), log: createLogger('reports') })
  actions.controlsReportsWith(reports)
  const scheduleRecords = new ScheduleRecords({ db, entities, blueprints, actions, sources, schedules, events, publicUrl: config.PUBLIC_URL, log: createLogger('schedule-records') })
  // A change shows in the schedule blueprint at once on the hub that took it; an action's change moves what it links to.
  // A run, schedule, change set, or held entity that starts or stops waiting, or a change to who may decide one, shows in the approvals blueprint at once too.
  events.subscribe((event) => {
    if (event.type === 'schedules' || event.type === 'actions') scheduleRecords.soon()
    if ((event.type === 'action_run' && !event.log) || event.type === 'schedules' || event.type === 'actions' || event.type === 'access') approvals.soon()
    // An entity of a held blueprint arriving, held again, or going moves what waits to be vetted.
    else if (event.type === 'entity' && !event.values && holdOn(visibility.accessPolicy(), event.blueprint)) approvals.soon()
  })
  await approvals.load()
  await works.load()
  entities.inbox(() => approvals.setting()?.blueprint ?? null)
  if (approvals.setting()) await sources.ensureBuiltins([approvals.setting()!.blueprint])
  const safePaths = new SafePaths({ db, entities, blueprints, reader, sources, events, log: createLogger('safe-paths') })
  const verdicts = new Verdicts({ db, actions, safePaths, log: createLogger('verdicts') })
  const logWrites = new LogWrites({ db, log: createLogger('log-writes') })
  const triggers = new Triggers({ db, actions, identityFor: (email) => people().find((p) => p.name.toLowerCase() === email.toLowerCase()) ?? null, viewOf: (identity) => visibility.view(identity), log: createLogger('triggers') })
  const git = new GitSources({ db, blueprints, standards, conventions, welcome, entities, rules, runs, scorecards, alerts, actions, icons, sources, events, visibility, log: createLogger('git') }, dataDir)
  const oauth = new OAuth(db, createLogger('oauth'))
  const watch = new Watch(db, createLogger('watch'))
  const idTokens = opts.idTokens ?? (config.AUTH_MODE === 'proxy' && config.AUTH_ISSUER ? idTokenVerifier(config.AUTH_ISSUER, config.AUTH_AUDIENCE ?? '', undefined, config.AUTH_API_SCOPE) : undefined)
  let draining = false
  const app = createApp({ draining: () => draining, idTokens, oauth, watch, behalf, config, db, values, blueprints, standards, conventions, welcome, entities, reader, runs, rules, sources, writes, load, cardinality, budgets, previews, holds, vetting, access, findings, git, scorecards, alerts, checks, actions, batches, changeSets, queries, schedules, reports, datasets, approvals, explains, works, verdicts, logWrites, triggers, events, visibility, lists, icons, pictures, presence, pins, stars, walks, preferences, askers, log: createLogger('http'), version, webDir: existsSync(webDir) ? webDir : null })
  const tick = () => timed('lifecycle.tick', async () => {
    await runs.tick(config.TOMBSTONE_DAYS, config.RUN_DAYS, config.RELINK_MINUTES)
    await scorecards.recordHistory()
    await history.record()
    await alerts.expire()
    await checks.prune()
    await actions.expire()
    await reports.prune(config.RUN_IMAGE_DAYS)
    await safePaths.prune()
    await datasets.prune()
    await batches.ended()
    await changeSets.ended()
    await changeSets.abandoned()
    await pruneActivity(db, config.ACTIVITY_DAYS, log)
    await presence.prune()
    await oauth.prune()
    await watch.prune()
    await load.prune(config.LOAD_DAYS)
    await cardinality.measure()
    await deriver.reconcile()
  })
  const readAgain = async () => {
    await writes.flush()
    await writes.load()
    await budgets.read()
    await previews.read()
    await blueprints.load()
    await standards.load()
    await conventions.load()
    await welcome.load()
    await sources.load()
    await access.load()
    await icons.load()
    await pictures.load()
    await rules.load()
    await runs.load()
    await alerts.load()
    await scorecards.load()
    await visibility.load()
    await holds.load()
    await actions.load()
    await visibility.ownershipReload()
  }
  const catchUp = () => timed('hub.catch_up', async () => {
    await readAgain()
    rules.missed()
    // Only this hub read again: the others kept up all along, and told them, every answer they keep would move.
    for (const type of ['blueprints', 'access', 'icons', 'sources', 'actions'] as const) events.local({ type })
    const all = blueprints.list().map((bp) => bp.id)
    events.local({ type: 'derived', blueprints: all, titled: all })
    log.info('caught up: everything kept in memory read again')
  })
  // A hub that only serves leaves the re-link after a commit to the leader, which hears of the commit.
  if (config.ROLE === 'api') runs.relink = () => undefined
  const bridge = new Bridge(db, events, createLogger('bridge'), {
    // The tables every run moves are read alone; any other change reads everything again, as taking the lead does.
    reload: (tables) =>
      timed('hub.reload', async () => {
        if (tables.has('findings_kept')) await findings.load()
        if (tables.has('owned_state')) await visibility.ownershipReload()
        if (tables.has('owned_asks')) visibility.ownershipAsked()
        const rest = [...tables].filter((t) => t !== 'sources' && t !== 'scope_seen' && t !== 'source_writes' && t !== 'pictures' && t !== 'entity_holds' && t !== 'findings_kept' && t !== 'owned_state' && t !== 'owned_asks')
        if (rest.length) return readAgain()
        if (tables.has('entity_holds')) await holds.load()
        if (tables.has('pictures')) await pictures.load()
        if (tables.has('source_writes')) await writes.read()
        if (tables.has('sources')) await sources.load()
        if (tables.has('scope_seen')) await runs.load()
      }),
    catchUp,
  })
  return { people, app, watch, db, works, walks: walking, blueprints, standards, conventions, welcome, preferences, entities, reader, rules, runs, sources, writes, load, cardinality, budgets, previews, holds, access, findings, git, scorecards, history, values, past, alerts, checks, actions, batches, changeSets, queries, schedules, reports, datasets, approvals, scheduleRecords, safePaths, triggers, events, visibility, lists, icons, pictures, log, webDir: existsSync(webDir) ? webDir : null, deriver, tick, catchUp, bridge,
    drain: () => {
      draining = true
    },
    close: async () => {
      await bridge.stop()
      // A re-link a save left running behind its answer finishes before the pool it writes through ends.
      await rules.settled()
      await writes.flush()
      await load.flush()
      await lists.store()
      await visibility.stopOwnership()
      await walking.close()
      await db.close()
    },
  }
}
