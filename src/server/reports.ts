// Reports: a team's report kept as an entity of the hub's report blueprint,
// and each edition it publishes kept as an entity of the edition blueprint,
// with what the edition was drawn from and the data it read kept beside it in
// `report_editions`. The record is the truth of a report; `report_versions`
// keeps every layout it had, so a version can be put back.
//
// Every change comes through a run of an action with the `report` backend,
// judged here as the person who ran it: the report's owner, someone who owns
// its home, or an admin. So who may ask, who approves, and what was asked are
// the actions engine's, and the run list and the ledger are the history.
//
// A publish reads every data set as the report's owner, never as the hub or
// the person who pressed the button: a saved query through the owner's view,
// a runner tool called with the tiers the owner holds. A narrative block's
// prose is written by the report's writer, a runner tool given the block's
// instruction and the data it reads: the hub calls no model. The hub then
// works out the edition's blocks, keeps them with the data, writes the
// edition's record, and writes the activity row the notice forwarder tells
// the recipients from, each only while they may see the report.
//
// A report is seen by whoever sees its home, and always by its owner. A closed
// report (ORY-2009) keeps its home but is seen only by its owner and admins,
// and changed only by them: the report blueprint's rule says so, so the view
// decides it on every path, and nothing here lets anyone round it.
//
// A report may name readers (ORY-2007): people who read its published editions though
// they may not see its home or the data behind it. The edition is the
// boundary: a reader is shown the editions as published, and the report's
// record cut to what an edition already says. Never its layout, its versions,
// a preview, its schedules, or its home, and nothing an edition links to
// opens for them: those keep the reader's own view.

import { type ReportVerb, pastOf, SPARK_EDITIONS, type Past, buildContent, capped, columnIndex, DATA_ROWS_MAX, amountOf, gap, headlineOf, iconsOf, momentOf, parseLayout, sectionNames, sectionOf, tableOf, withTableSources, writerData, type Before, type DataSet, type EditionContent, type TableSheet, type EditionIcon, type LayoutIssue, type Prose, type ReportLayout } from '../shared/report.ts'
import { HUB_ASKS } from '../shared/asker.ts'
import { sheetMoney } from '../shared/currency.ts'
import { drawEdition, drawMarkdown, type ExportOf } from '../shared/report-draw.ts'
import { inOrder, placeOf, standing, standingOfPeriods } from '../shared/editions.ts'
import { cadenceWords, type Cadence } from '../shared/cadence.ts'
import { asked as askedPeriod, closed, CURRENT_PERIOD, namesPeriod, periodWords, previousPeriod, withPeriod, type Period } from '../shared/period.ts'
import { EDITION_BLUEPRINT, entityId, isFinished, parseEntityId, REPORT_BLUEPRINT, type ActionRun, type Entity, type EntityRef, type Identity } from '../shared/model.ts'
import type { OutputValue } from '../shared/run-marks.ts'
import { ADDRESS, parseReader, readerText, type ReaderEntry } from '../shared/readers.ts'
import type { AccessGrant } from '../shared/model.ts'
import type { QueryAnswer, QueryAnswerGroup, QuerySpec, QueryView, ReportLine, ReportSchedule, ReportsResponse, ReportPage, ReportEditionRead, ReportPreviewRead, ReportSectionRead, ReportVersion, ReportEditionLine } from '../shared/api.ts'
import { record } from './activity.ts'
import type { Actions } from './actions.ts'
import type { Blueprints } from './blueprints.ts'
import { ensureHubBlueprints, HOME_OF, reportRelations } from './builtin.ts'
import type { Db } from './db.ts'
import type { Entities } from './entities.ts'
import type { Events } from './events.ts'
import type { IconImage } from './icons.ts'
import type { Logger } from './log.ts'
import type { Queries, QueryMoment, ReadSource } from './queries.ts'
import type { Reader } from './read.ts'
import type { Schedules } from './schedules.ts'
import type { Sources } from './sources.ts'
import type { View } from './visibility.ts'
import { cellValue, SHEET_TIME, sheetNumber, sheetSerial, workbook } from './xlsx.ts'
import { mailPictures, type MailPicture } from './mail-pictures.ts'

/** The most people one report is sent to: what one event to the notification desk addresses. A wider audience subscribes to the report on the desk. */
export const RECIPIENTS_MAX = 20
/** The most people one report names as readers. */
export const READERS_MAX = 50
/** The fields of a report's record a reader is shown: what its published editions already say, and who owns it. */
const READER_FIELDS = ['owner', 'editions', 'last_published_at', 'summary', 'headline', 'status', 'url', 'created_at'] as const
/** The most reports one list holds. */
const REPORTS_MAX = 200
/** The most headline numbers a report shows in a list. */
/** How many editions a list's trend of each headline number reaches back. */
const TREND_EDITIONS = 12
/** The most earlier editions a stat's line across editions reads: enough for its last `SPARK_MAX` days where a report publishes several a day. */
const PAST_EDITIONS = 200
/** How long a publish waits for one tool, data set or writer, to answer. */
const TOOL_WAIT_MS = 10 * 60_000

export class ReportError extends Error {
  readonly status: 400 | 403 | 404 | 409
  readonly input?: string
  constructor(message: string, status: 400 | 403 | 404 | 409 = 400, input?: string) {
    super(message)
    this.status = status
    if (input !== undefined) this.input = input
  }
}

/** How a publish writes into its run as it goes: a step, a line under it, and the outputs it ends with. */
export interface RunPen {
  step(name: string): Promise<void>
  line(message: string): Promise<void>
}

/** What a report run ends with. */
export interface ReportDone {
  summary: string
  link: string
  outputs?: Record<string, OutputValue>
}

export interface ReportsDeps {
  db: Db
  entities: Entities
  reader: Reader
  blueprints: Blueprints
  sources: Sources
  queries: Queries
  actions: Actions
  schedules: Pick<Schedules, 'handOver' | 'find'>
  events: Events
  identityFor: (address: string) => Identity | null
  /** Who an address would be on signing in for the first time: a person with no role, judged by the access rules alone. */
  arriving: (address: string) => Identity
  viewOf: (identity: Identity) => Promise<View>
  /** What a person would see were this report to name them as its owner: for a hand-over, checked before it. */
  viewNamed: (identity: Identity, report: EntityRef) => Promise<View>
  /** The time zone a person keeps their day in, or null when they set none. */
  zoneOf: (person: string) => Promise<string | null>
  /** Whether the person owns this entity, in any way the person setting's `owns` paths say. */
  owns: (identity: Identity, home: string) => Promise<boolean>
  /** Whether any of these grants lets the address in, judged from the address's own person entity as every rule is. */
  grantsLetIn: (address: string, grants: AccessGrant[]) => Promise<boolean>
  /** The grants an audience of the access policy stands for, its people and the audiences in it among them, or null for one the policy does not hold. */
  audience: (id: string) => AccessGrant[] | null
  publicUrl: string
  /** The picture an icon name is drawn as in a theme, or null for one with no picture of its own. */
  icon: (name: string, theme: 'dark' | 'light') => Promise<IconImage | null>
  log: Logger
}


export class Reports {
  private readonly deps: ReportsDeps

  constructor(deps: ReportsDeps) {
    this.deps = deps
  }

  /** The page of a report, its editions, and an edition, by key. */
  pageUrl(key: string, edition?: number): string {
    return `${this.deps.publicUrl}/reports/${encodeURIComponent(key)}${edition ? `?edition=${edition}` : ''}`
  }

  /**
   * Every problem a layout has for this person: its own grammar, then each
   * saved query they may not read, and each tool that is no tool. A writer is
   * a tool on reports, given `instruction` and `data`.
   */
  async problems(text: string, who: Identity): Promise<LayoutIssue[]> {
    const { layout, issues } = parseLayout(text)
    if (!layout) return issues
    const out: LayoutIssue[] = []
    for (const [name, def] of Object.entries(layout.data)) {
      if (def.behind) {
        try {
          await this.deps.queries.get(def.behind, who)
        } catch {
          out.push({ line: 1, message: `data set "${name}": behind names no saved query "${def.behind}" that the report's owner may read` })
        }
      }
      if ('query' in def) {
        try {
          await this.deps.queries.get(def.query, who)
        } catch {
          out.push({ line: 1, message: `data set "${name}": no saved query "${def.query}" that the report's owner may read` })
        }
      } else {
        const tool = this.deps.actions.get(def.tool)
        if (!tool?.tool) out.push({ line: 1, message: `data set "${name}": "${def.tool}" is not a tool` })
        else if (def.entity && !parseEntityId(def.entity)) out.push({ line: 1, message: `data set "${name}": entity is blueprint:key` })
      }
    }
    if (layout.writer) {
      const writer = this.deps.actions.get(layout.writer)
      if (!writer?.tool) out.push({ line: 1, message: `writer: "${layout.writer}" is not a tool` })
      else {
        const missing = ['instruction', 'data'].filter((n) => !writer.inputs[n])
        if (missing.length) out.push({ line: 1, message: `writer: tool "${layout.writer}" takes no ${missing.join(' or ')} input; a writer is given both` })
        const on = writer.blueprint === undefined ? [] : Array.isArray(writer.blueprint) ? writer.blueprint : [writer.blueprint]
        if (!on.includes(REPORT_BLUEPRINT)) out.push({ line: 1, message: `writer: tool "${layout.writer}" runs on ${on.join(', ') || 'no entity'}; a writer runs on ${REPORT_BLUEPRINT}, so it is called on the report` })
      }
    }
    return out
  }

  /** Why these inputs of a report run would be refused, naming the input, or null. Asked before the run is written. */
  async check(verb: ReportVerb, inputs: Record<string, unknown>, who: Identity, entity: Entity | null): Promise<{ input: string; message: string } | null> {
    if (verb === 'create' || (verb === 'edit' && typeof inputs.version !== 'number' && typeof inputs.layout === 'string' && inputs.layout.trim())) {
      // A layout is checked as its owner reads it: the person creating, or the owner of the report they edit.
      const owner = verb === 'create' ? who : (this.deps.identityFor(String(entity?.fields.owner ?? '')) ?? who)
      const issues = await this.problems(String(inputs.layout ?? ''), owner)
      if (issues.length) return { input: 'layout', message: issues.map((i) => `line ${i.line}: ${i.message}`).join('\n') }
    }
    if (verb === 'edit' && !(typeof inputs.layout === 'string' && inputs.layout.trim()) && typeof inputs.version !== 'number') return { input: 'layout', message: 'give the new layout, or the version to put back' }
    if (verb === 'hand') {
      const to = String(inputs.owner ?? '').trim()
      const next = this.deps.identityFor(to)
      if (!next || next.kind !== 'user') return { input: 'owner', message: `${to || 'nobody'} has never signed in to the hub, so a report cannot be read as them` }
    }
    if (verb === 'move') {
      const home = this.deps.blueprints.parse(String(inputs.home ?? '').trim())
      const homeEntity = home ? await this.deps.reader.get(home) : null
      if (!home || !homeEntity || homeEntity.state === 'deleted' || !(await this.deps.viewOf(who)).entity(homeEntity)) return { input: 'home', message: `Unknown home "${String(inputs.home ?? '').trim()}"` }
      const wrong = entity ? this.readersWrong(listOf(entity.fields.readers), home) : null
      if (wrong) return { input: 'home', message: `its readers do not fit the new home: ${wrong}` }
    }
    if (verb === 'create' || verb === 'recipients') {
      const wrong = listOf(inputs.recipients).find((a) => !ADDRESS.test(a))
      if (wrong) return { input: 'recipients', message: `"${wrong}" is not an address` }
      if (listOf(inputs.recipients).length > RECIPIENTS_MAX) return { input: 'recipients', message: `a report is sent to at most ${RECIPIENTS_MAX} people` }
    }
    if ((verb === 'publish' || verb === 'preview') && typeof inputs.period === 'string' && inputs.period.trim()) {
      const covers = inputs.period.trim() === CURRENT_PERIOD ? parseLayout(String(entity?.fields.layout ?? '')).layout?.covers : undefined
      const period = askedPeriod(inputs.period, typeof covers === 'string' ? covers : null, new Date(), 'UTC')
      if (typeof period === 'string') return { input: 'period', message: period }
      if (period && period.start.getTime() > Date.now()) return { input: 'period', message: `${periodWords(period.key)} has not begun` }
    }
    if (verb === 'readers') {
      const wrong = this.readersWrong(listOf(inputs.readers), entity ? this.homeRefOf(entity) : null)
      if (wrong) return { input: 'readers', message: wrong }
      if (listOf(inputs.readers).length > READERS_MAX) return { input: 'readers', message: `a report names at most ${READERS_MAX} readers` }
    }
    return null
  }

