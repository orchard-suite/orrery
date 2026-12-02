import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentsResponse, TokenIssued } from '../shared/api.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { allowedRedirect, redirectMatches } from './oauth.ts'

// ORY-2006: the hub is its own authorization server for /mcp, so an MCP client signs a person in through the
// browser with no key and nothing registered at the estate's identity provider.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const PUBLIC_URL = 'https://hub.example.com'
const MACHINE = 'https://hub-ingest.example.com'
const ADA = 'ada@example.com'
const REDIRECT = 'http://localhost:51234/callback'

let hub: Hub
const machine = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(`${MACHINE}${path}`, init, { surface: 'machine' }))
/** A request the login proxy lets through for Ada, in her browser. */
const browser = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(`${PUBLIC_URL}${path}`, { ...init, headers: { 'x-forwarded-email': ADA, 'x-forwarded-groups': 'User', ...init?.headers } }, { surface: 'session' }))
const form = (fields: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })
const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}
const tools = (token: string, header = 'authorization') =>
  machine('/mcp', { method: 'POST', headers: { [header]: header === 'authorization' ? `Bearer ${token}` : token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })

async function register(redirect = REDIRECT): Promise<string> {
  const res = await machine('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude Code (orrery)', redirect_uris: [redirect] }) })
  expect(res.status).toBe(201)
  return ((await res.json()) as { client_id: string }).client_id
}

/** Ada approves the client in her browser; the code comes back on the redirect. */
async function approve(client: string, challenge: string, redirect = REDIRECT): Promise<string> {
  const fields = { client_id: client, redirect_uri: redirect, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'st8' }
  const page = await browser(`/oauth/authorize?${new URLSearchParams(fields)}`)
  expect(page.status).toBe(200)
  const html = await page.text()
  expect(html).toContain('Connect Claude Code (orrery)?')
  expect(html).toContain(ADA)
  const answered = await browser('/oauth/authorize', { ...form({ ...fields, decision: 'allow' }), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: PUBLIC_URL } })
  expect(answered.status).toBe(303)
  const back = new URL(answered.headers.get('location')!)
  expect(`${back.origin}${back.pathname}`).toBe(redirect)
  expect(back.searchParams.get('state')).toBe('st8')
  return back.searchParams.get('code')!
}

async function exchange(client: string, code: string, verifier: string, redirect = REDIRECT) {
  const res = await machine('/oauth/token', form({ grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri: redirect }))
  return { status: res.status, body: (await res.json()) as { access_token: string; refresh_token: string; expires_in: number; error?: string } }
}

async function signIn() {
  const client = await register()
  const { verifier, challenge } = pkce()
  const code = await approve(client, challenge)
  const issued = await exchange(client, code, verifier)
  expect(issued.status).toBe(200)
  return { client, ...issued.body }
}

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL })
  hub = await createHub(config, 'test', { reset: true })
  expect((await browser('/v1/whoami')).status).toBe(200)
})

afterAll(async () => {
  await hub.close()
})

