// The hub as the authorization server for its own /mcp (ORY-2006), so an MCP
// client signs a person in with no key and nothing registered at the
// estate's identity provider. A client registers itself (RFC 7591) as a
// public client. The person approves it once in the browser, on the session
// port, where the login proxy has already signed them in. The client trades
// the code and its PKCE verifier (S256) for an access token that lasts an
// hour and a refresh token that changes on every use and lapses after
// REFRESH_DAYS unused. Each grant signs in one agent of its person
// (ORY-2003): disconnecting the agent ends the grant, and the person's going
// ends the agent. Codes and tokens are kept only as hashes. The access token
// opens /mcp alone, read by `authenticate` in `auth.ts`.

import { createHash, randomBytes } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { actingAs, record } from './activity.ts'
import { agentLabel, createAgent, touchAgent, type AgentRow } from './agents.ts'
import type { AppEnv } from './auth.ts'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import type { Logger } from './log.ts'
import { recordRefusal } from './metrics.ts'
import type { Watch } from './watch.ts'

export const ACCESS_SECONDS = 3600
export const REFRESH_DAYS = 30
const CODE_SECONDS = 600
/** The one scope the hub grants: whatever the person may do through /mcp. */
export const MCP_SCOPE = 'mcp'
/** What the hub's access and refresh tokens start with: no other token of the hub's looks like either. */
export const ACCESS_PREFIX = 'orr_oat_'
const REFRESH_PREFIX = 'orr_ort_'
/** How many registrations and token calls one address makes in a minute, on one hub. */
const CALLS_A_MINUTE = 120
/** The most bytes a sign-in call holds: ten long redirects and a name fit well inside. */
const BODY_MAX = 64 * 1024

export interface OAuthClient {
  id: string
  name: string
  redirectUris: string[]
}

