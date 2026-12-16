import { mkdtempSync } from 'node:fs'
import { createServer, type ServerResponse, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ActionRun } from '../shared/model.ts'
import { HOLD_MS } from './actions.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let hook: Server
let hookUrl = ''
/** The webhook's answers it holds back until a test lets them go. */
const held: ServerResponse[] = []

const admin = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'local@example.org', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' }))
const json = async <T>(r: Response): Promise<T> => (await r.json()) as T
const carrier = async (id: string) => (await hub.db.query<{ carried_by: string | null }>('SELECT carried_by FROM action_runs WHERE id = $1', [id])).rows[0]!.carried_by

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  hook = createServer((req, res) => {
    req.resume()
    req.on('end', () => void held.push(res))
  })
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r))
  hookUrl = `http://127.0.0.1:${(hook.address() as { port: number }).port}`
  const saved = await admin('/v1/actions/slow_hook', { method: 'PUT', body: JSON.stringify({ title: 'Slow hook', inputs: {}, backend: { type: 'webhook', url: `${hookUrl}/go`, timeout: '10m' } }) })
  expect(saved.status, await saved.clone().text()).toBe(200)
})

afterAll(async () => {
  for (const res of held.splice(0)) res.end()
  hook.close()
  await hub.close()
})

describe('a run whose hub waits on its backend when the hub stops', () => {
  it('ends unknown at once, never left to be given up for silence, and the answer that comes later changes nothing', async () => {
    const asked = await json<ActionRun>(await admin('/v1/actions/slow_hook/run', { method: 'POST', body: JSON.stringify({ inputs: {} }) }))
    // The hook holds its answer past the hold, so the hub waits for it behind the run's answer, carrying the run itself.
    await new Promise((r) => setTimeout(r, HOLD_MS + 200))
    expect((await hub.actions.getRun(asked.id))!.state).toBe('running')
    expect(await carrier(asked.id)).toBe(hub.db.name)
    expect(await hub.actions.strays()).toBe(0)
    // The hub stops: no connection carries its name any more.
    await hub.db.query(`UPDATE action_runs SET carried_by = 'orrery-stopped' WHERE id = $1`, [asked.id])
    expect(await hub.actions.strays()).toBe(1)
    const run = (await hub.actions.getRun(asked.id))!
    expect(run.state).toBe('unknown')
    expect(run.log.at(-1)!.message).toContain('the hub carrying it stopped before it ended, while it waited for its backend to answer')
    // Here the hub was only taken for stopped: its answer lands later, and the run stays as it was settled.
    for (const res of held.splice(0)) res.writeHead(202).end()
    for (let i = 0; i < 50 && (await carrier(asked.id)); i++) await new Promise((r) => setTimeout(r, 20))
    await new Promise((r) => setTimeout(r, 100))
    expect((await hub.actions.getRun(asked.id))!.state).toBe('unknown')
    expect((await hub.db.query(`SELECT 1 FROM changes WHERE kind = 'action.finished' AND detail->>'run' = $1`, [asked.id])).rowCount).toBe(1)
  })
})