describe('finding the sign-in', () => {
  it('names the hub itself as the authorization server, and points to it when /mcp refuses a call', async () => {
    const resource = await (await machine('/.well-known/oauth-protected-resource/mcp')).json()
    expect(resource).toEqual({ resource: `${MACHINE}/mcp`, authorization_servers: [MACHINE], scopes_supported: ['mcp'], bearer_methods_supported: ['header'] })
    const meta = (await (await machine('/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>
    expect(meta).toMatchObject({ issuer: MACHINE, authorization_endpoint: `${PUBLIC_URL}/oauth/authorize`, token_endpoint: `${MACHINE}/oauth/token`, registration_endpoint: `${MACHINE}/oauth/register`, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] })
    const refused = await machine('/mcp', { method: 'POST' })
    expect(refused.status).toBe(401)
    expect(refused.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${MACHINE}/.well-known/oauth-protected-resource/mcp", scope="mcp"`)
    expect(((await refused.json()) as { help: string }).help).toMatch(/^Sign in: your agent opens this hub in your browser/)
  })

  it('serves each part only on its own port', async () => {
    expect((await browser('/.well-known/oauth-authorization-server')).status).toBe(404)
    expect((await browser('/oauth/token', form({}))).status).toBe(404)
    expect((await browser('/oauth/register', { method: 'POST' })).status).toBe(404)
    expect((await machine('/oauth/authorize')).status).toBe(404)
  })
})

describe('signing in through the browser', () => {
  it('gives an agent of the person a token that opens /mcp, listed under their agents', async () => {
    const { access_token, refresh_token, expires_in } = await signIn()
    expect(access_token).toMatch(/^orr_oat_/)
    expect(refresh_token).toMatch(/^orr_ort_/)
    expect(expires_in).toBe(3600)
    expect((await tools(access_token)).status).toBe(200)
    const mine = ((await (await browser('/v1/me/agents')).json()) as AgentsResponse).agents
    expect(mine.find((a) => a.via === 'oauth')).toMatchObject({ name: 'Claude Code (orrery)', host: null, label: 'Claude Code (orrery)' })
    const row = (await hub.db.query<{ actor: string; detail: Record<string, unknown> }>(`SELECT actor, detail FROM changes WHERE kind = 'agent.connected' ORDER BY id DESC LIMIT 1`)).rows[0]!
    expect(row.actor).toBe(ADA)
    expect(row.detail).toMatchObject({ via: 'oauth', agent: 'Claude Code (orrery)' })
  })

  it('opens /mcp alone', async () => {
    const { access_token } = await signIn()
    const api = await machine('/v1/whoami', { headers: { authorization: `Bearer ${access_token}` } })
    expect(api.status).toBe(401)
    expect(((await api.json()) as { error: string }).error).toMatch(/\/mcp alone/)
  })

  it('renews with a refresh token that works once, and a code that works once', async () => {
    const client = await register()
    const { verifier, challenge } = pkce()
    const code = await approve(client, challenge)
    const first = await exchange(client, code, verifier)
    expect(first.status).toBe(200)
    expect((await exchange(client, code, verifier)).body.error).toBe('invalid_grant')
    const renewed = await machine('/oauth/token', form({ grant_type: 'refresh_token', client_id: client, refresh_token: first.body.refresh_token }))
    expect(renewed.status).toBe(200)
    const next = (await renewed.json()) as { access_token: string; refresh_token: string }
    expect((await tools(first.body.access_token)).status).toBe(401)
    expect((await tools(next.access_token)).status).toBe(200)
    const again = await machine('/oauth/token', form({ grant_type: 'refresh_token', client_id: client, refresh_token: first.body.refresh_token }))
    expect(again.status).toBe(400)
  })

  it('refuses a code without the verifier its challenge was made from, or from another client', async () => {
    const client = await register()
    const { challenge } = pkce()
    const code = await approve(client, challenge)
    expect((await exchange(client, code, pkce().verifier)).body.error).toBe('invalid_grant')
    const other = await register()
    const second = pkce()
    const code2 = await approve(client, second.challenge)
    expect((await exchange(other, code2, second.verifier)).body.error).toBe('invalid_grant')
  })

  it('ends with its agent: disconnected, neither its token nor its refresh token works', async () => {
    const { client, access_token, refresh_token } = await signIn()
    const agent = ((await (await browser('/v1/me/agents')).json()) as AgentsResponse).agents.find((a) => a.client === client)!
    expect((await browser(`/v1/me/agents/${agent.id}`, { method: 'DELETE' })).status).toBeLessThan(300)
    expect((await tools(access_token)).status).toBe(401)
    expect((await machine('/oauth/token', form({ grant_type: 'refresh_token', client_id: client, refresh_token }))).status).toBe(400)
  })

  it('takes a loopback redirect on any port, as a desktop app listens on whichever is free', async () => {
    const client = await register()
    const { verifier, challenge } = pkce()
    const moved = 'http://localhost:60111/callback'
    const code = await approve(client, challenge, moved)
    expect((await exchange(client, code, verifier, moved)).status).toBe(200)
  })
})

describe('what the approval refuses', () => {
  it('never follows a redirect the client did not register, and refuses a request without PKCE', async () => {
    const client = await register()
    const elsewhere = await browser(`/oauth/authorize?${new URLSearchParams({ client_id: client, redirect_uri: 'https://evil.example.net/cb', response_type: 'code', code_challenge: 'x', code_challenge_method: 'S256' })}`)
    expect(elsewhere.status).toBe(400)
    expect(elsewhere.headers.get('location')).toBeNull()
    const plain = await browser(`/oauth/authorize?${new URLSearchParams({ client_id: client, redirect_uri: REDIRECT, response_type: 'code', code_challenge: 'x', code_challenge_method: 'plain' })}`)
    expect(new URL(plain.headers.get('location')!).searchParams.get('error')).toBe('invalid_request')
  })

  it('refuses an approval posted from another site', async () => {
    const client = await register()
    const posted = await browser('/oauth/authorize', { ...form({ client_id: client, redirect_uri: REDIRECT, response_type: 'code', code_challenge: 'x', code_challenge_method: 'S256', decision: 'allow' }), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example.net' } })
    expect(posted.status).toBe(403)
    expect(posted.headers.get('location')).toBeNull()
  })

  it('tells the app the person declined', async () => {
    const client = await register()
    const declined = await browser('/oauth/authorize', { ...form({ client_id: client, redirect_uri: REDIRECT, response_type: 'code', code_challenge: 'x', code_challenge_method: 'S256', state: 's', decision: 'deny' }), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: PUBLIC_URL } })
    expect(new URL(declined.headers.get('location')!).searchParams.get('error')).toBe('access_denied')
  })

  it('registers only https redirects, or http to this machine', async () => {
    expect(allowedRedirect('https://claude.ai/api/mcp/auth_callback')).toBe(true)
    expect(allowedRedirect('http://127.0.0.1:9000/cb')).toBe(true)
    expect(allowedRedirect('http://hub.example.com/cb')).toBe(false)
    expect(allowedRedirect('https://claude.ai/cb#frag')).toBe(false)
    expect(redirectMatches(['https://claude.ai/cb'], 'https://claude.ai/cb')).toBe(true)
    expect(redirectMatches(['https://claude.ai:443/cb'], 'https://claude.ai:8443/cb')).toBe(false)
    expect(redirectMatches(['http://localhost:1/callback'], 'http://localhost:2/other')).toBe(false)
    const bad = await machine('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://hub.example.com/cb'] }) })
    expect(bad.status).toBe(400)
  })
})