export type TokenResult = { ok: true; access: string; refresh: string; grant: string } | { ok: false; error: 'invalid_grant' | 'invalid_client'; why: string; spent?: true }

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')
const secret = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`
const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

/** A loopback address, where a desktop app listens for its redirect (RFC 8252). */
const loopback = (u: URL) => u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)

/** A redirect a client may register: https anywhere, or http to this machine. */
export function allowedRedirect(uri: string): boolean {
  const u = URL.canParse(uri) ? new URL(uri) : null
  return !!u && !u.hash && (u.protocol === 'https:' || loopback(u))
}

/**
 * Whether a redirect in a request is one the client registered. A loopback redirect may name any port (RFC 8252,
 * 7.3): a desktop app takes whichever port is free when it signs in.
 */
export function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true
  const g = URL.canParse(given) ? new URL(given) : null
  if (!g || !loopback(g)) return false
  return registered.some((r) => {
    const u = new URL(r)
    return loopback(u) && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search
  })
}

/** Where a client runs, as its redirect says; a desktop app on this machine says nothing of which machine. */
function hostOf(redirectUri: string): string | null {
  const u = new URL(redirectUri)
  return loopback(u) ? null : u.hostname
}

export class OAuth {
  private db: Db
  private log: Logger

  constructor(db: Db, log: Logger) {
    this.db = db
    this.log = log
  }

  async register(name: string, redirectUris: string[]): Promise<OAuthClient> {
    const id = `oac_${randomBytes(12).toString('hex')}`
    await this.db.query('INSERT INTO oauth_clients (id, name, redirect_uris) VALUES ($1, $2, $3)', [id, name, JSON.stringify(redirectUris)])
    this.log.info('oauth client registered', { client: id, name, redirects: redirectUris.length })
    return { id, name, redirectUris }
  }

  async client(id: string): Promise<OAuthClient | null> {
    const row = (await this.db.query<{ id: string; name: string; redirect_uris: string[] }>('SELECT id, name, redirect_uris FROM oauth_clients WHERE id = $1', [id])).rows[0]
    return row ? { id: row.id, name: row.name, redirectUris: row.redirect_uris } : null
  }

  /** A one-time code for a request the person approved, kept only as its hash. */
  /** `behalf` is what the agent keeps of the person's sign-in, sealed by delegate (`holdEach` in behalf.ts). */
  async issueCode(a: { clientId: string; owner: string; redirectUri: string; codeChallenge: string; behalf?: Record<string, string> }): Promise<string> {
    const code = secret('')
    await this.db.query(`INSERT INTO oauth_codes (hash, client_id, owner, redirect_uri, code_challenge, expires_at, behalf) VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7)`, [hash(code), a.clientId, a.owner, a.redirectUri, a.codeChallenge, CODE_SECONDS, JSON.stringify(a.behalf ?? {})])
    return code
  }

  /** The code grant: the code is spent once, by the client it was issued to, at the same redirect, with the verifier its challenge was made from. */
  async exchange(a: { code: string; clientId: string; redirectUri: string; verifier: string }): Promise<TokenResult> {
    const done = await this.db.tx(async (tx) => {
      const code = (await tx.query<{ client_id: string; owner: string; redirect_uri: string; code_challenge: string; behalf: Record<string, string>; live: boolean }>('DELETE FROM oauth_codes WHERE hash = $1 RETURNING client_id, owner, redirect_uri, code_challenge, behalf, expires_at > now() AS live', [hash(a.code)])).rows[0]
      if (!code?.live) return { ok: false, error: 'invalid_grant', why: 'the code is unknown, spent, or expired' } as const
      if (code.client_id !== a.clientId) return { ok: false, error: 'invalid_grant', why: 'the code was issued to another client' } as const
      if (code.redirect_uri !== a.redirectUri) return { ok: false, error: 'invalid_grant', why: 'redirect_uri differs from the one the code was asked with' } as const
      if (s256(a.verifier) !== code.code_challenge) return { ok: false, error: 'invalid_grant', why: 'code_verifier does not match the challenge' } as const
      const client = (await tx.query<{ name: string }>('SELECT name FROM oauth_clients WHERE id = $1', [a.clientId])).rows[0]
      if (!client) return { ok: false, error: 'invalid_client', why: 'the client is unknown' } as const
      const agent = await createAgent(tx, { owner: code.owner, name: client.name, client: a.clientId, host: hostOf(code.redirect_uri), via: 'oauth' })
      const grant = `ogr_${randomBytes(12).toString('hex')}`
      const access = secret(ACCESS_PREFIX)
      const refresh = secret(REFRESH_PREFIX)
      await tx.query(
        `INSERT INTO oauth_grants (id, client_id, owner, agent, access_hash, access_expires_at, refresh_hash, refresh_expires_at, last_used_at, behalf)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7, now() + make_interval(days => $8), now(), $9)`,
        [grant, a.clientId, code.owner, agent.id, hash(access), ACCESS_SECONDS, hash(refresh), REFRESH_DAYS, JSON.stringify(code.behalf)],
      )
      await actingAs({ kind: 'user', name: code.owner, agent: agentLabel(agent), agentId: agent.id }, () => record(tx, 'agent.connected', null, null, code.owner, { name: agent.name, client: a.clientId, via: 'oauth' }))
      this.log.info('agent connected', { agent: agent.id, owner: code.owner, client: a.clientId, via: 'oauth', grant })
      return { ok: true, access, refresh, grant } as const
    })
    return done
  }

  /**
   * The refresh grant: the refresh token is spent and a new one takes its place, so a stolen one works once at most.
   * One presented by another client ends its grant. A grant whose agent was disconnected is over.
   */
  async refresh(a: { refreshToken: string; clientId: string }): Promise<TokenResult> {
    const access = secret(ACCESS_PREFIX)
    const refresh = secret(REFRESH_PREFIX)
    const grant = (
      await this.db.query<{ id: string; client_id: string }>(
        `UPDATE oauth_grants g SET access_hash = $2, access_expires_at = now() + make_interval(secs => $3), refresh_hash = $4, spent_hash = g.refresh_hash, refresh_expires_at = now() + make_interval(days => $5), last_used_at = now()
         FROM agents a WHERE g.refresh_hash = $1 AND g.refresh_expires_at > now() AND a.id = g.agent AND a.revoked_at IS NULL
         RETURNING g.id, g.client_id`,
        [hash(a.refreshToken), hash(access), ACCESS_SECONDS, hash(refresh), REFRESH_DAYS],
      )
    ).rows[0]
    if (!grant) {
      const spent = (await this.db.query<{ id: string; owner: string }>('SELECT id, owner FROM oauth_grants WHERE spent_hash = $1', [hash(a.refreshToken)])).rows[0]
      if (spent) {
        // Its app sent it twice, or someone else holds a copy: refused either way, and counted, so many of them are seen.
        recordRefusal('refresh_reused')
        this.log.warn('oauth refresh token used again after it was spent', { grant: spent.id, owner: spent.owner, client: a.clientId })
      }
      return { ok: false, error: 'invalid_grant', why: 'the refresh token is unknown, spent, expired, or its agent was disconnected', ...(spent ? { spent: true } : {}) }
    }
    if (grant.client_id !== a.clientId) {
      await this.db.query('DELETE FROM oauth_grants WHERE id = $1', [grant.id])
      this.log.warn('oauth grant ended: its refresh token came from another client', { grant: grant.id, client: a.clientId })
      return { ok: false, error: 'invalid_grant', why: 'the refresh token was presented by another client; its grant is ended' }
    }
    return { ok: true, access, refresh, grant: grant.id }
  }

  /** The person and agent an access token signs in, while it is live and its agent is not disconnected. When the agent was last heard from is noted at most once a minute. */
  /** `behalf` is what the agent keeps of its person's sign-in, sealed by delegate. */
  async authenticate(token: string): Promise<{ owner: string; grant: string; agent: AgentRow; behalf: Record<string, string> } | null> {
    const row = (
      await this.db.query<AgentRow & { grant_id: string; grant_behalf: Record<string, string> }>(
        `SELECT a.*, g.id AS grant_id, g.behalf AS grant_behalf FROM oauth_grants g JOIN agents a ON a.id = g.agent
          WHERE g.access_hash = $1 AND g.access_expires_at > now() AND a.revoked_at IS NULL`,
        [hash(token)],
      )
    ).rows[0]
    if (!row) return null
    const { grant_id, grant_behalf, ...agent } = row
    await touchAgent(this.db, agent)
    return { owner: agent.owner, grant: grant_id, agent, behalf: grant_behalf }
  }

  /** Keeps the grant the issuer turned one of the agent's over to, for one delegate, while the hub's grant lasts. */
  async keepBehalf(grant: string, name: string, sealed: string): Promise<void> {
    await this.db.query(`UPDATE oauth_grants SET behalf = jsonb_set(behalf, ARRAY[$2::text], to_jsonb($3::text)) WHERE id = $1`, [grant, name, sealed])
  }

  /** Codes past their time, grants that lapsed or whose agent ended, and clients nobody signed in within a day. */
  async prune(): Promise<void> {
    const codes = await this.db.query('DELETE FROM oauth_codes WHERE expires_at < now()')
    const grants = await this.db.query(`DELETE FROM oauth_grants g WHERE g.refresh_expires_at < now() OR EXISTS (SELECT 1 FROM agents a WHERE a.id = g.agent AND a.revoked_at IS NOT NULL)`)
    const clients = await this.db.query(`DELETE FROM oauth_clients c WHERE c.created_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.id)`)
    if (codes.rowCount || grants.rowCount || clients.rowCount) this.log.info('oauth pruned', { codes: codes.rowCount, grants: grants.rowCount, clients: clients.rowCount })
  }
}

/** What the hub says of itself as an authorization server (RFC 8414). The person approves on the session port; an app calls the rest on the machine port. */
export function authorizationMetadata(issuer: string, publicUrl: string) {
  return {
    issuer,
    authorization_endpoint: `${publicUrl.replace(/\/$/, '')}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [MCP_SCOPE],
  }
}

