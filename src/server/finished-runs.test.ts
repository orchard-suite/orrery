import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ActionRunsResponse } from '../shared/api.ts'
import type { ActionRun, ActionRunState } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
const as = (email: string, groups: string) => async (path: string, init?: RequestInit) => {
  await hub.visibility.ownershipSettled()
  return hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' })
}
const ops = as('ops@example.org', 'Admin')
const ada = as('ada@example.org', 'User')
const bob = as('bob@example.org', 'User')
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T

/** Two days ago, so every moment of the test's day is past in any zone. */
const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)
const at = (time: string) => `${day}T${time}:00.000Z`

/** Asks for a run and sets how and when it ended. */
async function ran(who: typeof ops, action: string, inputs: Record<string, unknown>, state: ActionRunState, ended: string): Promise<string> {
  const asked = await who(`/v1/actions/${action}/run`, { method: 'POST', body: JSON.stringify({ inputs }) })
  expect(asked.status).toBe(201)
  const { id } = await json<ActionRun>(asked)
  await hub.db.query(`UPDATE action_runs SET state = $2, created_at = $3::timestamptz - interval '3 hours', started_at = $3::timestamptz - interval '1 minute', finished_at = $3, log = '[{"at":"${ended}","text":"a line"}]' WHERE id = $1`, [id, state, ended])
  return id
}
const listed = async (who: typeof ops, q = '') => json<ActionRunsResponse>(await who(`/v1/action-runs?group=origin&order=ended&tz=UTC&state=succeeded,failed,unknown,cancelled${q}`))

const runs: Record<string, string> = {}
const plan = (items: unknown[]) => ({ items })

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  const save = async (id: string, def: unknown) => expect((await ops(`/v1/actions/${id}`, { method: 'PUT', body: JSON.stringify(def) })).status).toBe(200)
  await save('deploy', { title: 'Deploy', inputs: { place: { type: 'string', required: true }, commit: { type: 'string' } }, backend: { type: 'caller' }, access: { everyone: true } })
  await save('secret', { title: 'Secret', inputs: {}, backend: { type: 'caller' } })
  await save('build', { title: 'Build', inputs: { plan: { type: 'planned' } }, backend: { type: 'caller' }, access: { everyone: true } })
  runs.failed = await ran(ada, 'deploy', { place: 'web', commit: '56de5d46add8' }, 'failed', at('08:10'))
  runs.other = await ran(ada, 'deploy', { place: 'api', commit: '56de5d46add8' }, 'failed', at('08:20'))
  runs.fixed = await ran(bob, 'deploy', { place: 'web', commit: '2dc37de5c0fd' }, 'succeeded', at('09:05'))
  runs.hidden = await ran(ops, 'secret', {}, 'failed', at('09:06'))
  runs.stopped = await ran(ada, 'deploy', { place: 'web' }, 'cancelled', at('09:07'))
  runs.built = await ran(ada, 'build', { plan: plan([{ act: 'add', name: 'bucket' }]) }, 'succeeded', at('10:00'))
  runs.idle = await ran(ada, 'build', { plan: plan([]) }, 'succeeded', at('10:30'))
})

afterAll(async () => {
  await hub.close()
})

describe('the runs that ended', () => {
  it('come by when each ended, without a log, and name everyone who asked', async () => {
    const all = await listed(ops)
    expect(all.runs.map((r) => r.id)).toEqual([runs.idle, runs.built, runs.stopped, runs.hidden, runs.fixed, runs.other, runs.failed])
    expect(all.more).toBe(false)
    expect(all.runs.every((r) => r.log.length === 0)).toBe(true)
  })

  it('come an hour whole, however few are asked for', async () => {
    const one = await listed(ops, '&limit=1')
    expect(one.runs.map((r) => r.id)).toEqual([runs.idle, runs.built])
    expect(one.more).toBe(true)
    expect((await listed(ops, '&limit=3')).runs).toHaveLength(5)
  })

  it('count each day whole by hour, and leave out what was stopped', async () => {
    // One run is asked for, and the whole day is counted.
    expect((await listed(ops, '&limit=1')).days).toEqual([
      {
        day,
        hours: [
          { hour: 8, succeeded: 0, failed: 2, changed: 0 },
          { hour: 9, succeeded: 1, failed: 1, changed: 0 },
          { hour: 10, succeeded: 2, failed: 0, changed: 1 },
        ],
      },
    ])
    expect((await listed(bob, '&by=bob%40example.org')).days).toEqual([{ day, hours: [{ hour: 9, succeeded: 1, failed: 0, changed: 0 }] }])
  })

  it('list and count nothing of an action the reader may not see', async () => {
    const seen = await listed(ada)
    expect(seen.runs.map((r) => r.id)).not.toContain(runs.hidden)
    expect(seen.days![0]!.hours.find((h) => h.hour === 9)).toEqual({ hour: 9, succeeded: 1, failed: 0, changed: 0 })
  })

  it('keep only those that changed something when asked', async () => {
    expect((await listed(ops, '&changed=true')).runs.map((r) => r.id)).toEqual([runs.built])
  })

  it('say when the same work was asked for again and succeeded, and of nothing else', async () => {
    const all = await listed(ada)
    const of = (id: string | undefined) => all.runs.find((r) => r.id === id)!
    expect(of(runs.failed).workedLater).toEqual({ run: runs.fixed, at: at('09:05') })
    expect(of(runs.other).workedLater).toBeUndefined()
    expect(of(runs.stopped).workedLater).toBeUndefined()
  })

  it('leave the list a page one release back asks for as it was', async () => {
    const old = await json<ActionRunsResponse>(await ops('/v1/action-runs?group=origin&tz=UTC&state=succeeded'))
    expect(old.days).toBeUndefined()
    expect(old.runs[0]!.log.length).toBeGreaterThan(0)
  })
})