describe('a key beside the sign-in', () => {
  it('rides x-orrery-key and wins over whatever Authorization says', async () => {
    const made = await browser('/v1/me/tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'claude-code', host: 'laptop-1' }) })
    const key = ((await made.json()) as TokenIssued).token
    expect((await tools(key, 'x-orrery-key')).status).toBe(200)
    const both = await machine('/mcp', { method: 'POST', headers: { 'x-orrery-key': key, authorization: 'Bearer orr_not_a_key', 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
    expect(both.status).toBe(200)
    // An empty one is no key: the sign-in is asked for as with none.
    const empty = await machine('/mcp', { method: 'POST', headers: { 'x-orrery-key': '' } })
    expect(empty.status).toBe(401)
    expect(empty.headers.get('www-authenticate')).toContain('resource_metadata=')
  })
})

describe('a hub that asks nobody to sign in', () => {
  it('connects an agent of its one local admin', async () => {
    const local = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'none', PUBLIC_URL }), 'test')
    try {
      const at = (surface: 'session' | 'machine', path: string, init?: RequestInit) => Promise.resolve(local.app.request(`${surface === 'session' ? PUBLIC_URL : MACHINE}${path}`, init, { surface }))
      const made = await at('machine', '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude Code', redirect_uris: [REDIRECT] }) })
      const client = ((await made.json()) as { client_id: string }).client_id
      const { verifier, challenge } = pkce()
      const fields = { client_id: client, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256' }
      const answered = await at('session', '/oauth/authorize', { ...form({ ...fields, decision: 'allow' }), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: PUBLIC_URL } })
      const code = new URL(answered.headers.get('location')!).searchParams.get('code')!
      const issued = (await (await at('machine', '/oauth/token', form({ grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri: REDIRECT }))).json()) as { access_token: string }
      const listed = await at('machine', '/mcp', { method: 'POST', headers: { authorization: `Bearer ${issued.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
      expect(listed.status).toBe(200)
    } finally {
      await local.close()
    }
  })
})