  /** A report as this person may see it, or a 404. */
  /** The edition with the pictures its links wear kept in it, as data, so it draws the same wherever it is read. A name with no picture draws its link bare. */
  private async withIcons(content: EditionContent): Promise<EditionContent> {
    const icons: Record<string, EditionIcon> = {}
    const uri = (image: IconImage) => `data:${image.type};base64,${Buffer.from(image.data).toString('base64')}`
    for (const name of iconsOf(content)) {
      const [dark, light] = await Promise.all([this.deps.icon(name, 'dark'), this.deps.icon(name, 'light')])
      if (!dark) continue
      icons[name] = { dark: uri(dark), ...(light && light.sha256 !== dark.sha256 ? { light: uri(light) } : {}) }
    }
    return Object.keys(icons).length ? { ...content, icons } : content
  }

  private async seen(key: string, who: Identity, view?: View): Promise<Entity> {
    const e = await this.deps.reader.get({ blueprint: REPORT_BLUEPRINT, key })
    const shown = e && e.state !== 'deleted' ? (view ?? (await this.deps.viewOf(who))).entity(e) : null
    if (!shown) throw new ReportError(`Unknown report "${key}"`, 404)
    return shown
  }

  /**
   * A report as this person reads it: whole when their view sees it, which it
   * always does for its owner, else, when the report names them as a reader,
   * cut to what its editions already say.
   */
  private async readable(key: string, who: Identity): Promise<{ report: Entity; reader: boolean }> {
    const e = await this.deps.reader.get({ blueprint: REPORT_BLUEPRINT, key })
    if (!e || e.state === 'deleted') throw new ReportError(`Unknown report "${key}"`, 404)
    const shown = (await this.deps.viewOf(who)).entity(e)
    if (shown) return { report: shown, reader: false }
    if (who.kind === 'user' && (await this.namesReader(e, who.name))) {
      this.deps.log.debug('report read by a named reader: editions alone', { report: key, by: who.name })
      return { report: asReader(e), reader: true }
    }
    this.deps.log.debug('report not shown: the reader may not see it and is not among its readers', { report: key, by: who.name })
    throw new ReportError(`Unknown report "${key}"`, 404)
  }

  /** The home of a report, as its entity id, or null. */
  private homeOf(e: Entity): string | null {
    for (const [name, refs] of Object.entries(e.relations)) if (name.startsWith(HOME_OF) && refs[0]) return entityId(refs[0])
    return null
  }

  /** Whether the person may change and publish a report: its owner, someone who owns its home while it is open, or an admin. */
  async mayChange(e: Entity, who: Identity): Promise<boolean> {
    if (who.admin) return true
    if (who.kind !== 'user') return false
    if (String(e.fields.owner ?? '').toLowerCase() === who.name.toLowerCase()) return true
    // A closed report is its owner's and the admins' alone to change.
    if (e.fields.closed === true) return false
    const home = this.homeOf(e)
    return !!home && (await this.deps.owns(who, home))
  }

  private async changeable(key: string, who: Identity): Promise<Entity> {
    const e = await this.seen(key, who)
    if (!(await this.mayChange(e, who))) {
      this.deps.log.warn('report change refused: not its owner, nor of its home', { report: key, by: who.name, closed: e.fields.closed === true })
      throw new ReportError(e.fields.closed === true ? `Report "${key}" is closed: only its owner or an admin changes it` : `Only the owner of report "${key}", the people who own its home, or an admin change it`, 403)
    }
    return e
  }

  /**
   * Whether a report names this person among its readers (ORY-2007, ORY-2010):
   * by their address, as everyone who signs in, through an audience, or as
   * someone its home names by a relation. Audiences and the home are read now,
   * never copied onto the report, so a change to either reaches it at once.
   */
  private async namesReader(report: Entity, address: string): Promise<boolean> {
    const a = address.toLowerCase()
    const grants: AccessGrant[] = []
    for (const raw of listOf(report.fields.readers)) {
      const entry = parseReader(raw)
      if (!entry) continue
      if (entry.kind === 'everyone') return true
      if (entry.kind === 'person') {
        if (entry.address === a) return true
      } else if (entry.kind === 'audience') grants.push(...(this.deps.audience(entry.id) ?? []))
      else if (entry.kind === 'entity') grants.push({ path: `<-${entry.blueprint}:${entry.relation}`, values: [entry.key] })
      else {
        const home = this.homeRefOf(report)
        // From the person, the home's own blueprint pointing at them by the relation reaches the home itself.
        if (home) grants.push({ path: `<-${home.blueprint}:${entry.relation}`, values: [home.key] })
      }
    }
    return grants.length > 0 && (await this.deps.grantsLetIn(a, grants))
  }

  /** Why these readers cannot be named on a report in this home, or null when each can. */
  private readersWrong(readers: string[], home: EntityRef | null): string | null {
    for (const raw of readers.filter((r) => r.trim())) {
      const entry: ReaderEntry | null = parseReader(raw)
      if (!entry) return `"${raw}" is not an address, everyone, audience:<id>, home:<relation>, or <blueprint>:<key>#<relation>`
      if (entry.kind === 'entity') {
        const relation = this.deps.blueprints.get(entry.blueprint)?.relations?.[entry.relation]
        if (!this.deps.blueprints.get(entry.blueprint)) return `there is no blueprint "${entry.blueprint}"`
        if (!relation) return `a ${entry.blueprint} has no relation "${entry.relation}"`
      }
      if (entry.kind === 'audience' && !this.deps.audience(entry.id)) return `there is no audience "${entry.id}"`
      if (entry.kind === 'home') {
        const relation = home ? this.deps.blueprints.get(home.blueprint)?.relations?.[entry.relation] : undefined
        if (!home) return 'the report has no home, so it names nobody by a relation of its home'
        if (!relation) return `its home, a ${home.blueprint}, has no relation "${entry.relation}"`
      }
    }
    return null
  }

  /** The home of a report, as the reference its home relation holds, or null. */
  private homeRefOf(e: Entity): EntityRef | null {
    for (const [name, refs] of Object.entries(e.relations)) if (name.startsWith(HOME_OF) && refs[0]) return refs[0]
    return null
  }

  private hub() {
    const hub = this.deps.sources.get('hub')
    if (!hub) throw new Error('the hub source is missing')
    return hub
  }

  /** Writes the report's record: only the fields given move. */
  private async write(key: string, title: string | undefined, fields: Record<string, unknown>, relations?: Record<string, string | string[] | null>): Promise<void> {
    const result = await this.deps.entities.write({ blueprint: REPORT_BLUEPRINT, key, ...(title ? { title } : {}), fields, ...(relations ? { relations } : {}) }, { source: this.hub(), layer: 'pushed', mode: 'upsert', replace: false })
    if (result.outcome === 'rejected') throw new Error(`report ${key} not written: ${result.errors.map((e) => (e.field ? `${e.field}: ${e.reason}` : e.reason)).join('; ')}`)
  }

  /** The fields a layout puts on its report's record. */
  private shapeOf(layout: ReportLayout): Record<string, unknown> {
    return { data_sets: Object.entries(layout.data).map(([name, def]) => ('query' in def ? `${name}: query ${def.query}` : `${name}: tool ${def.tool}`)), writer: layout.writer ?? null }
  }

  /**
   * The home a person names for a report, which they must see. A report links
   * to its home through the relation for the home's blueprint, made the first
   * time a home of it is named.
   */
  private async homeFor(named: string, who: Identity): Promise<Entity> {
    const home = this.deps.blueprints.parse(named.trim())
    const homeEntity = home ? await this.deps.reader.get(home) : null
    if (!home || !homeEntity || homeEntity.state === 'deleted' || !(await this.deps.viewOf(who)).entity(homeEntity)) throw new ReportError(`Unknown home "${named.trim()}"`, 400, 'home')
    const held = this.deps.blueprints.get(REPORT_BLUEPRINT)?.relations ?? {}
    const relations = reportRelations([...Object.values(held).map((r) => r.target), homeEntity.blueprint], this.deps.blueprints)
    if (Object.keys(relations).length !== Object.keys(held).length) {
      await ensureHubBlueprints(this.deps.db, this.deps.blueprints, this.deps.entities, { reports: relations })
      this.deps.events.emit({ type: 'blueprints', offered: [REPORT_BLUEPRINT] })
      this.deps.log.info('the report blueprint links to a new kind of home', { home: homeEntity.blueprint })
    }
    return homeEntity
  }

  /** Makes a report owned by the person who asked, at its first version. */
  async create(input: { title: string; home: string; layout: string; recipients: string[]; note?: string | null; closed?: boolean }, who: Identity): Promise<string> {
    if (who.kind !== 'user') throw new ReportError('A report belongs to a person: a machine makes none', 403)
    const issues = await this.problems(input.layout, who)
    if (issues.length) throw new ReportError(issues.map((i) => `line ${i.line}: ${i.message}`).join('\n'), 400, 'layout')
    const homeEntity = await this.homeFor(input.home, who)
    const key = await this.freeKey(input.title)
    const { layout } = parseLayout(input.layout)
    await this.deps.db.query('INSERT INTO report_versions (report, version, layout, note, by) VALUES ($1, 1, $2, $3, $4)', [key, input.layout, input.note ?? null, who.name])
    await this.write(key, input.title, { owner: who.name, layout: input.layout, version: 1, ...this.shapeOf(layout!), recipients: input.recipients, ...(input.closed ? { closed: true } : {}), editions: 0, status: 'grey', status_reason: 'never published', created_at: new Date().toISOString(), url: this.pageUrl(key) }, { [`${HOME_OF}${homeEntity.blueprint}`]: [homeEntity.id] })
    await record(this.deps.db, 'report.created', { blueprint: REPORT_BLUEPRINT, key }, null, who.name, { report: key, home: homeEntity.id, version: 1, ...(input.closed ? { closed: true } : {}) })
    this.deps.log.info('report created', { report: key, by: who.name, home: homeEntity.id, closed: !!input.closed })
    return key
  }

