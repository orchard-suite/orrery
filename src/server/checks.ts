// Health checks and runners. A `healthcheck` field names a URL and what to
// expect. Runners in each network segment pull their checks, run them, and
// push results; the hub has a built-in runner for public URLs. Several
// runners on one check give a reachability matrix.

import { z } from 'zod'
import type { CheckResult, HealthCheck, SecretSummary } from '../shared/api.ts'
import type { EntityRef, StatusLevel } from '../shared/model.ts'
import type { Blueprints } from './blueprints.ts'
import type { Db } from './db.ts'
import type { EntityRow } from './entities.ts'
import type { Events } from './events.ts'
import { NO_QUEUE, type Queue } from './derive.ts'
import type { Logger } from './log.ts'
import { fetchPatient, recordRefusal } from './metrics.ts'
import { originOf, refusedCall } from './outbound.ts'
import { layersOf } from './read.ts'
import type { SecretBox } from './secrets.ts'
import { SourceError } from './sources.ts'
import { resolve } from './values.ts'

export const HUB_RUNNER = 'hub'

/** A stored secret asked for a place nobody named for it. */
export class SecretRefused extends Error {
  constructor(secret: string, to: string | null) {
    super(`secret "${secret}" may not be sent to ${to ?? 'that address'}: whoever manages secrets names where it may go, on the Sources page, under Check secrets`)
  }
}

const bad = (text: string): never => {
  throw new SourceError(`"${text}" is no place a secret can be sent: name an origin, such as https://api.example.com`)
}

export const healthcheckSchema = z.object({
  url: z.string().url(),
  method: z.enum(['GET', 'HEAD', 'POST']).default('GET'),
  /** A status code, a class like `2xx`, or `ok` for anything below 500 (a login redirect still means the site answers). Defaults to 2xx. */
  expectStatus: z.union([z.number().int(), z.string().regex(/^([1-5]xx|ok)$/)]).default('2xx'),
  /** A substring the body must contain. */
  expectBody: z.string().optional(),
  timeoutMs: z.number().int().min(100).max(60_000).default(5000),
  auth: z.object({ type: z.enum(['bearer', 'basic', 'header']), secretRef: z.string().min(1), header: z.string().optional() }).optional(),
  /** Runner source ids. Defaults to the hub's own runner. */
  runners: z.array(z.string().min(1)).default([HUB_RUNNER]),
  /** What a healthy result looks like from these runners. */
  expect: z.enum(['reachable', 'unreachable']).default('reachable'),
  /** Skip TLS verification, for self-signed LAN certificates. */
  insecure: z.boolean().default(false),
})

export interface AssignedCheck {
  entity: EntityRef
  field: string
  check: HealthCheck
  /** Secret value for the runner to use; never exposed on the read API. */
  secret?: string
}

export const resultSchema = z.object({
  results: z.array(
    z.object({
      blueprint: z.string(),
      key: z.string(),
      field: z.string(),
      ok: z.boolean(),
      status: z.number().int().nullable().optional(),
      latencyMs: z.number().int().nullable().optional(),
      error: z.string().nullable().optional(),
      checkedAt: z.string().optional(),
    }),
  ),
})

export class Checks {

  private readonly db: Db
  private readonly blueprints: Blueprints
  private readonly secrets: SecretBox
  private readonly events: Events
  private readonly log: Logger

  /** The deriver's queue: a result that lands or goes moves its entity's status. The hub wires it. */
  queue: Queue = NO_QUEUE

  constructor(db: Db, blueprints: Blueprints, secrets: SecretBox, events: Events, log: Logger) {
    this.db = db
    this.blueprints = blueprints
    this.secrets = secrets
    this.events = events
    this.log = log
  }

  // Secrets -------------------------------------------------------------------

