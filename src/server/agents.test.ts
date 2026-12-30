import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentsResponse, TokenIssued } from '../shared/api.ts'
import type { ActionRun, Change } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { idTokenVerifier } from './signin.ts'

// ORY-2003: an agent is its own principal acting for one person, as in Vantage. Its key or its sign-in through the
// issuer names it, every row and run names it beside its person, the person lists and disconnects it, and it never
// runs what only a person runs.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const ISSUER = 'https://login.example.com/tenant/v2.0'
const AUDIENCE = 'orrery-login-proxy'
const SCOPE = 'access_as_user'
const ADA = 'ada@example.com'

const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
const body = (v: unknown) => ({ body: JSON.stringify(v) })

let hub: Hub
let sign: (claims: Record<string, unknown>, issuedAt?: number) => Promise<string>
const session = (path: string, init?: RequestInit) => sign({ email: ADA, roles: ['User'] }).then((id) => hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${id}`, ...init?.headers } }, { surface: 'session' }))
const machine = (token: string) => (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...init?.headers } }, { surface: 'machine' }))
/** A token the issuer signed for an app to call the hub as Ada: an MCP client signed in through the issuer. */
const appToken = (issuedAt?: number) => sign({ email: ADA, roles: ['User'], scp: SCOPE, azp: 'claude-code-client', app_displayname: 'Claude Code' }, issuedAt)
/** What `who_am_i` says on the agent door. */
const whoAmI = async (token: string) => {
  const res = await machine(token)('/mcp', { method: 'POST', ...body({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'who_am_i', arguments: {} } }) })
  if (res.status !== 200) return { status: res.status }
  const sent = await res.text()
  const line = sent.split('\n').find((l) => l.startsWith('data:'))
  const rpc = JSON.parse(line ? line.slice(5) : sent) as { result: { content: { text: string }[] } }
  return { status: 200, ...(JSON.parse(rpc.result.content[0]!.text) as Record<string, unknown>) }
}
const agents = async () => (await json<AgentsResponse>(await session('/v1/me/agents'))).agents
const changes = async (kind: string) => (await hub.db.query<Pick<Change, 'actor' | 'detail'>>('SELECT actor, detail FROM changes WHERE kind = $1 ORDER BY id', [kind])).rows

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
  sign = (claims, issuedAt) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt(issuedAt).setJti(randomUUID()).setExpirationTime('5m').sign(privateKey)
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', AUTH_ISSUER: ISSUER, AUTH_AUDIENCE: AUDIENCE, AUTH_API_SCOPE: SCOPE })
  hub = await createHub(config, 'test', { reset: true, idTokens: idTokenVerifier(ISSUER, AUDIENCE, createLocalJWKSet({ keys: [jwk] }), SCOPE) })
  expect((await session('/v1/whoami')).status).toBe(200)
  await hub.actions.save({ id: 'restart', title: 'Restart', backend: { type: 'caller' }, inputs: {}, access: { everyone: true } }, { kind: 'ui' }, true)
  await hub.actions.save({ id: 'grant_admin', title: 'Grant admin', backend: { type: 'caller' }, inputs: {}, people: true, access: { everyone: true } }, { kind: 'ui' }, true)
})

afterAll(async () => {
  await hub.close()
})

describe('an agent with a key', () => {
  let key: TokenIssued
  beforeAll(async () => {
    const made = await session('/v1/me/tokens', { method: 'POST', ...body({ name: 'claude-code', host: 'laptop-1' }) })
    expect(made.status).toBe(201)
    key = await json<TokenIssued>(made)
  })

  it('is its own agent, read as Vantage reads one: its name on its machine, for its person', async () => {
    expect(key.agent).toMatch(/^agt_/)
    const me = await whoAmI(key.token)
    expect(me).toMatchObject({ address: ADA, agent: 'claude-code on laptop-1' })
    const whoami = await json<{ identity: { agent?: string; agentId?: string } }>(await machine(key.token)('/v1/whoami'))
    expect(whoami.identity).toMatchObject({ agent: 'claude-code on laptop-1', agentId: key.agent })
  })

  it('names itself and its person on the run it asks and the row it writes', async () => {
    const asked = await machine(key.token)('/v1/actions/restart/run', { method: 'POST', ...body({ inputs: {} }) })
    expect(asked.status, await asked.clone().text()).toBe(201)
    const run = await json<ActionRun>(asked)
    expect(run).toMatchObject({ by: ADA, agent: 'claude-code on laptop-1' })
    const row = (await changes('action.requested')).find((c) => (c.detail as { run?: string }).run === run.id)!
    expect(row.actor).toBe(ADA)
    expect(row.detail).toMatchObject({ agent: 'claude-code on laptop-1', agentId: key.agent })
  })

  it('is listed for its person with its key', async () => {
    const mine = (await agents()).find((a) => a.id === key.agent)
    expect(mine).toMatchObject({ name: 'claude-code', host: 'laptop-1', label: 'claude-code on laptop-1', via: 'key', keys: [{ id: key.id, name: 'claude-code' }] })
  })

  it('never runs what only a person runs, and is not offered it', async () => {
    const refused = await machine(key.token)('/v1/actions/grant_admin/run', { method: 'POST', ...body({ inputs: {} }) })
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain('reserved for people')
    const offered = await json<{ actions: { id: string; canRun: boolean }[] }>(await machine(key.token)('/v1/actions'))
    expect(offered.actions.find((a) => a.id === 'grant_admin')?.canRun ?? false).toBe(false)
    const own = await session('/v1/actions/grant_admin/run', { method: 'POST', ...body({ inputs: {} }) })
    expect(own.status, await own.clone().text()).toBe(201)
  })

  it('is refused an action that decides, though it does not say so', async () => {
    await hub.actions.save({ id: 'approve_it', title: 'Approve it', backend: { type: 'decide', verdict: 'approve' }, inputs: {}, access: { everyone: true } }, { kind: 'ui' }, true)
    const refused = await machine(key.token)('/v1/actions/approve_it/run', { method: 'POST', ...body({ inputs: {} }) })
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain('reserved for people')
  })

  it('is disconnected by its person: its key stops at once and it leaves the list', async () => {
    const agentKey = await json<TokenIssued>(await session('/v1/me/tokens', { method: 'POST', ...body({ name: 'scratch' }) }))
    expect((await machine(agentKey.token)('/v1/whoami')).status).toBe(200)
    const gone = await session(`/v1/me/agents/${agentKey.agent}`, { method: 'DELETE' })
    expect(gone.status).toBe(200)
    expect((await machine(agentKey.token)('/v1/whoami')).status).toBe(401)
    expect((await agents()).some((a) => a.id === agentKey.agent)).toBe(false)
    expect((await changes('agent.disconnected')).some((c) => (c.detail as { disconnected?: string }).disconnected === agentKey.agent)).toBe(true)
  })

  it('cannot disconnect an agent itself', async () => {
    const res = await machine(key.token)(`/v1/me/agents/${key.agent}`, { method: 'DELETE' })
    expect(res.status).toBe(403)
  })
})

describe('an agent signed in through the issuer', () => {
  it('is the agent of its person and its client at the agent door, and the person through an app on the API', async () => {
    const token = await appToken()
    expect(await whoAmI(token)).toMatchObject({ address: ADA, agent: 'Claude Code' })
    const api = await json<{ identity: { agent?: string } }>(await machine(token)('/v1/whoami'))
    expect(api.identity.agent).toBeUndefined()
    const listed = (await agents()).filter((a) => a.via === 'issuer')
    expect(listed).toMatchObject([{ name: 'Claude Code', client: 'claude-code-client', via: 'issuer', keys: [] }])
    expect((await changes('agent.connected')).some((c) => c.actor === ADA && (c.detail as { agentId?: string; agent?: string }).agentId === listed[0]!.id && (c.detail as { agent?: string }).agent === 'Claude Code')).toBe(true)
    // A second call is the same agent.
    expect(await whoAmI(await appToken())).toMatchObject({ agent: 'Claude Code' })
    expect((await agents()).filter((a) => a.via === 'issuer')).toHaveLength(1)
  })

  it('is ended by a disconnect: what the issuer signed before is refused, and a new sign-in is a new agent', async () => {
    const before = await appToken(Math.floor(Date.now() / 1000) - 5)
    const [agent] = (await agents()).filter((a) => a.via === 'issuer')
    expect((await session(`/v1/me/agents/${agent!.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await whoAmI(before)).status).toBe(401)
    const after = await appToken(Math.floor(Date.now() / 1000) + 5)
    expect(await whoAmI(after)).toMatchObject({ agent: 'Claude Code' })
    const now = (await agents()).filter((a) => a.via === 'issuer')
    expect(now).toHaveLength(1)
    expect(now[0]!.id).not.toBe(agent!.id)
  })
})