const Registration = z.object({
  client_name: z.string().trim().min(1).max(100).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
})

/** What an authorization request carries, from the query (GET) or the approval form (POST). */
interface AuthRequest {
  clientId: string
  redirectUri: string
  responseType: string
  codeChallenge: string
  codeChallengeMethod: string
  state: string
}

function readRequest(get: (k: string) => string | undefined): AuthRequest {
  return {
    clientId: get('client_id') ?? '',
    redirectUri: get('redirect_uri') ?? '',
    responseType: get('response_type') ?? '',
    codeChallenge: get('code_challenge') ?? '',
    codeChallengeMethod: get('code_challenge_method') ?? '',
    state: get('state') ?? '',
  }
}

/** The client's redirect with the answer on it, and the state it sent. */
function back(r: AuthRequest, params: Record<string, string>): string {
  const u = new URL(r.redirectUri)
  for (const [k, v] of Object.entries({ ...params, ...(r.state ? { state: r.state } : {}) })) u.searchParams.set(k, v)
  return u.toString()
}

/** A fixed window of calls a minute, by address, on this hub. An address the proxy did not say is not held. */
function limiter(perMinute: number) {
  const calls = new Map<string, number>()
  let window = 0
  return (address: string | undefined): boolean => {
    const now = Math.floor(Date.now() / 60_000)
    if (now !== window) {
      calls.clear()
      window = now
    }
    if (!address) return true
    const n = (calls.get(address) ?? 0) + 1
    calls.set(address, n)
    return n <= perMinute
  }
}