  /**
   * Stores a secret, or where one may be sent, or both. A value alone keeps
   * the places named before; a new one may be sent nowhere until a place is
   * named, so whoever makes an action never decides where a secret goes.
   */
  async setSecret(name: string, set: { value?: string; origins?: string[] }): Promise<void> {
    if (!/^[a-z0-9][a-z0-9_.-]*$/.test(name)) throw new SourceError('secret names are lowercase letters, digits, and _ . -')
    const origins = set.origins && [...new Set(set.origins.map((text) => originOf(text) ?? bad(text)))].sort()
    if (set.value !== undefined) {
      await this.db.query(`INSERT INTO secrets (name, sealed, origins, updated_at) VALUES ($1, $2, coalesce($3::text[], '{}'), now()) ON CONFLICT (name) DO UPDATE SET sealed = EXCLUDED.sealed, origins = coalesce($3::text[], secrets.origins), updated_at = now()`, [name, this.secrets.seal(set.value), origins ?? null])
    } else {
      const moved = await this.db.query('UPDATE secrets SET origins = coalesce($2::text[], origins) WHERE name = $1', [name, origins ?? null])
      if (!moved.rowCount) throw new SourceError(`No secret is named "${name}"`, 404)
    }
    this.log.info('secret stored', { name, value: set.value !== undefined, ...(origins ? { origins } : {}) })
  }

  async listSecrets(): Promise<SecretSummary[]> {
    const rows = await this.db.query<{ name: string; origins: string[] | null; updated_at: Date }>('SELECT name, origins, updated_at FROM secrets ORDER BY name')
    return rows.rows.map((r) => ({ name: r.name, origins: r.origins ?? [], updatedAt: r.updated_at.toISOString() }))
  }

  /** Where a secret may be sent, or null for one the hub does not hold. */
  async secretOrigins(name: string): Promise<string[] | null> {
    const row = (await this.db.query<{ origins: string[] | null }>('SELECT origins FROM secrets WHERE name = $1', [name])).rows[0]
    return row ? (row.origins ?? []) : null
  }

  /**
   * Names, once, where each secret stored before the hub kept it may be sent:
   * the places `uses` and the health checks send it to today. One nothing
   * uses may be sent nowhere until a place is named for it.
   */
  async nameOrigins(uses: { secret: string; url: string }[]): Promise<void> {
    const unnamed = await this.db.query<{ name: string }>('SELECT name FROM secrets WHERE origins IS NULL')
    if (!unnamed.rowCount) return
    const all = [...uses, ...(await this.all()).flatMap((c) => (c.check.auth ? [{ secret: c.check.auth.secretRef, url: c.check.url }] : []))]
    for (const { name } of unnamed.rows) {
      const origins = [...new Set(all.filter((u) => u.secret === name).flatMap((u) => originOf(u.url) ?? []))].sort()
      await this.db.query('UPDATE secrets SET origins = $2 WHERE name = $1 AND origins IS NULL', [name, origins])
      this.log.info('where a stored secret may be sent was named from what sends it today', { secret: name, origins })
    }
  }

  async deleteSecret(name: string): Promise<void> {
    await this.db.query('DELETE FROM secrets WHERE name = $1', [name])
  }

  /**
   * The value of a stored secret, to be sent to `url`: for a runner or an
   * action backend, never for the read API. Undefined when the hub does not
   * hold it; a `SecretRefused` when nobody named that place for it.
   */
  async openSecret(name: string, url: string): Promise<string | undefined> {
    const row = await this.db.query<{ sealed: string; origins: string[] | null }>('SELECT sealed, origins FROM secrets WHERE name = $1', [name])
    if (!row.rows[0]) {
      this.log.warn('a secret that does not exist was asked for', { secret: name })
      return undefined
    }
    const to = originOf(url)
    if (!to || !row.rows[0].origins?.includes(to)) {
      recordRefusal('secret_destination')
      this.log.warn('secret not opened: nobody named this place for it', { secret: name, to, named: row.rows[0].origins ?? [] })
      throw new SecretRefused(name, to)
    }
    try {
      return this.secrets.open(row.rows[0].sealed)
    } catch (error) {
      this.log.error('secret cannot be opened: it was sealed with a different SECRET_KEY', { secret: name, error })
      return undefined
    }
  }

  // Checks ----------------------------------------------------------------------