  /** A key from the title no report holds yet, live or removed. */
  private async freeKey(title: string): Promise<string> {
    const base = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'report'
    // A key once used stays used, by a removed report too, so an old link never opens a new report.
    const taken = new Set((await this.deps.db.query<{ key: string }>(`SELECT key FROM entities WHERE blueprint = $1 AND (key = $2 OR key LIKE $2 || '-%') UNION SELECT DISTINCT report FROM report_versions WHERE report = $2 OR report LIKE $2 || '-%'`, [REPORT_BLUEPRINT, base])).rows.map((r) => r.key))
    if (!taken.has(base)) return base
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
  }

  /** Changes a report's layout to the one given, or puts back an older version, as the next version. Nothing changes when it is the layout it has. */
  async edit(key: string, input: { layout?: string | null; version?: number | null; note?: string | null }, who: Identity): Promise<{ version: number; changed: boolean }> {
    const e = await this.changeable(key, who)
    // A version to put back wins over a layout: a form that fills the layout in from the report sends both.
    let text = typeof input.version === 'number' ? null : input.layout?.trim() ? input.layout : null
    let restored: number | null = null
    if (!text) {
      if (typeof input.version !== 'number') throw new ReportError('Give the new layout, or the version to put back', 400, 'layout')
      const row = (await this.deps.db.query<{ layout: string }>('SELECT layout FROM report_versions WHERE report = $1 AND version = $2', [key, input.version])).rows[0]
      if (!row) throw new ReportError(`Report "${key}" has no version ${input.version}`, 400, 'version')
      text = row.layout
      restored = input.version
    }
    const owner = this.deps.identityFor(String(e.fields.owner ?? '')) ?? who
    const issues = await this.problems(text, owner)
    if (issues.length) throw new ReportError(issues.map((i) => `line ${i.line}: ${i.message}`).join('\n'), 400, 'layout')
    const current = Number(e.fields.version ?? 0)
    if (text === e.fields.layout) {
      this.deps.log.info('report edit changed nothing: the layout is the one it has', { report: key, by: who.name, version: current })
      return { version: current, changed: false }
    }
    const version = await this.deps.db.tx(async (client) => {
      const next = (await client.query<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM report_versions WHERE report = $1', [key])).rows[0]!.v
      await client.query('INSERT INTO report_versions (report, version, layout, note, by, restored_from) VALUES ($1, $2, $3, $4, $5, $6)', [key, next, text, input.note ?? (restored ? `put back version ${restored}` : null), who.name, restored])
      await record(client, 'report.changed', { blueprint: REPORT_BLUEPRINT, key }, null, who.name, { report: key, version: next, ...(restored ? { restored } : {}), ...(input.note ? { note: input.note } : {}) })
      return next
    })
    await this.write(key, undefined, { layout: text, version, ...this.shapeOf(parseLayout(text).layout!) })
    this.deps.log.info('report layout changed', { report: key, by: who.name, version, restored })
    return { version, changed: true }
  }

  /** Sets who is sent each edition. */
  async setRecipients(key: string, recipients: string[], who: Identity): Promise<boolean> {
    const e = await this.changeable(key, who)
    const next = [...new Set(recipients.map((r) => r.trim().toLowerCase()).filter(Boolean))].sort()
    const held = listOf(e.fields.recipients).map((r) => r.toLowerCase()).sort()
    if (next.join('\n') === held.join('\n')) return false
    await this.write(key, undefined, { recipients: next })
    await record(this.deps.db, 'report.changed', { blueprint: REPORT_BLUEPRINT, key }, null, who.name, { report: key, recipients: next.length })
    this.deps.log.info('report recipients changed', { report: key, by: who.name, recipients: next.length })
    return true
  }

  /**
   * Sets the people who read the report's published editions though they may
   * not see its home. Who was added and who taken off is kept in its history.
   */
  async setReaders(key: string, readers: string[], who: Identity): Promise<{ added: string[]; removed: string[] }> {
    const e = await this.changeable(key, who)
    const wrong = this.readersWrong(readers, this.homeRefOf(e))
    if (wrong) throw new ReportError(wrong, 400, 'readers')
    const next = [...new Set(readers.filter((r) => r.trim()).map((r) => readerText(parseReader(r)!)))].sort()
    const held = new Set(listOf(e.fields.readers))
    const added = next.filter((r) => !held.has(r))
    const removed = [...held].filter((r) => !next.includes(r)).sort()
    if (!added.length && !removed.length) {
      this.deps.log.info('report readers unchanged', { report: key, by: who.name, readers: next.length })
      return { added, removed }
    }
    await this.write(key, undefined, { readers: next })
    await record(this.deps.db, 'report.changed', { blueprint: REPORT_BLUEPRINT, key }, null, who.name, { report: key, readers: next.length, added, removed })
    this.deps.log.info('report readers changed', { report: key, by: who.name, readers: next.length, added: added.length, removed: removed.length })
    return { added, removed }
  }

  /**
   * Closes a report to its home, or opens it again (ORY-2009): while closed,
   * only its owner, its readers (its editions alone), and admins see it. It
   * keeps its home either way. Only who may change it now says so, so a home
   * owner opens or closes an open report and nobody but its owner or an admin
   * opens a closed one. Nothing changes when it already is so.
   */
  async setClosed(key: string, closed: boolean, who: Identity): Promise<boolean> {
    const e = await this.changeable(key, who)
    if ((e.fields.closed === true) === closed) {
      this.deps.log.info('report closed unchanged', { report: key, by: who.name, closed })
      return false
    }
    await this.write(key, undefined, { closed })
    await record(this.deps.db, 'report.changed', { blueprint: REPORT_BLUEPRINT, key }, null, who.name, { report: key, closed })
    this.deps.log.info(closed ? 'report closed to its home' : 'report opened to its home again', { report: key, by: who.name })
    return true
  }

  /**
   * Hands a report to a new owner, with every schedule that publishes it: its
   * data is read as them from then on. Refused, saying what, when they cannot
   * read something its layout names, as its owner would.
   */
  async hand(key: string, to: string, who: Identity): Promise<{ changed: boolean; schedules: number }> {
    const e = await this.changeable(key, who)
    const next = this.deps.identityFor(to.trim())
    if (!next || next.kind !== 'user') throw new ReportError(`${to.trim() || 'nobody'} has never signed in to the hub, so a report cannot be read as them`, 400, 'owner')
    const from = String(e.fields.owner ?? '')
    if (from.toLowerCase() === next.name.toLowerCase()) {
      this.deps.log.info('report hand over changed nothing: they own it already', { report: key, by: who.name, owner: next.name })
      return { changed: false, schedules: 0 }
    }
    // Its owner always sees it, closed or open, so they are judged as they will be once it is theirs.
    const view = await this.deps.viewNamed(next, { blueprint: REPORT_BLUEPRINT, key })
    const text = String(e.fields.layout ?? '')
    const issues = [...(await this.problems(text, next)), ...(await this.uncallable(text, e, next, view))]
    if (issues.length) {
      this.deps.log.warn('report hand over refused: the new owner cannot read what it names', { report: key, by: who.name, owner: next.name, issues: issues.length })
      throw new ReportError(`${next.name} cannot read everything this report names:\n${issues.map((i) => i.message).join('\n')}`, 400, 'owner')
    }
    await this.write(key, undefined, { owner: next.name })
    const schedules = await this.deps.schedules.handOver({ blueprint: REPORT_BLUEPRINT, key }, next.name, who.name)
    await record(this.deps.db, 'report.changed', { blueprint: REPORT_BLUEPRINT, key }, null, who.name, { report: key, owner: next.name, from, schedules })
    this.deps.log.info('report handed over', { report: key, by: who.name, from, owner: next.name, schedules })
    return { changed: true, schedules }
  }

  /**
   * Moves a report to another home, which the person must see. Its owner, its
   * editions, its readers, and its schedules stay: only who sees it through its
   * home changes. Refused when a reader it names by a relation of its home
   * would name nobody in the new one. Nothing changes when it is home already.
   */
  async move(key: string, to: string, who: Identity): Promise<{ changed: boolean; home: Entity }> {
    const e = await this.changeable(key, who)
    const home = await this.homeFor(to, who)
    const from = this.homeOf(e)
    if (from === home.id) {
      this.deps.log.info('report move changed nothing: it is in that home already', { report: key, by: who.name, home: home.id })
      return { changed: false, home }
    }
    const wrong = this.readersWrong(listOf(e.fields.readers), home)
    if (wrong) {
      this.deps.log.warn('report move refused: a reader it names would name nobody in the new home', { report: key, by: who.name, home: home.id })
      throw new ReportError(`Its readers do not fit the new home: ${wrong}`, 400, 'home')
    }
    // The old home's relation is let go, whatever its blueprint, so the report has one home.
    const relations: Record<string, string | string[] | null> = {}
    for (const name of Object.keys(e.relations)) if (name.startsWith(HOME_OF)) relations[name] = null
    relations[`${HOME_OF}${home.blueprint}`] = [home.id]
    await this.write(key, undefined, {}, relations)
    await record(this.deps.db, 'report.changed', { blueprint: REPORT_BLUEPRINT, key }, null, who.name, { report: key, home: home.id, from })
    this.deps.log.info('report moved to another home', { report: key, by: who.name, from, home: home.id })
    return { changed: true, home }
  }

  /** Each tool a layout names that this person may not call: a data set's, on the entity it is called on, and the writer, on the report. */
  private async uncallable(text: string, report: Entity, who: Identity, view: View): Promise<LayoutIssue[]> {
    const { layout } = parseLayout(text)
    if (!layout) return []
    const out: LayoutIssue[] = []
    const own = { blueprint: REPORT_BLUEPRINT, key: report.key }
    const callable = async (id: string, entity: EntityRef | null) => (await this.deps.actions.tools(who, view, entity)).some((t) => t.id === id)
    for (const [name, def] of Object.entries(layout.data)) {
      if (!('tool' in def)) continue
      if (!(await callable(def.tool, this.calledOn(def, report)))) out.push({ line: 1, message: `data set "${name}": they may not call tool "${def.tool}"` })
    }
    if (layout.writer && !(await callable(layout.writer, own))) out.push({ line: 1, message: `writer: they may not call tool "${layout.writer}"` })
    return out
  }

  /** The entity a tool data set is called on: the one it names, else the report when the tool runs on reports, else none. */
  private calledOn(def: { tool: string; entity?: string }, report: Entity): EntityRef | null {
    const tool = this.deps.actions.get(def.tool)
    const on = tool?.blueprint === undefined ? [] : Array.isArray(tool.blueprint) ? tool.blueprint : [tool.blueprint]
    return def.entity ? this.deps.blueprints.parse(def.entity) : on.includes(REPORT_BLUEPRINT) ? { blueprint: REPORT_BLUEPRINT, key: report.key } : null
  }

  /** Removes a report, its editions, and what they keep. */
  async remove(key: string, who: Identity): Promise<number> {
    await this.changeable(key, who)
    const editions = (await this.deps.db.query<{ key: string }>(`SELECT key FROM entities WHERE blueprint = $1 AND key LIKE $2 AND state <> 'deleted'`, [EDITION_BLUEPRINT, `${key}/%`])).rows.map((r) => ({ blueprint: EDITION_BLUEPRINT, key: r.key }))
    await this.deps.entities.tombstone([{ blueprint: REPORT_BLUEPRINT, key }, ...editions], 'hub', who.name, { reason: 'the report was removed' }, false)
    await this.deps.db.query('DELETE FROM report_editions WHERE report = $1', [key])
    await this.deps.db.query('DELETE FROM report_versions WHERE report = $1', [key])
    await record(this.deps.db, 'report.removed', { blueprint: REPORT_BLUEPRINT, key }, null, who.name, { report: key, editions: editions.length })
    this.deps.log.info('report removed', { report: key, by: who.name, editions: editions.length })
    return editions.length
  }

  /** Carries out the quick verbs of a report run, as the person who asked. */
  async change(verb: Exclude<ReportVerb, 'publish' | 'preview'>, run: ActionRun, who: Identity): Promise<ReportDone> {
    const inputs = run.inputs
    if (verb === 'create') {
      const key = await this.create({ title: String(inputs.title ?? '').trim(), home: String(inputs.home ?? ''), layout: String(inputs.layout ?? ''), recipients: listOf(inputs.recipients), note: textOrNull(inputs.note), closed: inputs.closed === true }, who)
      return { summary: `created report ${key}${inputs.closed === true ? ', closed to its home' : ''}`, link: this.pageUrl(key) }
    }
    const key = run.entity?.blueprint === REPORT_BLUEPRINT ? run.entity.key : null
    if (!key) throw new ReportError('this is not one of the hub\'s reports')
    if (verb === 'edit') {
      const { version, changed } = await this.edit(key, { layout: textOrNull(inputs.layout), version: typeof inputs.version === 'number' ? inputs.version : null, note: textOrNull(inputs.note) }, who)
      return { summary: changed ? `report ${key} is at version ${version}` : `report ${key} already had that layout, version ${version}`, link: this.pageUrl(key) }
    }
    if (verb === 'recipients') {
      const changed = await this.setRecipients(key, listOf(inputs.recipients), who)
      return { summary: changed ? `report ${key} is sent to ${listOf(inputs.recipients).length} people` : `report ${key} already had those recipients`, link: this.pageUrl(key) }
    }
    if (verb === 'readers') {
      const { added, removed } = await this.setReaders(key, listOf(inputs.readers), who)
      const said = [added.length ? `added ${added.length}` : '', removed.length ? `removed ${removed.length}` : ''].filter(Boolean).join(' and ')
      return { summary: said ? `report ${key} readers: ${said}` : `report ${key} already had those readers`, link: this.pageUrl(key) }
    }
    if (verb === 'close') {
      if (typeof inputs.closed !== 'boolean') throw new ReportError('say whether the report is closed or open', 400, 'closed')
      const changed = await this.setClosed(key, inputs.closed, who)
      const now = inputs.closed ? 'closed to its home' : 'open to its home'
      return { summary: changed ? `report ${key} is ${now}` : `report ${key} was already ${now}`, link: this.pageUrl(key) }
    }
    if (verb === 'hand') {
      const { changed, schedules } = await this.hand(key, String(inputs.owner ?? ''), who)
      return { summary: changed ? `report ${key} belongs to ${String(inputs.owner).trim()}${schedules ? `, with ${schedules} ${schedules === 1 ? 'schedule' : 'schedules'}` : ''}` : `report ${key} already belonged to them`, link: this.pageUrl(key) }
    }
    if (verb === 'move') {
      const { changed, home } = await this.move(key, String(inputs.home ?? ''), who)
      return { summary: changed ? `report ${key} is in ${home.title ?? home.id}` : `report ${key} was in ${home.title ?? home.id} already`, link: this.pageUrl(key) }
    }
    const editions = await this.remove(key, who)
    return { summary: `removed report ${key} and ${editions} editions`, link: `${this.deps.publicUrl}/entities/${encodeURIComponent(REPORT_BLUEPRINT)}` }
  }

  /**
   * Publishes a report's next edition, or draws a preview of it that is kept
   * with the run alone and sent to nobody. Every data set is read as the
   * report's owner. Fails, saying why, when the person may not publish it or
   * the owner no longer signs in.
   */
  async publish(run: ActionRun, preview: boolean, who: Identity, pen: RunPen): Promise<ReportDone> {
    const key = run.entity?.blueprint === REPORT_BLUEPRINT ? run.entity.key : null
    if (!key) throw new ReportError('this is not one of the hub\'s reports')
    const report = await this.changeable(key, who)
    try {
      return await this.draw(key, report, run, preview, pen)
    } catch (error) {
      if (!preview) await this.write(key, undefined, { status: 'red', status_reason: `the last publish failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500) }).catch((e: unknown) => this.deps.log.warn('report status not written', { report: key, error: e }))
      throw error
    }
  }

  private async draw(key: string, report: Entity, run: ActionRun, preview: boolean, pen: RunPen): Promise<ReportDone> {
    // A try of a run whose earlier try kept its edition takes up from there: one run publishes one edition.
    const had = preview ? undefined : (await this.deps.db.query<{ number: number; revision: number | null; content: EditionContent }>('SELECT number, revision, content FROM report_editions WHERE report = $1 AND run = $2', [key, run.id])).rows[0]
    if (had) {
      await pen.line(`edition ${had.number} was kept by an earlier try of this run, and is not published again`)
      return this.deliver(key, report, run, had.content, had.number, had.revision ?? undefined, pen)
    }
    const ownerName = String(report.fields.owner ?? '')
    const owner = this.deps.identityFor(ownerName)
    if (!owner) throw new ReportError(`its owner ${ownerName || '(none)'} no longer signs in, so its data cannot be read as them`)
    const ownerView = await this.deps.viewOf(owner)
    const { layout, issues } = parseLayout(String(report.fields.layout ?? ''))
    if (!layout) throw new ReportError(`its layout no longer reads: ${issues.map((i) => `line ${i.line}: ${i.message}`).join('; ')}`)
    // Its date and its period are said where it is read: in the zone of the schedule that fired it, else its owner's.
    const fired = run.schedule ? await this.deps.schedules.find(run.schedule) : null
    const zone = fired?.cadence.tz ?? (await this.deps.zoneOf(ownerName))
    const period = this.periodOf(run, layout, zone ?? 'UTC')
    await pen.step('Gather')
    if (period) await pen.line(`covers ${periodWords(period.key)}, ${closed(period, new Date()) ? 'read as it stood when it ended, where a query names no period' : 'not yet over, so read as it is now'}`)
    const last = (await this.deps.db.query<{ number: number; period: string | null; content: EditionContent; data: Record<string, DataSet> }>('SELECT number, period, content, data FROM report_editions WHERE report = $1 ORDER BY number DESC LIMIT 1', [key])).rows[0]
    // A preview reads its saved queries afresh, since they are what its author just changed, and takes a tool's rows from the newest edition while the layout asks the tool the same and for the same period: a tool is a runner's job each time. `fresh` reads everything.
    const keptOf = preview && run.inputs.fresh !== true && last && (last.period ?? null) === (period?.key ?? null) ? await this.keptTools(key, last.number, layout) : new Set<string>()
    const data: Record<string, DataSet> = {}
    const carry = layout.carry !== false
    if (period) Object.assign(data, await this.readPast(key, layout, keptOf, report, owner, ownerView, period, carry, zone ?? undefined))
    for (const [name, def] of Object.entries(layout.data)) {
      const kept = keptOf.has(name) ? last?.data[name] : undefined
      data[name] = kept && !kept.error ? kept : (data[name] ?? (await this.read(name, def, report, owner, ownerView, period, carry, zone ?? undefined)))
      const said = data[name].error ? `${name}: ${data[name].error}` : `${name}: ${data[name].total.toLocaleString('en-US')} rows${data[name].truncated ? `, the first ${data[name].rows.length.toLocaleString('en-US')} kept` : ''}`
      await pen.line(kept && !kept.error ? `${said}, as edition ${last!.number} read them` : said)
      if (data[name].estimated) await pen.line(`${name}: estimated, ${data[name].estimated!.why}`)
    }
    // The change is against the edition before: for a period, the newest revision of the period before it.
    const prior = period ? (await this.periodRow(key, previousPeriod(period, zone ?? 'UTC').key)) : last
    const before: Before | null = prior ? { number: prior.number, ...(prior.content.period ? { period: prior.content.period, ...(prior.content.revision ? { revision: prior.content.revision } : {}) } : {}), headline: headlineOf(prior.content.blocks), data: prior.data } : null
    const revision = period ? ((await this.periodRow(key, period.key))?.revision ?? 0) + 1 : undefined
    const homeRef = this.deps.blueprints.parse(this.homeOf(report) ?? '')
    const homeEntity = homeRef ? await this.deps.reader.get(homeRef) : null
    const home = homeEntity && homeEntity.state !== 'deleted' ? ownerView.entity(homeEntity)?.title : undefined
    const head = { title: report.title, number: (last?.number ?? 0) + 1, publishedAt: new Date().toISOString(), ...(home ? { home } : {}), ...(zone ? { zone } : {}), ...(period ? { period: period.key, revision: revision! } : {}) }
    // The numbers come first, so the writer is given them and never works one out itself.
    const headline = headlineOf(buildContent(layout, data, new Map(), before, head).blocks)
    const prose: Prose = new Map()
    const narratives = layout.blocks.flatMap((b, i) => (b.kind === 'narrative' ? [{ b, i }] : []))
    if (narratives.length) await pen.step('Write')
    for (const { b, i } of narratives) {
      prose.set(i, await this.written(layout.writer!, report, owner, ownerView, b.instruction, writerData(b.data, data, headline, { ...(zone ? { zone } : {}), ...(period ? { period } : {}) })))
      const got = prose.get(i)!
      await pen.line('text' in got ? `narrative on line ${b.line}: ${got.text.length.toLocaleString('en-US')} characters` : `narrative on line ${b.line}: ${got.gap}`)
    }
    await pen.step('Draw')
    const content = await this.withIcons(buildContent(layout, data, prose, before, head, await this.pastFor(key, layout, head)))
    const outputs: Record<string, OutputValue> = Object.fromEntries(Object.entries(headline).flatMap(([name, value]) => (value === null ? [] : [[name, value]])))
    const summary = summaryOf(content)
    if (preview) {
      await this.deps.db.query('INSERT INTO report_previews (run, report, content, data) VALUES ($1, $2, $3, $4) ON CONFLICT (run) DO UPDATE SET content = EXCLUDED.content, data = EXCLUDED.data, created_at = now()', [run.id, key, JSON.stringify(content), JSON.stringify(data)])
      await pen.line(`drawn as edition ${head.number}${period ? `, ${periodWords(period.key)} revision ${revision}` : ''} would be; kept with this run, and sent to nobody`)
      this.deps.log.info('report preview drawn', { report: key, run: run.id, by: run.by })
      return { summary: `preview: ${summary}`, link: `${this.pageUrl(key)}?preview=${encodeURIComponent(run.id)}`, outputs }
    }
    await pen.step('Publish')
    const { number, revision: kept_ } = await this.keep(key, report, content, data, run, summary)
    await pen.line(`edition ${number} kept${period ? `: ${periodWords(period.key)}, revision ${kept_}` : ''}`)
    return this.deliver(key, report, run, content, number, kept_, pen)
  }

  /**
   * Sends a kept edition to the report's recipients, once a run, and reads it
   * back. A try of a run that already sent it sends it again to nobody.
   */
  private async deliver(key: string, report: Entity, run: ActionRun, content: EditionContent, number: number, kept_: number | undefined, pen: RunPen): Promise<ReportDone> {
    const summary = summaryOf(content)
    const headline = headlineOf(content.blocks)
    const outputs: Record<string, OutputValue> = Object.fromEntries(Object.entries(headline).flatMap(([name, value]) => (value === null ? [] : [[name, value]])))
    const period = content.period ? { key: content.period } : null
    await pen.step('Deliver')
    const told = await this.deps.db.query(`SELECT 1 FROM changes WHERE blueprint = $1 AND key = $2 AND kind = 'report.published' AND detail->>'run' = $3 LIMIT 1`, [REPORT_BLUEPRINT, key, run.id])
    if (told.rowCount) await pen.line(`edition ${number} was sent by an earlier try of this run, and is not sent again`)
    else {
      const to = await this.recipients(report)
      const facts = content.blocks.flatMap((b) => (b.kind === 'stats' ? b.items.map((i) => ({ name: i.title, value: amountOf(i.value, i) })) : []))
      await record(this.deps.db, 'report.published', { blueprint: REPORT_BLUEPRINT, key }, null, run.by, { report: key, edition: number, ...(period ? { period: period.key, periodWords: periodWords(period.key), revision: kept_ } : {}), title: report.title, summary, headline, facts, to: to.sent, url: this.pageUrl(key, number), body: `${this.deps.publicUrl}/v1/reports/${encodeURIComponent(key)}/editions/${number}/body?profile=email`, run: run.id, ...(run.schedule ? { schedule: run.schedule } : {}) })
      await pen.line(to.sent.length ? `sent to ${to.sent.length} ${to.sent.length === 1 ? 'person' : 'people'} by the notification desk` : 'sent to nobody: the report names no recipient who may see it')
      if (to.left.length) await pen.line(`not sent to ${to.left.join(', ')}: they may not see the report`)
    }
    await pen.step('Verify')
    const kept = await this.deps.db.query('SELECT 1 FROM report_editions WHERE report = $1 AND number = $2', [key, number])
    const record_ = await this.deps.reader.get({ blueprint: EDITION_BLUEPRINT, key: editionKey(key, number) })
    if (!kept.rowCount || !record_) throw new ReportError(`edition ${number} was not found after it was written`)
    await pen.line(`edition ${number} reads back, with its record`)
    this.deps.log.info('report published', { report: key, edition: number, period: period?.key ?? null, revision: kept_ ?? null, run: run.id, by: run.by, schedule: run.schedule ?? null })
    return { summary: `edition ${number}${period ? ` (${periodWords(period.key)}${kept_ && kept_ > 1 ? `, revision ${kept_}` : ''})` : ''}: ${summary}`, link: this.pageUrl(key, number), outputs }
  }

  /**
   * Reads every data set of a closed period that reads the catalog as it
   * stood when the period ended, in one past built once for all of them
   * (`Queries.at`): a report's queries share the moment, so they share its
   * build. A data set this leaves out is read alone, as is every one when the
   * moment cannot be built, so what fails is a gap of its own, as ever.
   */
  private async readPast(key: string, layout: ReportLayout, keptOf: ReadonlySet<string>, report: Entity, owner: Identity, view: View, period: Period, carry: boolean, zone: string | undefined): Promise<Record<string, DataSet>> {
    const out: Record<string, DataSet> = {}
    if (!closed(period, new Date())) return out
    const asked: { name: string; def: ReportLayout['data'][string] }[] = []
    for (const [name, def] of Object.entries(layout.data)) {
      if (!('query' in def) || keptOf.has(name)) continue
      const saved = await this.deps.queries.get(def.query, owner).catch(() => null)
      if (saved && !namesPeriod(saved.spec)) asked.push({ name, def })
    }
    if (asked.length < 2) return out
    try {
      await this.deps.queries.at(new Date(period.end.getTime() - 1), carry, period, async (at) => {
        for (const a of asked) out[a.name] = await this.read(a.name, a.def, report, owner, view, period, carry, zone, at)
      })
    } catch (error) {
      this.deps.log.warn('report data sets read one by one: their moment was not built', { report: key, period: period.key, reason: error instanceof Error ? error.message : String(error) })
      return {}
    }
    return out
  }

  /**
   * Reads one data set as the report's owner, at `moment` where one is built
   * already, its day names on the report's clock (`zone`). What cannot be
   * read is a gap that says why, never a failed publish.
   */
  private async read(name: string, def: ReportLayout['data'][string], report: Entity, owner: Identity, view: View, period: Period | null, carry: boolean, zone: string | undefined, moment?: QueryMoment): Promise<DataSet> {
    try {
      if ('query' in def) {
        const saved = await this.deps.queries.get(def.query, owner)
        // A query that names the period reads the catalog as it is, the period filled in; any other reads it as it stood when the period ended (ORY-5012),
        // carrying each entity's earliest known state back where the history began later, unless the layout says `carry: false` (ORY-3005).
        const spec = period ? withPeriod(saved.spec, period) : saved.spec
        const live = !period || namesPeriod(saved.spec) || !closed(period, new Date())
        const at = { ...(moment ?? (period ? { period, ...(live ? {} : { asOf: new Date(period.end.getTime() - 1), carry }) } : {})), ...(zone ? { zone } : {}) }
        return dataOfAnswer(await this.deps.queries.answer({ sources: this.deps.queries.sources(spec, view), columns: spec.columns, view, identity: owner, at, shown: spec.view, limit: DATA_ROWS_MAX }), spec.view)
      }
      // A tool is told the period where it takes it: what it answers for the past is its own to read.
      const takes = this.deps.actions.get(def.tool)?.inputs ?? {}
      const told = period ? Object.fromEntries(Object.entries({ period: period.key, period_start: period.start.toISOString(), period_end: period.end.toISOString() }).filter(([k]) => k in takes)) : {}
      const answer = await this.callTool(def.tool, this.calledOn(def, report), { ...(def.inputs ?? {}), ...told }, owner, view)
      return 'text' in answer ? tableOfAnswer(answer.text) : gap(answer.gap)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      this.deps.log.warn('report data set not read', { report: report.key, dataSet: name, reason })
      return gap(reason)
    }
  }

  /** The tool data sets of a layout that the layout of an edition asked the same way: what a preview may take from that edition. */
  private async keptTools(key: string, edition: number, layout: ReportLayout): Promise<Set<string>> {
    const record_ = await this.deps.reader.get({ blueprint: EDITION_BLUEPRINT, key: editionKey(key, edition) })
    const version = Number(record_?.fields.layout_version ?? 0)
    const row = (await this.deps.db.query<{ layout: string }>('SELECT layout FROM report_versions WHERE report = $1 AND version = $2', [key, version])).rows[0]
    const then = row ? parseLayout(row.layout).layout : null
    const out = new Set<string>()
    if (!then) return out
    for (const [name, def] of Object.entries(layout.data)) if ('tool' in def && JSON.stringify(then.data[name]) === JSON.stringify(def)) out.add(name)
    return out
  }

  /** The prose a writer gives one narrative block, or a gap that says why there is none. */
  private async written(writer: string, report: Entity, owner: Identity, view: View, instruction: string, data: string): Promise<{ text: string } | { gap: string }> {
    try {
      const answer = await this.callTool(writer, { blueprint: REPORT_BLUEPRINT, key: report.key }, { instruction, data }, owner, view)
      if (!('text' in answer)) return answer
      const text = answer.text.trim()
      return text ? { text } : { gap: 'the writer wrote nothing' }
    } catch (error) {
      return { gap: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Calls a tool as the report's owner and waits for its answer. */
  private async callTool(id: string, entity: EntityRef | null, inputs: Record<string, unknown>, owner: Identity, view: View): Promise<{ text: string } | { gap: string }> {
    const action = this.deps.actions.get(id)
    if (!action?.tool) return { gap: `"${id}" is not a tool` }
    const asked = await this.deps.actions.call(id, { ...(entity ? { entity } : {}), inputs }, owner, view, undefined, HUB_ASKS)
    const run = isFinished(asked.state) ? asked : await this.deps.actions.settled(asked.id, this.deps.actions.waitOf(action, TOOL_WAIT_MS))
    if (run.state !== 'succeeded') return { gap: `tool ${id} ${run.state === 'queued' || run.state === 'cancelled' ? 'was not taken by its runner in time' : run.state}${run.summary ? `: ${run.summary}` : ''}` }
    const said = this.deps.actions.said(run)
    return said.truncated ? { gap: `tool ${id} answered more than one call carries` } : { text: said.text }
  }

  /** Keeps an edition: what it was drawn from and its data, its record, and the report's newest numbers. Its number is the next. */
  private async keep(key: string, report: Entity, content: EditionContent, data: Record<string, DataSet>, run: ActionRun, summary: string): Promise<{ number: number; revision?: number }> {
    const { number, revision } = await this.deps.db.tx(async (client) => {
      // One report's editions are numbered one at a time, whichever hub publishes, and so are a period's revisions.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`report:${key}`])
      const next = (await client.query<{ n: number }>('SELECT coalesce(max(number), 0) + 1 AS n FROM report_editions WHERE report = $1', [key])).rows[0]!.n
      const rev = content.period ? (await client.query<{ n: number }>('SELECT coalesce(max(revision), 0) + 1 AS n FROM report_editions WHERE report = $1 AND period = $2', [key, content.period])).rows[0]!.n : undefined
      await client.query('INSERT INTO report_editions (report, number, content, data, published_at, period, revision, run) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [key, next, JSON.stringify({ ...content, number: next, ...(rev ? { revision: rev } : {}) }), JSON.stringify(data), content.publishedAt, content.period ?? null, rev ?? null, run.id])
      return { number: next, revision: rev }
    })
    const headline = headlineOf(content.blocks)
    const ek = editionKey(key, number)
    const api = `${this.deps.publicUrl}/v1/reports/${encodeURIComponent(key)}/editions/${number}`
    const written = await this.deps.entities.write(
      {
        blueprint: EDITION_BLUEPRINT,
        key: ek,
        title: content.period ? `${report.title} · ${periodWords(content.period)}${revision && revision > 1 ? ` (revision ${revision})` : ''}` : `${report.title} · ${number}`,
        fields: { number, published_at: content.publishedAt, ...(content.period ? { period: content.period, revision } : {}), summary, headline, layout_version: Number(report.fields.version ?? 0) || null, started_by: run.by, schedule: run.schedule ?? null, run: run.id, body_url: `${api}/body?profile=email`, data_url: `${api}/data`, url: this.pageUrl(key, number) },
        relations: { report: `${REPORT_BLUEPRINT}:${key}` },
      },
      { source: this.hub(), layer: 'pushed', mode: 'upsert', replace: false },
    )
    if (written.outcome === 'rejected') throw new Error(`edition ${ek} not written: ${written.errors.map((e) => (e.field ? `${e.field}: ${e.reason}` : e.reason)).join('; ')}`)
    // The report's record says what its standing edition says: a past period published late is kept, and the newest period still speaks for the report.
    const stands = (await this.standingOf([key])).get(key)
    const said = stands && stands.number !== number ? { summary: summaryOf(stands.content), headline: headlineOf(stands.content.blocks) } : { summary, headline }
    this.deps.log.debug(stands && stands.number !== number ? 'report record keeps its standing edition: a past period was published' : 'report record says its newest edition', { report: key, edition: number, stands: stands?.number ?? number })
    await this.write(key, undefined, { editions: number, last_published_at: content.publishedAt, ...said, status: 'green', status_reason: null })
    return { number, ...(revision ? { revision } : {}) }
  }

  /** Who a report is sent to: each recipient who signs in and may see it now. */
  private async recipients(report: Entity): Promise<{ sent: string[]; left: string[] }> {
    const sent: string[] = []
    const left: string[] = []
    for (const address of listOf(report.fields.recipients)) {
      // Someone who never signed in is judged as they would be on arriving: the rules decide, not whether they have visited.
      const who = this.deps.identityFor(address) ?? this.deps.arriving(address)
      const sees = !!(await this.deps.viewOf(who)).entity(report) || (await this.namesReader(report, address))
      ;(sees ? sent : left).push(address)
    }
    if (left.length) this.deps.log.info('report recipients left out: they may not see it and are not among its readers', { report: report.key, left: left.length })
    else this.deps.log.debug('every report recipient may see it', { report: report.key, sent: sent.length })
    return { sent, left }
  }

  // Reads ----------------------------------------------------------------------

  /**
   * The reports one person may see, each with its newest edition and the
   * schedules that publish it: the newest published first, then the ones never
   * published. `home` keeps it to the reports of one entity.
   */
  async list(who: Identity, home?: string): Promise<ReportsResponse> {
    const view = await this.deps.viewOf(who)
    const { entities, total } = await this.deps.reader.list({ blueprint: REPORT_BLUEPRINT, view, limit: REPORTS_MAX, sort: 'title' })
    const seen = home ? entities.filter((e) => this.homeOf(e) === home) : entities
    // The reports that name the person as a reader, which their view does not show (a closed one, or one whose home they may not see). Each is shown under its home only where their view sees the home.
    const shown = new Set(seen.map((e) => e.key))
    const named: { report: Entity; home: ReportLine['home'] }[] = []
    if (who.kind === 'user') {
      const naming = (await this.deps.reader.list({ blueprint: REPORT_BLUEPRINT, filter: { field: 'readers', op: 'exists' }, limit: REPORTS_MAX, sort: 'title' })).entities
      for (const e of naming) {
        if (shown.has(e.key) || !(await this.namesReader(e, who.name))) continue
        const at = this.homeRefOf(e)
        const homeEntity = at ? await this.deps.reader.get(at) : null
        const seenHome = homeEntity && homeEntity.state !== 'deleted' ? view.entity(homeEntity) : null
        if (home && seenHome?.id !== home) continue
        named.push({ report: e, home: seenHome ? { id: seenHome.id, blueprint: seenHome.blueprint, key: seenHome.key, title: seenHome.title } : null })
      }
      this.deps.log.debug('reports read as a named reader', { by: who.name, named: named.length, underHome: named.filter((n) => n.home).length })
    }
    const keys = [...seen, ...named.map((n) => n.report)].map((e) => e.key)
    const newest = await this.standingOf(keys)
    const schedules = await this.schedulesOf(seen.map((e) => e.key))
    const trends = await this.trendsOf(keys)
    const latestOf = (key: string): ReportLine['latest'] => {
      const last = newest.get(key)
      return last ? lineOf(last, trends.get(key) ?? {}) : null
    }
    const reports: ReportLine[] = []
    for (const { report: e, home: at } of named) {
      reports.push({ key: e.key, title: e.title, owner: String(e.fields.owner ?? ''), home: at, yours: false, reader: true, status: String(e.fields.status ?? 'grey'), statusReason: null, editions: Number(e.fields.editions ?? 0), latest: latestOf(e.key), schedules: [] })
    }
    for (const e of seen) {
      const at = Object.entries(e.relations).find(([name, refs]) => name.startsWith(HOME_OF) && refs[0])?.[1][0]
      reports.push({
        key: e.key,
        title: e.title,
        owner: String(e.fields.owner ?? ''),
        home: at ? { id: entityId(at), blueprint: at.blueprint, key: at.key, title: at.title ?? at.key } : null,
        yours: await this.mayChange(e, who),
        status: String(e.fields.status ?? 'grey'),
        statusReason: textOrNull(e.fields.status_reason),
        editions: Number(e.fields.editions ?? 0),
        latest: latestOf(e.key),
        schedules: schedules.get(e.key) ?? [],
      })
    }
    reports.sort((a, b) => (b.latest?.publishedAt ?? '').localeCompare(a.latest?.publishedAt ?? '') || a.title.localeCompare(b.title))
    return { reports, total: home ? reports.length : total + named.length }
  }

  /** The edition that stands for each of these reports (`standing` in `editions.ts`), whole, by report key: read by place first, then only the ones that stand. */
  private async standingOf(keys: readonly string[]): Promise<Map<string, { report: string; number: number; published_at: Date; content: EditionContent; period: string | null; revision: number | null }>> {
    const placed = (await this.deps.db.query<{ report: string; number: number; published_at: Date; period: string | null }>('SELECT report, number, published_at, period FROM report_editions WHERE report = ANY($1)', [keys])).rows
    const byReport = new Map<string, { number: number; publishedAt: Date; period: string | null }[]>()
    for (const r of placed) byReport.set(r.report, [...(byReport.get(r.report) ?? []), { number: r.number, publishedAt: r.published_at, period: r.period }])
    const wanted = [...byReport].map(([report, list]) => ({ report, number: standing(list)!.number }))
    if (!wanted.length) return new Map()
    const rows = await this.deps.db.query<{ report: string; number: number; published_at: Date; content: EditionContent; period: string | null; revision: number | null }>(
      'SELECT e.report, e.number, e.published_at, e.content, e.period, e.revision FROM report_editions e JOIN unnest($1::text[], $2::int[]) AS w(report, number) ON e.report = w.report AND e.number = w.number',
      [wanted.map((w) => w.report), wanted.map((w) => w.number)],
    )
    return new Map(rows.rows.map((r) => [r.report, r]))
  }

  /**
   * Each report's headline numbers across its newest editions, oldest first,
   * by report key and then by number: the newest revision of a period stands
   * for it, and an edition that held no value for a number adds no point.
   */
  /**
   * The numbers a layout's `spark: editions` draws before the edition being
   * drawn: each stat's value in the report's earlier editions, the last of each
   * day (or the newest revision of each period). Nothing is read where no
   * stat asks for them.
   */
  private async pastFor(key: string, layout: ReportLayout, head: { publishedAt: string; period?: string; zone?: string }): Promise<Past> {
    if (!layout.blocks.some((b) => b.kind === 'stats' && b.items.some((i) => i.spark === SPARK_EDITIONS))) return {}
    const rows = await this.deps.db.query<{ published_at: Date; period: string | null; items: { name: string; value: number | null }[] }>(
      `SELECT published_at, period, jsonb_path_query_array(content, '$.blocks[*] ? (@.kind == "stats").items[*]') AS items
       FROM report_editions WHERE report = $1 ORDER BY number DESC LIMIT $2`,
      [key, PAST_EDITIONS],
    )
    const editions = rows.rows.map((r) => ({ publishedAt: r.published_at.toISOString(), period: r.period, headline: Object.fromEntries(r.items.map((i) => [i.name, typeof i.value === 'number' ? i.value : null])) }))
    return pastOf(editions, head, head.zone)
  }

  private async trendsOf(keys: readonly string[]): Promise<Map<string, Record<string, number[]>>> {
    const rows = await this.deps.db.query<{ report: string; number: number; period: string | null; published_at: Date; items: { name: string; value: number | null }[] }>(
      `SELECT report, number, period, published_at, items FROM (
         SELECT report, number, period, published_at,
           jsonb_path_query_array(content, '$.blocks[*] ? (@.kind == "stats").items[*]') AS items,
           row_number() OVER (PARTITION BY report, coalesce(period, number::text) ORDER BY number DESC) AS revision
         FROM report_editions WHERE report = ANY($1)
       ) e WHERE revision = 1`,
      [keys],
    )
    const placed = (r: { number: number; period: string | null; published_at: Date }) => placeOf({ ...r, publishedAt: r.published_at })
    const byReport = new Map<string, typeof rows.rows>()
    for (const r of rows.rows) byReport.set(r.report, [...(byReport.get(r.report) ?? []), r])
    const trends = new Map<string, Record<string, number[]>>()
    for (const [key, list] of byReport) {
      const oldest = list.map((r) => ({ r, at: placed(r) })).sort((a, b) => a.at.localeCompare(b.at) || a.r.number - b.r.number).slice(-TREND_EDITIONS)
      const trend: Record<string, number[]> = {}
      for (const { r } of oldest) for (const i of r.items) if (typeof i.value === 'number') (trend[i.name] ??= []).push(i.value)
      trends.set(key, trend)
    }
    return trends
  }

  /** The live schedules that publish each of these reports, by report key: the next to fire first. */
  private async schedulesOf(keys: readonly string[]): Promise<Map<string, ReportSchedule[]>> {
    const schedules = new Map<string, ReportSchedule[]>()
    const rows = await this.deps.db.query<{ id: string; key: string; title: string; cadence: Cadence; state: ReportSchedule['state']; next_at: Date | null; owner: string }>(`SELECT id, target->'entity'->>'key' AS key, title, cadence, state, next_at, owner FROM action_schedules WHERE target->'entity'->>'blueprint' = $1 AND target->'entity'->>'key' = ANY($2) AND state IN ('awaiting', 'active', 'paused') ORDER BY next_at NULLS LAST`, [REPORT_BLUEPRINT, keys])
    for (const r of rows.rows) schedules.set(r.key, [...(schedules.get(r.key) ?? []), { id: r.id, title: r.title, when: cadenceWords(r.cadence, r.next_at ?? new Date()), rhythm: rhythmOf(r.cadence), state: r.state, nextAt: r.next_at?.toISOString() ?? null, owner: r.owner }])
    return schedules
  }

  /** A report as one person reads it: its record, its versions, and its editions, newest first, with their numbers. */
  async page(key: string, who: Identity): Promise<ReportPage> {
    const { report, reader } = await this.readable(key, who)
    const versions = await this.deps.db.query<{ version: number; note: string | null; by: string; at: Date; restored_from: number | null }>('SELECT version, note, by, at, restored_from FROM report_versions WHERE report = $1 ORDER BY version DESC', [key])
    const rows = (await this.deps.db.query<{ number: number; published_at: Date; content: EditionContent; period: string | null; revision: number | null }>('SELECT number, published_at, content, period, revision FROM report_editions WHERE report = $1', [key])).rows.map((r) => ({ ...r, publishedAt: r.published_at }))
    // Listed newest first by where each lies (`editions.ts`): the newest revision of a period stands for it; an older one is kept, and says it was replaced.
    const editions = inOrder(rows)
    const newestOf = new Map([...standingOfPeriods(editions)].map(([p, r]) => [p, r.number]))
    const lines: ReportEditionLine[] = editions.map((r) => ({ number: r.number, publishedAt: r.published_at.toISOString(), summary: summaryOf(r.content), headline: headlineOf(r.content.blocks), ...(r.period ? { period: r.period, revision: r.revision ?? 1, ...(newestOf.get(r.period) !== r.number ? { replaced: true as const } : {}) } : {}) }))
    const stats = editions[0]?.content.blocks.flatMap((b) => (b.kind === 'stats' ? b.items.map((i) => ({ name: i.name, title: i.title, ...(i.unit !== undefined ? { unit: i.unit } : {}), ...(i.decimals !== undefined ? { decimals: i.decimals } : {}), ...(i.format ? { format: i.format } : {}), ...(i.better ? { better: i.better } : {}) })) : [])) ?? []
    const vs: ReportVersion[] = versions.rows.map((r) => ({ version: r.version, note: r.note, by: r.by, at: r.at.toISOString(), restoredFrom: r.restored_from }))
    // A reader is shown the editions alone: no layout versions, and no schedules.
    if (reader) return { report, canChange: false, reader: true, versions: [], editions: lines, stats, schedules: [] }
    return { report, canChange: await this.mayChange(report, who), versions: vs, editions: lines, stats, schedules: (await this.schedulesOf([key])).get(key) ?? [] }
  }

  /** One edition as one person reads it, whole, as it was published: whoever sees the report, and its readers. */
  async edition(key: string, number: number, who: Identity): Promise<ReportEditionRead> {
    await this.readable(key, who)
    const row = (await this.deps.db.query<{ content: EditionContent; data: Record<string, DataSet> }>('SELECT content, data FROM report_editions WHERE report = $1 AND number = $2', [key, number])).rows[0]
    if (!row) throw new ReportError(`Report "${key}" has no edition ${number}`, 404)
    return { content: await this.sourced(key, number, row.content, row.data), data: row.data }
  }

  /**
   * One section of the report's newest edition, as Markdown, as one person
   * reads it: whoever sees the report, and its readers. The newest is the last
   * published, but for a revision of a period older than the newest period
   * another edition covers: a report that covers periods is read at the newest.
   */
  async section(key: string, name: string, who: Identity): Promise<ReportSectionRead> {
    const { report } = await this.readable(key, who)
    const rows = (await this.deps.db.query<{ number: number; published_at: Date; content: EditionContent; period: string | null }>('SELECT number, published_at, content, period FROM report_editions WHERE report = $1', [key])).rows
    const row = standing(rows.map((r) => ({ ...r, publishedAt: r.published_at })))
    if (!row) throw new ReportError(`Report "${key}" has no edition yet`, 404)
    const found = sectionOf(row.content.blocks, name)
    this.deps.log.debug(found ? 'report section read' : 'report section not in its edition', { report: key, edition: row.number, section: name })
    return {
      report: { key, title: report.title ?? key },
      edition: { number: row.number, publishedAt: row.published_at.toISOString(), ...(row.period ? { period: row.period } : {}) },
      section: found?.title ?? name,
      markdown: found ? drawMarkdown(found.blocks, row.content.zone) : null,
      sections: sectionNames(row.content.blocks),
    }
  }

  /**
   * An edition whose every table says what it shows of its data set: one kept
   * before tables said so reads it from the layout version it was published
   * from, so its tables download as the newer ones do.
   */
  private async sourced(key: string, number: number, content: EditionContent, data: Record<string, DataSet>): Promise<EditionContent> {
    if (!content.blocks.some((b) => b.kind === 'table' && !b.data)) return content
    const record_ = await this.deps.reader.get({ blueprint: EDITION_BLUEPRINT, key: editionKey(key, number) })
    const version = Number(record_?.fields.layout_version ?? 0)
    const kept = version ? (await this.deps.db.query<{ layout: string }>('SELECT layout FROM report_versions WHERE report = $1 AND version = $2', [key, version])).rows[0] : undefined
    const { layout } = parseLayout(kept?.layout ?? '')
    if (!layout) {
      this.deps.log.debug('edition tables not sourced: its layout version is not kept', { report: key, edition: number, version })
      return content
    }
    this.deps.log.debug('edition tables sourced from the layout version it was published from', { report: key, edition: number, version })
    return withTableSources(content, layout, data)
  }

  /**
   * One data set an edition or a preview kept, as a workbook: the rows it kept
   * when it was drawn, never read again. With `table`, the index of a table
   * block over it, the sheet holds that table's columns, in its order and with
   * its titles; without, every column of the set. Whoever may read the edition
   * (or the preview) may download it.
   */
  async workbookOf(key: string, of: { edition: number } | { preview: string }, set: string, table: number | undefined, who: Identity): Promise<{ bytes: Buffer; name: string }> {
    const read = 'edition' in of ? await this.edition(key, of.edition, who) : await this.preview(key, of.preview, who)
    const which = 'edition' in of ? `Edition ${of.edition} of report "${key}"` : `The preview of report "${key}"`
    const kept = Object.hasOwn(read.data, set) ? read.data[set] : undefined
    if (!kept) throw new ReportError(`${which} kept no data set "${set}"`, 404)
    let title = set
    let ids = kept.columns.map((c) => c.id)
    let totals: { cells: string[]; values: (number | null)[] } | undefined
    let sheet: TableSheet | undefined
    if (table !== undefined) {
      const b = read.content.blocks[table]
      if (b?.kind !== 'table' || b.data !== set) throw new ReportError(`${which} has no table ${table} over data set "${set}"`, 404)
      title = b.title ?? set
      if (b.ids) ids = b.ids
      totals = b.totals
      sheet = b.sheet
    }
    const preview = 'preview' in of
    const c = read.content
    const when = preview ? 'preview' : c.period ? `${periodWords(c.period)}${(c.revision ?? 1) > 1 ? ` revision ${c.revision}` : ''}` : `edition ${c.number}`
    return { bytes: keptWorkbook(c, kept, set, ids, title, preview, totals, sheet), name: `${c.title} - ${when} - ${title}` }
  }

  /** The newest revision of one period's edition, as one person reads it: whoever sees the report, and its readers. */
  async periodEdition(key: string, period: string, who: Identity): Promise<ReportEditionRead> {
    await this.readable(key, who)
    const row = await this.periodRow(key, period)
    if (!row) throw new ReportError(`Report "${key}" has no edition for ${periodWords(period)}`, 404)
    return { content: await this.sourced(key, row.number, row.content, row.data), data: row.data, number: row.number }
  }

  /** The newest revision of a period's edition, as kept. */
  private async periodRow(key: string, period: string): Promise<{ number: number; revision: number; content: EditionContent; data: Record<string, DataSet> } | undefined> {
    return (await this.deps.db.query<{ number: number; revision: number; content: EditionContent; data: Record<string, DataSet> }>('SELECT number, revision, content, data FROM report_editions WHERE report = $1 AND period = $2 ORDER BY revision DESC LIMIT 1', [key, period])).rows[0]
  }

  /**
   * The period a publish or preview covers, on the clock of the moment the run
   * was asked, so a schedule's firing covers the period it fired in however
   * long it waits: the one its run names, the one under way where it says
   * `current`, else, where the layout covers a kind of period, the one that
   * last closed; null where it covers days, so it reads today.
   */
  private periodOf(run: ActionRun, layout: ReportLayout, zone: string): Period | null {
    const period = askedPeriod(typeof run.inputs.period === 'string' ? run.inputs.period : '', typeof layout.covers === 'string' ? layout.covers : null, new Date(run.createdAt), zone)
    if (typeof period === 'string') throw new ReportError(period, 400, 'period')
    return period
  }

  /** An edition drawn as a mail, for the desk to send to the recipients the publish named, with the pictures it carries; null when it is gone. */
  async mailOf(key: string, number: number): Promise<{ html: string; pictures: MailPicture[] } | null> {
    const row = (await this.deps.db.query<{ content: EditionContent; data: Record<string, DataSet> }>('SELECT content, data FROM report_editions WHERE report = $1 AND number = $2', [key, number])).rows[0]
    if (!row) return null
    const { add, pictures } = await mailPictures('cid')
    return { html: drawEdition(await this.sourced(key, number, row.content, row.data), 'email', this.pageUrl(key, number), this.exportsOf(key, number), false, undefined, add), pictures }
  }

  /** Where each table of an edition downloads from, on the hub's own address: it opens signed in, for whoever may read the edition. None where the hub knows no address of its own. */
  exportsOf(key: string, number: number): ExportOf | undefined {
    if (!/^https?:\/\//.test(this.deps.publicUrl)) return undefined
    return (block, data) => `${this.deps.publicUrl}/v1/reports/${encodeURIComponent(key)}/editions/${number}/data/${encodeURIComponent(data)}/export?table=${block}`
  }

  /** One layout version, as whoever may see the report reads it. */
  async version(key: string, version: number, who: Identity): Promise<string> {
    await this.seen(key, who)
    const row = (await this.deps.db.query<{ layout: string }>('SELECT layout FROM report_versions WHERE report = $1 AND version = $2', [key, version])).rows[0]
    if (!row) throw new ReportError(`Report "${key}" has no version ${version}`, 404)
    return row.layout
  }

  /** The preview a run drew, as whoever may see the report reads it. */
  async preview(key: string, run: string, who: Identity): Promise<ReportPreviewRead> {
    await this.seen(key, who)
    const row = (await this.deps.db.query<{ content: EditionContent; data: Record<string, DataSet> }>('SELECT content, data FROM report_previews WHERE report = $1 AND run = $2', [key, run])).rows[0]
    if (!row) throw new ReportError(`No preview of report "${key}" from run "${run}": it was never drawn, or is let go`, 404)
    return { content: row.content, data: row.data }
  }

  /** Lets go of what an edition the lifecycle removed kept, and of previews older than `previewDays`. */
  async prune(previewDays: number): Promise<number> {
    const gone = await this.deps.db.query(
      `DELETE FROM report_editions r WHERE NOT EXISTS (SELECT 1 FROM entities e WHERE e.blueprint = $1 AND e.key = r.report || '/' || CASE WHEN r.number >= 1000 THEN r.number::text ELSE lpad(r.number::text, 4, '0') END AND e.state <> 'deleted') AND r.published_at < now() - interval '1 hour'`,
      [EDITION_BLUEPRINT],
    )
    const previews = await this.deps.db.query(`DELETE FROM report_previews WHERE created_at < now() - make_interval(days => $1)`, [previewDays])
    const n = (gone.rowCount ?? 0) + (previews.rowCount ?? 0)
    if (n) this.deps.log.info('report editions and previews let go', { editions: gone.rowCount ?? 0, previews: previews.rowCount ?? 0 })
    return n
  }
}

/** The key of a report's edition: the report's key and its number, so they sort in order. */
/**
 * The rows one data set kept, as a workbook: a sheet of the columns asked, in
 * their order and with their titles, money as amounts in Excel's money format,
 * and a sheet that says what it is, and that it is cut where the edition kept
 * only the first rows.
 */
export function keptWorkbook(content: EditionContent, read: DataSet, name: string, ids: readonly string[], title: string, preview: boolean, totals?: { cells: string[]; values: (number | null)[] }, sheet?: TableSheet): Buffer {
  // A table that keeps some rows or heads them by a column downloads what it shows, in its order, its heading first.
  const set = sheet ? { ...read, rows: sheet.rows.flatMap((i) => (read.rows[i] ? [read.rows[i]!] : [])) } : read
  const idx = ids.map((id) => columnIndex(set, id)).filter((i) => i >= 0)
  const columns = idx.map((i) => set.columns[i]!)
  const money = columns.map((col) => (col.format?.kind === 'currency' ? sheetMoney(col.format) : undefined))
  // A moment is a date-time the sheet can sort and add to, on the report's clock, as the edition says it.
  const zone = content.zone ?? 'UTC'
  const formats = columns.map((col, k) => (col.time ? SHEET_TIME : (money[k]?.code ?? sheetNumber(col.decimals, col.unit))))
  const rows = set.rows.map((r) => idx.map((i, k) => {
    const v = r[i]
    const m = money[k]
    const at = columns[k]!.time ? momentOf(v) : null
    if (at) return sheetSerial(at.at, at.day ? 'UTC' : zone)
    return m && typeof v === 'number' ? m.amount(v) : cellValue(v)
  }))
  // A table's totals row is its last, as the edition worked it out over every row it kept: its title first, then each total as a number.
  if (totals && totals.values.length === idx.length) rows.push(totals.values.map((v, k) => (k === 0 ? totals.cells[0] : v === null ? null : money[k] ? money[k].amount(v) : v)))
  const group = sheet?.group && sheet.group.names.length === set.rows.length ? sheet.group : null
  if (group) rows.forEach((r, n) => r.unshift(group.names[n] ?? null))
  const kept = set.rows.length
  const about: unknown[][] = [
    ['Report', content.title],
    ...(preview ? [['Preview', `drawn as edition ${content.number} would be, and sent to nobody`]] : [['Edition', content.number]]),
    ...(content.period ? [['Period', periodWords(content.period)], ['Revision', content.revision ?? 1]] : []),
    [preview ? 'Drawn (UTC)' : 'Published (UTC)', content.publishedAt],
    ['Data set', name],
    ['Rows', kept],
    ...(sheet && set.rows.length !== read.rows.length ? [['Left out', `${(read.rows.length - set.rows.length).toLocaleString('en-US')} rows the table does not show`]] : []),
    ...(columns.some((col) => col.time) ? [['Times', `on the clock of ${zone}, as the ${preview ? 'preview' : 'edition'} says them`]] : []),
    ...(set.truncated ? [['Truncated', `The ${preview ? 'preview' : 'edition'} kept the first ${kept.toLocaleString('en-US')} of ${set.total.toLocaleString('en-US')} rows. The rest were not kept, so this sheet cannot hold them.`]] : []),
    ...(set.error ? [['Not read', set.error]] : []),
    ...(set.estimated ? [['Estimated', `${set.estimated.why}. ${set.estimated.rows.length.toLocaleString('en-US')} rows hold an estimate.`]] : []),
    ['Read from', `the rows the ${preview ? 'preview' : 'edition'} kept when it was drawn, never read again`],
  ]
  return workbook([
    { name: title, columns: [...(group ? [group.title] : []), ...columns.map((col) => col.title)], formats: [...(group ? [undefined] : []), ...formats], rows },
    { name: 'About', columns: ['About this download', ''], rows: about },
  ])
}

export function editionKey(report: string, number: number): string {
  return `${report}/${String(number).padStart(4, '0')}`
}

/** What an edition says in a line: its first narrative's opening, else its headline numbers, else the first words of its text. */
export function summaryOf(content: EditionContent): string {
  for (const b of content.blocks) if (b.kind === 'narrative' && b.text) return firstSentence(b.text)
  const stats = content.blocks.flatMap((b) => (b.kind === 'stats' ? b.items : []))
  if (stats.length) return stats.map((s) => `${s.title} ${amountOf(s.value, s)}`).join(' · ')
  // An edition of tables and the author's words says its first words; only one with none at all names itself.
  for (const b of content.blocks) if (b.kind === 'text' && b.text) return firstSentence(b.text)
  return `${content.title}, edition ${content.number}`
}

/** Written prose without the marks a writer may use: its first paragraph of words, never a heading, a list, or a table. */
function plainProse(text: string): string {
  // A heading written straight above its paragraph is no part of it.
  const paras = text.trim().split(/\n\s*\n/).map((p) => p.trim().replace(/^(#{1,6}\s[^\n]*(\n|$))+/, '').trim())
  // Words that are only a list say its first item, without the item's mark.
  const first = paras.find((p) => p && !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|\|)/.test(p)) ?? text.trim().split(/\n\s*\n/)[0]!.trim().replace(/^#{1,6}\s+/, '').split('\n')[0]!.replace(/^([-*+]|\d+[.)])\s+/, '')
  return first.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')
}

function firstSentence(text: string): string {
  const para = plainProse(text).replace(/\s+/g, ' ')
  const end = para.search(/[.!?](\s|$)/)
  const line = end >= 0 ? para.slice(0, end + 1) : para
  return line.length > 280 ? `${line.slice(0, 279)}…` : line
}

/** The table a tool answered: the JSON it printed, after any lines it printed first. */
function tableOfAnswer(text: string): DataSet {
  const trimmed = text.trim()
  const starts = ['[', '{'].map((c) => trimmed.indexOf(c)).filter((i) => i >= 0)
  return starts.length ? tableOf(trimmed.slice(Math.min(...starts))) : gap('the tool did not answer with JSON')
}


/** A report's record as a reader is shown it: what its editions already say, with no home, layout, or why it last failed. */
function asReader(e: Entity): Entity {
  const fields = Object.fromEntries(READER_FIELDS.filter((f) => e.fields[f] !== undefined).map((f) => [f, e.fields[f]]))
  return { id: e.id, blueprint: e.blueprint, key: e.key, title: e.title, icon: e.icon, state: e.state, hidden: e.hidden, fields, relations: {}, owner: e.owner, scope: e.scope, createdAt: e.createdAt, updatedAt: e.updatedAt, lastSeenAt: e.lastSeenAt, missingSince: e.missingSince, deletedAt: e.deletedAt, status: { level: e.status.level, reasons: [] } }
}

/** How often a cadence fires, as a shelf of reports reads it. */
function rhythmOf(c: Cadence): ReportSchedule['rhythm'] {
  if (c.every === 'once') return 'once'
  if (c.every === 'month') return 'monthly'
  return c.every === 'week' && c.days.length < 5 ? 'weekly' : 'daily'
}

/** What a list says of a report's newest edition, with each headline number's trend across the editions before it. */
function lineOf(last: { number: number; published_at: Date; content: EditionContent }, trends: Record<string, number[]>): NonNullable<ReportLine['latest']> {
  const stats = last.content.blocks.flatMap((b) => (b.kind === 'stats' ? b.items : []))
  const trend = Object.fromEntries(stats.flatMap((s) => (trends[s.name]?.length ? [[s.name, trends[s.name]!]] : [])))
  return { number: last.number, publishedAt: last.published_at.toISOString(), summary: summaryOf(last.content), stats, trends: trend, ...(last.content.period ? { period: last.content.period, ...(last.content.revision ? { revision: last.content.revision } : {}) } : {}) }
}

function listOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : typeof v === 'string' && v.trim() ? v.split(/[\s,;]+/).filter(Boolean) : []
}

function textOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null
}

/** A number a total holds, or null when it is none. */
function numberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** The totals that are an amount of their column, so are said as it is; a count is a count whatever it counts. */
const KEEPS_FORMAT: ReadonlySet<string> = new Set(['sum', 'avg', 'min', 'max'])

/**
 * A saved query's answer as a report's data set, as the query's view shapes
 * it. A view that groups gives one row a group: the values it is grouped by,
 * how many rows it holds, and what each column adds up to there, with the
 * column its own chart draws as its chart, else the first of those. Any other view gives its rows. What each column
 * adds up to over every row rides along as the data set's totals.
 */
export function dataOfAnswer(answer: QueryAnswer, view: QueryView | undefined): DataSet {
  const titleOf = (id: string) => answer.columns.find((c) => c.id === id)?.title ?? id
  // A column shown as money stays money wherever it is said: in its own rows, and in a total that is an amount of it.
  const formatOf = (id: string, how?: string) => {
    const format = answer.columns.find((c) => c.id === id)?.format
    return format && (how === undefined || KEEPS_FORMAT.has(how)) ? { format } : {}
  }
  // A column of links stays links in its own rows and where rows are grouped by it; a total of it is a count.
  const linkOf = (id: string) => {
    const link = answer.columns.find((c) => c.id === id)?.link
    return link ? { link } : {}
  }
  // A column of moments stays moments in its own rows and where rows are grouped by it, so each is said in the report's clock.
  const timeOf = (id: string): { time?: true } => (answer.columns.find((c) => c.id === id)?.kind === 'datetime' ? { time: true } : {})
  // In the answer's own column order: the order a view's totals were kept in is the database's, not the author's.
  const placeOf = (id: string) => answer.columns.findIndex((c) => c.id === id)
  const added = Object.entries(view?.totals ?? {}).filter(([id]) => placeOf(id) >= 0).sort(([a], [b]) => placeOf(a) - placeOf(b))
  const totalTitle = (id: string, how: string) => (how === 'sum' ? titleOf(id) : `${titleOf(id)} (${how})`)
  const totals = added.map(([id, how]) => ({ name: id, title: totalTitle(id, how), value: numberOrNull(answer.totals?.[id]), ...formatOf(id, how) }))
  const shape = totals.length ? { totals } : {}
  const estimated = estimateOf(answer)
  if (!answer.groups) {
    const set = capped(answer.columns.map((c) => ({ id: c.id, title: c.title, ...formatOf(c.id), ...linkOf(c.id), ...timeOf(c.id) })), answer.rows.map((r) => r.values), answer.kept)
    return { ...set, ...(totals.length ? { shape } : {}), ...(estimated ? { estimated } : {}) }
  }
  const by: string[] = []
  const rows: unknown[][] = []
  const walk = (groups: readonly QueryAnswerGroup[], path: unknown[], depth: number) => {
    for (const g of groups) {
      by[depth] = g.column
      const here = [...path, g.value]
      if (g.groups) walk(g.groups, here, depth + 1)
      else rows.push([...here, g.count, ...added.map(([id]) => g.totals[id] ?? null)])
    }
  }
  walk(answer.groups, [], 0)
  const columns = [...by.map((id) => ({ id, title: titleOf(id), ...formatOf(id), ...linkOf(id), ...timeOf(id) })), { id: 'rows', title: 'Rows' }, ...added.map(([id, how]) => ({ id: `${id}_${how}`, title: totalTitle(id, how), ...formatOf(id, how) }))]
  // The chart draws the column the query's own chart draws, when it adds one up; else the first it adds up, else how many rows.
  const picked = added.find(([id]) => id === view?.chart?.column) ?? added[0]
  const y = picked ? `${picked[0]}_${picked[1]}` : 'rows'
  return { ...capped(columns, rows), shape: { ...shape, ...(by[0] ? { chart: { x: by[0], y: [y] } } : {}) }, ...(estimated ? { estimated: { ...estimated, rows: [] } } : {}) }
}

/**
 * What an answer read from the past could not fill, or filled by carrying the
 * earliest known state back (ORY-3004, ORY-3005): its estimated columns, the
 * rows it shows that hold such a value, and why, as the edition says it. Null
 * when it filled everything from what the hub kept.
 */
export function estimateOf(answer: QueryAnswer): DataSet['estimated'] | null {
  const columns = answer.columns.filter((c) => c.estimated).map((c) => c.title)
  if (!answer.asOf?.partial || !columns.length) return null
  const rows = answer.rows.flatMap((r, i) => (r.noHistory?.length || r.estimated?.length ? [i] : []))
  const since = answer.asOf.wholeFrom.slice(0, 10)
  const unknown = answer.rows.some((r) => r.noHistory?.length)
  const carried = answer.rows.some((r) => r.estimated?.length) || (answer.asOf.carried && !unknown)
  const reads = rows.length === 1 ? 'one row reads' : `${rows.length.toLocaleString('en-US')} rows read`
  const why = carried && unknown
    ? `the hub kept no history of ${columns.join(', ')} before ${since}, so ${reads} the earliest value it knew, carried back, or a value it could not tell as empty.`
    : carried
      ? `the hub kept no history of ${columns.join(', ')} before ${since}, so ${reads} the earliest value it knew, carried back.`
      : `the hub kept no history of ${columns.join(', ')} before ${since}, so ${reads} a value it could not tell as empty.`
  return { columns, rows, why }
}