describe('an agent that only says its name', () => {
  const NAMED = { 'x-orrery-agent': 'Claude Code on laptop-1' }
  const ask = (door: typeof session, action: string, headers: Record<string, string> = {}) => door(`/v1/actions/${action}/run`, { method: 'POST', headers, ...body({ inputs: {} }) })
  const run = async (res: Response) => {
    expect(res.status, await res.clone().text()).toBe(201)
    return json<ActionRun>(res)
  }

  beforeAll(async () => {
    // Ada and Grace may each approve, so what waits has someone to decide it whoever asked.
    const admin = { admin: true, permissions: [] }
    await hub.access.saveRole('lead', { title: 'Lead', permissions: ['actions.approve'] }, admin)
    await hub.access.setRoles(ADA, ['lead'], admin)
    await hub.access.addUser('grace@example.com', ['lead'], admin)
    await hub.actions.save({ id: 'ship', title: 'Ship', backend: { type: 'caller' }, inputs: {}, approval: true, selfApproval: false, access: { everyone: true } }, { kind: 'ui' }, true)
  })

  it('is on the run its person\'s own sign-in asks, and on the row it writes', async () => {
    const asked = await run(await ask(machine(await appToken()), 'restart', NAMED))
    expect(asked).toMatchObject({ by: ADA, agent: 'Claude Code on laptop-1', agentNamed: true, byHand: false })
    const row = (await changes('action.requested')).find((c) => (c.detail as { run?: string }).run === asked.id)!
    expect(row).toMatchObject({ actor: ADA, detail: { agent: 'Claude Code on laptop-1' } })
  })

  it('never takes the place of the agent a key is made for', async () => {
    const key = await json<TokenIssued>(await session('/v1/me/tokens', { method: 'POST', ...body({ name: 'codex', host: 'laptop-1' }) }))
    const asked = await run(await ask(machine(key.token), 'restart', NAMED))
    expect(asked).toMatchObject({ by: ADA, agent: 'codex on laptop-1' })
    expect(asked.agentNamed ?? false).toBe(false)
  })

  it('is not read in the browser: what a person asks there is asked by hand', async () => {
    const asked = await run(await ask(session, 'restart', NAMED))
    expect(asked).toMatchObject({ by: ADA, byHand: true })
    expect(asked.agent ?? null).toBeNull()
  })

  it('is not by hand and names nobody when nothing said so', async () => {
    const asked = await run(await ask(machine(await appToken()), 'restart'))
    expect(asked).toMatchObject({ by: ADA, byHand: false })
    expect(asked.agent ?? null).toBeNull()
  })

  it('decides nothing, and runs nothing kept for people', async () => {
    expect((await ask(machine(await appToken()), 'grant_admin', NAMED)).status).toBe(403)
    const waits = await run(await ask(session, 'ship'))
    const yes = await machine(await appToken())(`/v1/action-runs/${waits.id}/approve`, { method: 'POST', headers: NAMED, ...body({}) })
    expect(yes.status).toBe(403)
  })

  it('opens no approval its person did not have: they still never decide a run whose action keeps the asker out', async () => {
    const own = async (id: string) => session(`/v1/action-runs/${id}/approve`, { method: 'POST', ...body({}) })
    const said = await run(await ask(machine(await appToken()), 'ship', NAMED))
    const refused = await own(said.id)
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain('someone other than the person who asked')
    // The agent the hub knows is another asker than its person, so there they decide it.
    const key = await json<TokenIssued>(await session('/v1/me/tokens', { method: 'POST', ...body({ name: 'known' }) }))
    expect((await own((await run(await ask(machine(key.token), 'ship'))).id)).status).toBe(200)
  })

  it('goes beside the machine whose token carries its work, and the person it is for', async () => {
    await hub.access.saveRole('gate', { title: 'Gate', permissions: ['actions.ask', 'actions.list'] }, { admin: true, permissions: [] })
    const gate = machine((await hub.sources.issueToken('access', 'gate', { role: 'gate' })).token)
    await hub.actions.save({ id: 'go_live', title: 'Go live', backend: { type: 'caller' }, inputs: {}, approval: true, selfApproval: false, access: { grants: [{ values: ['gate'] }] } }, { kind: 'ui' }, true)
    const asked = await run(await gate('/v1/actions/go_live/run', { method: 'POST', headers: NAMED, ...body({ inputs: {}, requestedFor: ADA, requesterDecides: true }) }))
    expect(asked).toMatchObject({ by: 'gate', requestedFor: ADA, agent: 'Claude Code on laptop-1', agentNamed: true, byHand: false, state: 'awaiting' })
    const yes = await session(`/v1/action-runs/${asked.id}/approve`, { method: 'POST', ...body({}) })
    expect(yes.status, await yes.clone().text()).toBe(200)
  })
})