  /** Every check on every active entity, or on `of` alone. With `withSecrets`, auth secrets are opened for a runner. */
  async all(withSecrets = false, of?: EntityRef): Promise<AssignedCheck[]> {
    const fields = this.blueprints.list().filter((bp) => !of || bp.id === of.blueprint).flatMap((bp) => Object.entries(bp.fields).filter(([, f]) => f.type === 'healthcheck').map(([name]) => ({ blueprint: bp.id, field: name })))
    if (!fields.length) return []
    const rows = of
      ? await this.db.query<EntityRow>(`SELECT * FROM entities WHERE state = 'active' AND blueprint = $1 AND key = $2`, [of.blueprint, of.key])
      : await this.db.query<EntityRow>(`SELECT * FROM entities WHERE state = 'active' AND blueprint = ANY($1)`, [[...new Set(fields.map((f) => f.blueprint))]])
    const out: AssignedCheck[] = []
    for (const row of rows.rows) {
      for (const f of fields.filter((x) => x.blueprint === row.blueprint)) {
        const value = resolve(f.field, layersOf(row), undefined)?.value
        if (!value || typeof value !== 'object') continue
        const parsed = healthcheckSchema.safeParse(value)
        if (!parsed.success) {
          this.log.warn('health check ignored: does not fit the schema', { blueprint: row.blueprint, key: row.key, field: f.field, issues: parsed.error.issues.map((i) => i.message) })
          continue
        }
        const item: AssignedCheck = { entity: { blueprint: row.blueprint, key: row.key }, field: f.field, check: parsed.data }
        if (withSecrets && parsed.data.auth) {
          const secret = await this.openSecret(parsed.data.auth.secretRef, parsed.data.url).catch((error: unknown) => {
            if (error instanceof SecretRefused) return undefined
            throw error
          })
          if (secret !== undefined) item.secret = secret
        }
        out.push(item)
      }
    }
    return out
  }

  async forRunner(runner: string): Promise<AssignedCheck[]> {
    return (await this.all(true)).filter((c) => c.check.runners.includes(runner))
  }

  /**
   * Keeps each result as the latest for its check. An entity's status reads
   * whether a check passed and what it failed with, so only a result that is
   * new or says something else of those sends its entity to be derived: a
   * check that passes again every half minute moves nothing. A runner speaks
   * only for the checks that name it: any other result is left out.
   */
  async record(runner: string, results: z.infer<typeof resultSchema>['results']): Promise<number> {
    const moved: EntityRef[] = []
    const asked = new Set((await this.all()).filter((c) => c.check.runners.includes(runner)).map((c) => `${c.entity.blueprint}|${c.entity.key}|${c.field}`))
    const its = results.filter((r) => asked.has(`${r.blueprint}|${r.key}|${r.field}`))
    if (its.length < results.length) this.log.warn('check results left out: the checks do not name this runner', { runner, left: results.length - its.length })
    for (const r of its) {
      const kept = await this.db.query<{ had: boolean; was_ok: boolean | null; was_error: string | null }>(
        `WITH was AS (SELECT ok, error FROM check_results WHERE blueprint = $1 AND key = $2 AND field = $3 AND runner = $4)
         INSERT INTO check_results (blueprint, key, field, runner, ok, status, latency_ms, error, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (blueprint, key, field, runner) DO UPDATE SET ok = EXCLUDED.ok, status = EXCLUDED.status, latency_ms = EXCLUDED.latency_ms, error = EXCLUDED.error, at = EXCLUDED.at
         RETURNING EXISTS (SELECT 1 FROM was) AS had, (SELECT ok FROM was) AS was_ok, (SELECT error FROM was) AS was_error`,
        [r.blueprint, r.key, r.field, runner, r.ok, r.status ?? null, r.latencyMs ?? null, r.error ?? null, r.checkedAt ? new Date(r.checkedAt) : new Date()],
      )
      const was = kept.rows[0]!
      if (!was.had || was.was_ok !== r.ok || was.was_error !== (r.error ?? null)) moved.push({ blueprint: r.blueprint, key: r.key })
      this.log.info('check result', { runner, entity: `${r.blueprint}:${r.key}`, field: r.field, ok: r.ok, status: r.status, latencyMs: r.latencyMs, error: r.error })
      this.events.emit({ type: 'entity', blueprint: r.blueprint, key: r.key, values: true })
    }
    await this.queue.enqueue(this.db, moved)
    await this.queue.inline(moved)
    return its.length
  }

  /** Latest result per (entity, field, runner), keyed by entity id: of `refs` when given, else of every entity. */
  async results(refs?: EntityRef[]): Promise<Map<string, CheckResult[]>> {
    type Row = { blueprint: string; key: string; field: string; runner: string; ok: boolean; status: number | null; latency_ms: number | null; error: string | null; at: Date }
    const rows = refs
      ? await this.db.query<Row>('SELECT * FROM check_results WHERE (blueprint, key) IN (SELECT * FROM unnest($1::text[], $2::text[]))', [refs.map((r) => r.blueprint), refs.map((r) => r.key)])
      : await this.db.query<Row>('SELECT * FROM check_results')
    const out = new Map<string, CheckResult[]>()
    for (const r of rows.rows) {
      const id = `${r.blueprint}:${r.key}`
      out.set(id, [...(out.get(id) ?? []), { blueprint: r.blueprint, key: r.key, field: r.field, runner: r.runner, ok: r.ok, status: r.status, latencyMs: r.latency_ms, error: r.error, at: r.at.toISOString() }])
    }
    return out
  }

