import { serve } from '@hono/node-server'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { loadConfig, parseProductTargets } from './config.ts'
import { createHub } from './hub.ts'
import { Jobs } from './jobs.ts'
import { JournalPruner } from './ownership.ts'
import { Leadership } from './leader.ts'
import { stopHub } from './stopping.ts'
import { AnnalsForwarder } from './annals.ts'
import { NoticeForwarder } from './notices.ts'
import { DispatchChanges } from './dispatch-changes.ts'
import { WaitsEvents } from './waits-events.ts'
import { RunEvents } from './run-events.ts'
import { EntityEvents } from './entity-events.ts'
import { LightEvents } from './light-events.ts'
import { identityFromEnv, tokenSource } from './workload.ts'
import { createLogger } from './log.ts'
import { observeFields, observeProcess, startMetrics, timed } from './metrics.ts'
import { startTelemetry } from './telemetry.ts'
import type { ServerEvent } from '../shared/api.ts'

const config = loadConfig()
const version = (JSON.parse(readFileSync(resolve(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string }).version
const log = createLogger('orrery')
const telemetry = await startMetrics(log, version)
const usage = await startTelemetry(log, version)
const hub = await createHub(config, version)
observeProcess(hub.db, version)
const { app, git, checks } = hub
// The other hubs on the database hear what this one changes, and it hears them.
await hub.bridge.start()
await hub.lists.start(hub.events)

const session = serve({ fetch: (req) => app.fetch(req, { surface: 'session' }), port: config.PORT, hostname: config.HOST }, (info) => {
  log.info('session surface listening', { host: info.address, port: info.port, authMode: config.AUTH_MODE, idToken: config.AUTH_MODE === 'proxy' && Boolean(config.AUTH_ISSUER) && !config.AUTH_SESSION_HEADERS, publicUrl: config.PUBLIC_URL, web: hub.webDir !== null })
})
const machine = serve({ fetch: (req) => app.fetch(req, { surface: 'machine' }), port: config.INGEST_PORT, hostname: config.HOST }, (info) => {
  log.info('machine surface listening', { host: info.address, port: info.port, personScope: config.AUTH_API_SCOPE ?? null })
})

// Background work runs on the leading hub only. During a rollout the new hub
// serves beside the old one and takes the lead when the old one lets go.
const jobs = new Jobs(createLogger('jobs'))
jobs.add('git', config.GIT_POLL_MINUTES * 60_000, () => git.refreshAll('timer'))
jobs.add('derive clock', config.DERIVE_CLOCK_SECONDS * 1000, () => hub.deriver.clock())
jobs.add('checks', config.CHECK_MINUTES * 60_000, () => checks.runHub())
jobs.add('lifecycle', config.LIFECYCLE_MINUTES * 60_000, () => hub.tick())
jobs.add('action watch', config.ACTION_WATCH_SECONDS * 1000, () => hub.actions.watch())
// A run the hub carries itself, left under way by a hub that stopped, is settled as soon as that hub is gone.
jobs.add('action strays', 5000, () => hub.actions.strays())
// A retry's wait is a few seconds at its shortest, so its next try is handed on within five of being due.
jobs.add('action retries', 5000, () => hub.actions.retryDue())
// A run waiting its turn is handed on as the one before it ends; this is the backstop for a turn a stopped hub held.
jobs.add('action turns', 5000, () => hub.actions.turns())
// The next run of an ordered change set is handed on as the one before it succeeds; this is the backstop for a hand-on a stopped hub never made (ORY-5029).
jobs.add('change set lines', 5000, () => hub.actions.lines())
// A schedule fires within half a minute of its time.
jobs.add('action schedules', 30_000, () => hub.schedules.due())
// The hub's own approvals reach the estate's approvals blueprint as each changes; this is the backstop for a change a stopped hub never wrote.
jobs.add('approval records', 30_000, () => hub.approvals.pass())
// Every schedule that is still a job reaches the hub's schedule blueprint within half a minute, firings on any hub included.
jobs.add('schedule records', 30_000, () => hub.scheduleRecords.pass())
// The findings read the estate whole: the leader works them out and keeps them, so a hub that only serves never does.
jobs.add('findings', Math.max(config.FINDINGS_SETTLE_SECONDS, 5) * 1000, async () => void (await hub.findings.list()))
jobs.add('action retention', 60 * 60_000, () => hub.actions.prune(config.RUN_KEEP_DAYS, config.RUN_IMAGE_DAYS))
// The journal of moved links lets go of what every hub has read.
const journal = new JournalPruner(hub.db, createLogger('ownership'))
jobs.add('link journal', 5 * 60_000, () => journal.pass())
// What stood before the value history began is seeded once; after that the pass lets go of what retention keeps no longer (ORY-3004).
jobs.add('value history', 6 * 60 * 60_000, async () => {
  await hub.values.seed()
  await hub.values.compact()
})
const annals = config.ANNALS_URL && config.ANNALS_TOKEN ? new AnnalsForwarder(hub.db, { url: config.ANNALS_URL, token: config.ANNALS_TOKEN }, createLogger('annals')) : null
if (annals) jobs.add('annals', config.ANNALS_EVERY_SECONDS * 1000, () => timed('annals.forward', () => annals.pass()).catch((error) => log.warn('annals forward failed', { error })))
else log.info('annals forwarding off', { reason: 'ANNALS_URL or ANNALS_TOKEN unset' })
const notices = config.DISPATCH_URL && config.DISPATCH_TOKEN
  ? new NoticeForwarder({ db: hub.db, actions: hub.actions, batches: hub.batches, sets: hub.changeSets, schedules: hub.schedules, people: () => hub.people(), reader: hub.reader, blueprints: hub.blueprints, mailOf: (report, edition) => hub.reports.mailOf(report, edition), icon: (name, theme) => hub.icons.image(name, theme), log: createLogger('notices') }, { url: config.DISPATCH_URL, token: config.DISPATCH_TOKEN, publicUrl: config.PUBLIC_URL, approvers: config.DISPATCH_APPROVERS_GROUP, remindHours: config.DISPATCH_REMIND_HOURS })
  : null
if (notices) jobs.add('notices', config.DISPATCH_EVERY_SECONDS * 1000, () => timed('notices.forward', () => notices.pass()).catch((error) => log.warn('run notices failed', { error })))
else log.info('run notices off', { reason: 'DISPATCH_URL or DISPATCH_TOKEN unset' })
// Every change event of a run goes to the same desk, from a mark of its own, so a desk that refuses them holds up no notice.
const changeEvents = config.DISPATCH_URL && config.DISPATCH_TOKEN ? new DispatchChanges(hub.db, { url: config.DISPATCH_URL, token: config.DISPATCH_TOKEN }, createLogger('dispatch-changes')) : null
if (changeEvents) jobs.add('change events', config.DISPATCH_EVERY_SECONDS * 1000, () => timed('dispatch.change_events', () => changeEvents.pass()).catch((error) => log.warn('change events not sent to dispatch; they wait for the next pass', { error })))
else log.info('change events to dispatch off', { reason: 'DISPATCH_URL or DISPATCH_TOKEN unset' })
// The products that show a person's approvals hear when what waits on someone changed, and read it again then.
const waitsTargets = parseProductTargets(config.APPROVALS_EVENTS, 'APPROVALS_EVENTS')
if (waitsTargets.length) {
  const identity = identityFromEnv(process.env)
  const waits = new WaitsEvents({ db: hub.db, reader: hub.reader, approvals: async () => (await hub.approvals.load(), hub.approvals.setting()?.blueprint ?? null), person: () => hub.visibility.personSetting(), ownedMark: () => hub.visibility.ownershipMark(), ownedReadPast: (at, ms) => hub.visibility.ownershipReadPast(at, ms), log: createLogger('approvals-events') }, waitsTargets.map((t) => ({ url: t.url, token: tokenSource(identity, t.scope), source: t.source ?? `app:${identity.clientId}` })))
  jobs.add('approvals events', config.APPROVALS_EVENTS_EVERY_SECONDS * 1000, () => timed('approvals.events', () => waits.pass()).catch((error) => log.warn('approvals events not sent; they go on the next pass', { error })))
} else log.info('approvals events off', { reason: 'APPROVALS_EVENTS unset' })
// The products that track work waiting on a run hear when runs ended, and read each run they wait on then.
const runTargets = parseProductTargets(config.RUN_EVENTS, 'RUN_EVENTS')
if (runTargets.length) {
  const identity = identityFromEnv(process.env)
  const ended = new RunEvents({ db: hub.db, log: createLogger('run-events') }, runTargets.map((t) => ({ url: t.url, token: tokenSource(identity, t.scope), source: t.source ?? `app:${identity.clientId}` })))
  jobs.add('run events', config.RUN_EVENTS_EVERY_SECONDS * 1000, () => timed('runs.events', () => ended.pass()).catch((error) => log.warn('run events not sent; they go on the next pass', { error })))
} else log.info('run events off', { reason: 'RUN_EVENTS unset' })
// The products that wait on a thing in the catalog hear when entities changed, and read each one they wait on then.
const entityTargets = parseProductTargets(config.ENTITY_EVENTS, 'ENTITY_EVENTS')
if (entityTargets.length) {
  const identity = identityFromEnv(process.env)
  const changed = new EntityEvents({ db: hub.db, log: createLogger('entity-events') }, entityTargets.map((t) => ({ url: t.url, token: tokenSource(identity, t.scope), source: t.source ?? `app:${identity.clientId}` })))
  jobs.add('entity events', config.ENTITY_EVENTS_EVERY_SECONDS * 1000, () => timed('entities.events', () => changed.pass()).catch((error) => log.warn('entity events not sent; they go on the next pass', { error })))
} else log.info('entity events off', { reason: 'ENTITY_EVENTS unset' })
// A budget light that moved starts the actions that name it, here in the hub: no setting turns it on, and with no such action its rows are passed over unread.
const lights = new LightEvents({ db: hub.db, triggers: hub.triggers, reader: hub.reader, blueprints: hub.blueprints, log: createLogger('light-events') })
jobs.add('light events', 5000, () => timed('lights.events', () => lights.pass()).catch((error) => log.warn('budget lights not handed on; they go on the next pass', { error })))

const stopWork = async () => {
  await jobs.stop()
}
/** What another hub tells the leader that moves what inherits or what a rule links: a commit, a derived row, a person's edit, the model. */
const RELINKS = new Set<ServerEvent['type']>(['sources', 'estate', 'derived', 'entity', 'blueprints'])
const leadership = new Leadership(hub.db.connection, createLogger('leader'))
// Deriving is shared: every hub that does background work takes from the queue, the leader and those beside it alike,
// each its own entities. Only the leader links again after what it derived; the others tell it through the event.
// What the field gauge reads is in the database, the same on every hub, so the leader alone reports it.
observeFields(() => hub.history.readings(), () => leadership.isLeader, log)
const deriving = new Jobs(createLogger('jobs'))
deriving.add('derive', config.DERIVE_EVERY_SECONDS * 1000, () => hub.deriver.drain({ relink: leadership.isLeader }))
if (config.ROLE === 'api') log.info('serving only: the background work runs on a worker hub', { role: config.ROLE })
else {
  deriving.start()
  leadership.start({
    lead: async () => {
      await hub.catchUp()
      // The first lead after the derived table arrives derives every entity before anything else runs; after that this finds nothing to do.
      await hub.deriver.backfill()
      jobs.start()
    },
    follow: stopWork,
  })
  // A run or an edit another hub committed: the leader links again what reads what it moved, as it does after its own.
  hub.events.onHeard((event) => {
    if (!leadership.isLeader) return
    if (RELINKS.has(event.type)) void hub.rules.evaluateMoved().catch(() => undefined)
  })
}

/** Closes a server to new connections and resolves once the ones it holds are done, or cuts them after `STOP_SECONDS`. */
const closeServer = (server: typeof session) =>
  new Promise<void>((resolveClosed) => {
    const cut = setTimeout(() => {
      log.warn('cutting requests still open at stop', { seconds: config.STOP_SECONDS })
      if ('closeAllConnections' in server) server.closeAllConnections()
    }, config.STOP_SECONDS * 1000)
    server.close(() => {
      clearTimeout(cut)
      resolveClosed()
    })
  })

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    void stopHub({
      // Stop asking for traffic, and keep answering while the load balancer moves away.
      drain: () => {
        hub.drain()
        log.info('draining', { signal, seconds: config.DRAIN_SECONDS })
      },
      letGo: async () => {
        // What this hub wrote is stored before the lead passes on, so the next leader reads all of it.
        await hub.writes.flush()
        await leadership.stop()
      },
      grace: () => sleep(config.DRAIN_SECONDS * 1000),
      close: async () => {
        // Take no new connections, end the browser streams so they reconnect to the next hub, and let the rest finish.
        log.info('shutting down', { signal })
        hub.events.end()
        await Promise.all([closeServer(session), closeServer(machine), deriving.stop()])
        await Promise.all([hub.close(), telemetry.shutdown(), usage.shutdown()])
        log.info('stopped')
      },
    })
      .catch((error) => log.error('stop failed', { error }))
      .finally(() => process.exit(0))
  })
}