const notFound = { error: 'Not found' }

/** A page the person reads in the browser: the approval, or why a link does not work. Nothing on it loads from anywhere. */
const PAGE_HEADERS = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  'x-frame-options': 'DENY',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
}

/**
 * The routes: the metadata, registration, and the token endpoint on the machine port, where an app calls with no
 * session; the approval on the session port, behind the login proxy, as the person `auth` names.
 */
/**
 * `keep` is what the agent keeps of the approving person's own sign-in: the
 * issuer's grant for each delegate, from this request (`holdEach` in
 * behalf.ts), sealed. Left out, the agent keeps none.
 */
export function oauthRoutes(app: Hono<AppEnv>, deps: { oauth: OAuth; config: Config; watch: Watch; origin: (c: Context<AppEnv>) => string; log: Logger; keep?: (person: string) => Promise<{ held: Record<string, string>; missed: Record<string, string> }>; delegates?: string[] }): void {
  const { oauth, config, log } = deps
  // Nobody has signed in yet: a call takes no more of the hub than a sign-in needs.
  const small = bodyLimit({ maxSize: BODY_MAX, onError: (c) => c.json({ error: 'invalid_request', error_description: `A sign-in call holds at most ${BODY_MAX} bytes` }, 413) })
  const publicUrl = config.PUBLIC_URL.replace(/\/$/, '')
  const allowed = limiter(CALLS_A_MINUTE)
  const held = (c: Context<AppEnv>) => {
    if (allowed(c.get('address'))) return null
    log.warn('oauth call refused: too many from one address', { path: c.req.path })
    return c.json({ error: 'slow_down', error_description: 'Too many sign-in calls from this address; try again in a minute' }, 429, { 'retry-after': '60' })
  }
  const tokenError = (c: Context<AppEnv>, error: string, description: string, status: 400 | 401 = 400) => c.json({ error, error_description: description }, status, { 'cache-control': 'no-store' })

  for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/*']) {
    app.get(path, (c) => (c.env.surface === 'machine' ? c.json(authorizationMetadata(deps.origin(c), publicUrl)) : c.json(notFound, 404)))
  }

  app.post('/oauth/register', small, async (c) => {
    if (c.env.surface !== 'machine') return c.json(notFound, 404)
    const refused = held(c)
    if (refused) return refused
    const parsed = Registration.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) return c.json({ error: 'invalid_client_metadata', error_description: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400)
    const bad = parsed.data.redirect_uris.find((u) => !allowedRedirect(u))
    if (bad) return c.json({ error: 'invalid_redirect_uri', error_description: `A redirect URI is https, or http to this machine: ${bad}` }, 400)
    const client = await oauth.register(parsed.data.client_name ?? 'An agent', parsed.data.redirect_uris)
    return c.json({ client_id: client.id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: client.name, redirect_uris: client.redirectUris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, 201)
  })

  app.post('/oauth/token', small, async (c) => {
    if (c.env.surface !== 'machine') return c.json(notFound, 404)
    const refused = held(c)
    if (refused) return refused
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
    const field = (k: string) => (typeof form[k] === 'string' ? form[k] : '')
    const clientId = field('client_id')
    const grantType = field('grant_type')
    if (!clientId) return tokenError(c, 'invalid_client', 'client_id is required', 401)
    let result: TokenResult
    if (grantType === 'authorization_code') {
      if (!field('code') || !field('code_verifier') || !field('redirect_uri')) return tokenError(c, 'invalid_request', 'code, code_verifier, and redirect_uri are required')
      result = await oauth.exchange({ code: field('code'), clientId, redirectUri: field('redirect_uri'), verifier: field('code_verifier') })
    } else if (grantType === 'refresh_token') {
      if (!field('refresh_token')) return tokenError(c, 'invalid_request', 'refresh_token is required')
      result = await oauth.refresh({ refreshToken: field('refresh_token'), clientId })
    } else return tokenError(c, 'unsupported_grant_type', 'The hub takes authorization_code and refresh_token')
    if (!result.ok) {
      log.warn('oauth token refused', { client: clientId, grantType, why: result.why, address: c.get('address') })
      if (result.error === 'invalid_grant' && !result.spent) deps.watch.unknownKey(field('code') || field('refresh_token'), c.get('address'))
      return tokenError(c, result.error, result.why, result.error === 'invalid_client' ? 401 : 400)
    }
    log.info('oauth token issued', { client: clientId, grantType, grant: result.grant })
    return c.json({ access_token: result.access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: result.refresh, scope: MCP_SCOPE }, 200, { 'cache-control': 'no-store', pragma: 'no-cache' })
  })

  // The approval is the person's, in their browser: the session port, behind the login proxy, and never a token's.
  const person = (c: Context<AppEnv>): string | null => {
    const id = c.get('identity')
    return id?.kind === 'user' && !id.token && !id.agent ? id.name : null
  }
  /** The client and its redirect, checked before anything goes back to the redirect: a bad one is shown here, never followed. */
  const checked = async (c: Context<AppEnv>, r: AuthRequest): Promise<{ client: OAuthClient } | { page: Response }> => {
    const client = r.clientId ? await oauth.client(r.clientId) : null
    if (client && redirectMatches(client.redirectUris, r.redirectUri)) return { client }
    log.warn('oauth approval refused', { reason: client ? 'redirect not registered' : 'client unknown', client: r.clientId })
    return { page: c.html(messagePage('This link does not work', 'The app that sent you here is not registered with this hub, or sent you from an address it did not register. Start again from the app.'), 400, PAGE_HEADERS) }
  }
  const malformed = (r: AuthRequest) => (r.responseType !== 'code' ? 'unsupported_response_type' : !r.codeChallenge || r.codeChallengeMethod !== 'S256' ? 'invalid_request' : null)

  app.get('/oauth/authorize', async (c) => {
    if (c.env.surface !== 'session') return c.json(notFound, 404)
    const r = readRequest((k) => c.req.query(k))
    const ok = await checked(c, r)
    if ('page' in ok) return ok.page
    const bad = malformed(r)
    if (bad) return c.redirect(back(r, { error: bad, ...(bad === 'invalid_request' ? { error_description: 'PKCE with S256 is required' } : {}) }))
    const who = person(c)
    if (!who) return c.html(messagePage('Approve from your browser', 'Only a person signed in to this hub in the browser approves an app.'), 403, PAGE_HEADERS)
    return c.html(approvalPage(ok.client.name, new URL(r.redirectUri).host, who, r, deps.keep ? (deps.delegates ?? []) : []), 200, PAGE_HEADERS)
  })

  app.post('/oauth/authorize', async (c) => {
    if (c.env.surface !== 'session') return c.json(notFound, 404)
    // A form another site posts here carries the person's session; only this page's own may approve.
    const from = c.req.header('origin')
    if (from !== new URL(publicUrl).origin && c.req.header('sec-fetch-site') !== 'same-origin') {
      log.warn('oauth approval refused: posted from another site', { origin: from ?? null })
      return c.html(messagePage('This link does not work', 'The approval came from another site. Start again from the app.'), 403, PAGE_HEADERS)
    }
    const who = person(c)
    if (!who) return c.html(messagePage('Approve from your browser', 'Only a person signed in to this hub in the browser approves an app.'), 403, PAGE_HEADERS)
    const form = await c.req.parseBody()
    const r = readRequest((k) => (typeof form[k] === 'string' ? form[k] : undefined))
    const ok = await checked(c, r)
    if ('page' in ok) return ok.page
    const bad = malformed(r)
    if (bad) return c.redirect(back(r, { error: bad }), 303)
    if (form.decision !== 'allow') {
      log.info('oauth approval declined', { client: r.clientId, owner: who })
      return c.redirect(back(r, { error: 'access_denied' }), 303)
    }
    // The approval is the person's own signed-in request: what the agent keeps of their sign-in is taken from it, here alone.
    const kept = deps.keep ? await deps.keep(who) : { held: {}, missed: {} }
    if (Object.keys(kept.missed).length) log.warn('agent keeps no sign-in of its person for some delegates: an on-behalf run it asks there is refused until it is connected again', { client: r.clientId, owner: who, missed: kept.missed })
    const code = await oauth.issueCode({ clientId: r.clientId, owner: who, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge, behalf: kept.held })
    log.info('oauth approval given', { client: r.clientId, owner: who, keeps: Object.keys(kept.held) })
    return c.redirect(back(r, { code }), 303)
  })
}

