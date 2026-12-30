import type { Entity, EntityRef } from '../shared/model.ts'
import { entityId } from '../shared/model.ts'
import { shortName, type RunWork, type RunWorkItem, type WorkLink, type WorkSetting } from '../shared/run-work.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import type { Reader } from './read.ts'
import type { View } from './visibility.ts'

const SETTING_KEY = 'work'

export interface WorksDeps {
  db: Db
  blueprints: Blueprints
  reader: Pick<Reader, 'hydrated'>
  log: Logger
}

/**
 * Finds the work a run names in the catalog (ORC-1032). The hub knows no
 * tracker: an admin names the blueprint that holds work. A name is looked up
 * when a run is read, as its reader, so what is shown is how the work stands
 * now, and nothing is shown of work the reader may not see.
 */
export class Works {
  private readonly deps: WorksDeps
  private current: WorkSetting | null = null

  constructor(deps: WorksDeps) {
    this.deps = deps
  }

  async load(): Promise<void> {
    const row = await this.deps.db.query<{ value: WorkSetting }>('SELECT value FROM settings WHERE key = $1', [SETTING_KEY])
    this.current = row.rows[0]?.value ?? null
  }

  setting(): WorkSetting | null {
    return this.current
  }

  /** Names the blueprint that holds work, or none. Every field and relation it names must be there. */
  async set(next: WorkSetting | null): Promise<void> {
    if (next) {
      const bp = this.deps.blueprints.get(next.blueprint)
      if (!bp) throw new Error(`Unknown blueprint "${next.blueprint}"`)
      if (next.key !== undefined && !next.key.includes('{name}')) throw new Error('key says where the short name goes, as {name}: such as "default/{name}"')
      for (const field of [next.state, next.url]) if (field !== undefined && !this.deps.blueprints.fieldDef(bp, field)) throw new Error(`Blueprint "${bp.id}" has no field "${field}"`)
      for (const relation of [...(next.partOf ?? []), ...(next.decidedIn ?? [])]) if (!bp.relations[relation]) throw new Error(`Blueprint "${bp.id}" has no relation "${relation}"`)
      await this.deps.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [SETTING_KEY, JSON.stringify(next)])
    } else await this.deps.db.query('DELETE FROM settings WHERE key = $1', [SETTING_KEY])
    this.current = next
    this.deps.log.info('work blueprint set', { work: next })
  }

  /** The keys a name may mean, the surest first. */
  private refsOf(name: string, setting: WorkSetting): EntityRef[] {
    const { blueprint } = setting
    const parsed = this.deps.blueprints.parse(name)
    const keys = [...(parsed?.blueprint === blueprint ? [parsed.key] : []), name, (setting.key ?? '{name}').replaceAll('{name}', () => shortName(name))]
    return [...new Set(keys)].map((key) => ({ blueprint, key }))
  }

  /** The work these names mean, as the reader may see it; null on a hub whose admin has named no work blueprint. */
  async found(names: readonly string[], view: View): Promise<RunWork | null> {
    const setting = this.current
    if (!setting) return null
    if (!names.length) return { items: [], unknown: [] }
    const seen = async (refs: EntityRef[]): Promise<Map<string, Entity>> => {
      const once = [...new Map(refs.map((r) => [entityId(r), r])).values()].filter((r) => view.seesEntity(r))
      return new Map(view.entities(await this.deps.reader.hydrated(once)).map((e) => [e.id, e]))
    }
    const wanted = names.map((name) => ({ name, refs: this.refsOf(name, setting) }))
    const works = await seen(wanted.flatMap((w) => w.refs))
    const items = new Map<string, Entity>()
    const unknown: string[] = []
    for (const { name, refs } of wanted) {
      const hit = refs.map((r) => works.get(entityId(r))).find((e) => !!e)
      if (hit) items.set(hit.id, hit)
      else unknown.push(name)
    }
    const partOf = (e: Entity): EntityRef[] => (setting.partOf ?? []).map((r) => e.relations[r] ?? []).find((ends) => ends.length) ?? []
    const decidedIn = (e: Entity): EntityRef[] => (setting.decidedIn ?? []).flatMap((r) => e.relations[r] ?? [])
    const around = await seen([...items.values()].flatMap((e) => [...partOf(e), ...decidedIn(e)]))
    const link = (e: Entity): WorkLink => ({ blueprint: e.blueprint, key: e.key, title: e.title, url: address(setting.url ? e.fields[setting.url] : null) })
    const links = (refs: EntityRef[]): WorkLink[] => refs.flatMap((r) => { const e = around.get(entityId(r)); return e ? [link(e)] : [] })
    const shown = [...items.values()].map((e): RunWorkItem => {
      const state = setting.state ? e.fields[setting.state] : null
      return { ...link(e), state: typeof state === 'string' && state ? state : null, partOf: links(partOf(e)), decidedIn: links(decidedIn(e)) }
    })
    this.deps.log.debug('work a run names looked up', { names: names.length, found: shown.length, unknown: unknown.length })
    return { items: shown, unknown }
  }
}

/** A field's value as an address a page may link to, or null. */
function address(value: unknown): string | null {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null
}