  /** Drops results for checks that no longer exist. */
  async prune(): Promise<void> {
    const live = new Set((await this.all()).flatMap((c) => c.check.runners.map((r) => `${c.entity.blueprint}|${c.entity.key}|${c.field}|${r}`)))
    const rows = await this.db.query<{ blueprint: string; key: string; field: string; runner: string }>('SELECT blueprint, key, field, runner FROM check_results')
    for (const r of rows.rows) {
      if (!live.has(`${r.blueprint}|${r.key}|${r.field}|${r.runner}`)) {
        await this.db.query('DELETE FROM check_results WHERE blueprint = $1 AND key = $2 AND field = $3 AND runner = $4', [r.blueprint, r.key, r.field, r.runner])
        await this.queue.enqueue(this.db, [r])
      }
    }
  }

  // The built-in runner ------------------------------------------------------

  async runHub(): Promise<void> {
    const checks = await this.forRunner(HUB_RUNNER)
    if (!checks.length) return
    const results = await Promise.all(checks.map((c) => execute(c)))
    await this.record(HUB_RUNNER, results.map((r, i) => ({ ...checks[i]!.entity, field: checks[i]!.field, ...r })))
    await this.prune()
  }
}

/** Runs one check with fetch. Shared with nothing: the Go runner has its own. */
export async function execute(c: AssignedCheck): Promise<{ ok: boolean; status: number | null; latencyMs: number; error: string | null; checkedAt: string }> {
  const started = Date.now()
  const headers: Record<string, string> = { 'user-agent': 'orrery-check/1' }
  if (c.check.auth && c.secret !== undefined) {
    if (c.check.auth.type === 'bearer') headers.authorization = `Bearer ${c.secret}`
    else if (c.check.auth.type === 'basic') headers.authorization = `Basic ${Buffer.from(c.secret).toString('base64')}`
    else headers[c.check.auth.header ?? 'x-api-key'] = c.secret
  }
  try {
    const res = await fetchPatient('check', c.check.url, { method: c.check.method, headers, signal: AbortSignal.timeout(c.check.timeoutMs), redirect: 'manual' })
    const latencyMs = Date.now() - started
    const statusOk = typeof c.check.expectStatus === 'number' ? res.status === c.check.expectStatus : c.check.expectStatus === 'ok' ? res.status < 500 : String(res.status)[0] === c.check.expectStatus[0]
    let bodyOk = true
    if (c.check.expectBody) bodyOk = (await res.text()).includes(c.check.expectBody)
    const ok = statusOk && bodyOk
    return { ok, status: res.status, latencyMs, error: ok ? null : !statusOk ? `expected ${c.check.expectStatus}, got ${res.status}` : 'body did not contain the expected text', checkedAt: new Date().toISOString() }
  } catch (error) {
    return { ok: false, status: null, latencyMs: Date.now() - started, error: refusedCall(error)?.message ?? (error instanceof Error ? error.message : String(error)), checkedAt: new Date().toISOString() }
  }
}

/** Worst-of over every runner on every check of an entity. */
export function checkLevel(checks: { field: string; check: HealthCheck }[], results: CheckResult[]): { level: StatusLevel; reasons: string[] } {
  let level: StatusLevel = 'green'
  const reasons: string[] = []
  for (const c of checks) {
    for (const runner of c.check.runners) {
      const r = results.find((x) => x.field === c.field && x.runner === runner)
      if (!r) {
        if (level === 'green') level = 'grey'
        reasons.push(`${c.field}: no result from ${runner} yet`)
        continue
      }
      const healthy = c.check.expect === 'reachable' ? r.ok : !r.ok
      if (!healthy) {
        level = 'red'
        reasons.push(`${c.field} from ${runner}: ${c.check.expect === 'reachable' ? (r.error ?? 'failed') : 'reachable but should not be'}`)
      }
    }
  }
  return { level, reasons }
}