const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

/** The page's look: the hub's own colours, light or dark as the browser prefers, and a focus ring on everything Tab reaches. */
const STYLE = `
:root{color-scheme:light dark;--bg:#f7f7f5;--card:#ffffff;--ink:#16181d;--muted:#4b5160;--edge:#c9ccd3;--accent:#2f5bd3;--on-accent:#ffffff}
@media (prefers-color-scheme:dark){:root{--bg:#0e1014;--card:#171a21;--ink:#eceef2;--muted:#a9afbc;--edge:#3a404d;--accent:#7c9cff;--on-accent:#0e1014}}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--edge);border-radius:12px;padding:28px}
h1{font-size:20px;margin:0 0 12px}p{margin:0 0 12px;color:var(--muted)}strong{color:var(--ink)}
.row{display:flex;gap:12px;margin-top:20px}button{flex:1;font:inherit;font-weight:600;padding:10px 14px;border-radius:8px;border:1px solid var(--edge);background:transparent;color:var(--ink);cursor:pointer}
button.allow{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}button:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
`

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Orrery</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`

function messagePage(title: string, text: string): string {
  return page(title, `<h1>${escape(title)}</h1><p>${escape(text)}</p>`)
}

/** `delegates` are the APIs the agent may then call as the person, from this approval: said on the page, so they know. */
function approvalPage(client: string, host: string, who: string, r: AuthRequest, delegates: string[]): string {
  const fields = { client_id: r.clientId, redirect_uri: r.redirectUri, response_type: r.responseType, code_challenge: r.codeChallenge, code_challenge_method: r.codeChallengeMethod, state: r.state }
  const hidden = Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`)
    .join('')
  return page(
    'Connect an agent',
    `<h1>Connect ${escape(client)}?</h1>
<p><strong>${escape(client)}</strong> asks to act for you on this hub, as <strong>${escape(who)}</strong>. It sees and does what you may, and nothing more.</p>
${delegates.length ? `<p>An action it runs that calls ${delegates.map((d) => `<strong>${escape(d)}</strong>`).join(', ')} calls it as you, from this approval.</p>\n` : ''}<p>It goes on until you disconnect it: open the menu under your name, then Your agents. After you answer, the browser goes back to <strong>${escape(host)}</strong>.</p>
<form method="post" action="/oauth/authorize">${hidden}<div class="row"><button type="submit" name="decision" value="deny">Cancel</button><button type="submit" name="decision" value="allow" class="allow">Connect</button></div></form>`,
  )
}
