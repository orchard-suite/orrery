import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MyApprovals } from '../shared/api.ts'
import { EVENT_STREAM, framesOf, type Frame } from '../shared/held.ts'
import type { ActionRun } from '../shared/model.ts'
import { Behalf, BehalfError, askingAs, parseDelegates } from './behalf.ts'
import { loadConfig } from './config.ts'
import { HOLD_MS } from './actions.ts'
import { KEEPALIVE_MS } from './held.ts'
import { createHub, type Hub } from './hub.ts'
import { createLogger } from './log.ts'
import { SecretBox } from './secrets.ts'
import { idTokenVerifier } from './signin.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const ISSUER = 'https://login.example.com/tenant/v2.0'
const AUDIENCE = 'orrery-login-proxy'
const SCOPE = 'access_as_user'

let hub: Hub
let issuer: Server
let api: Server
let apiUrl: string
let sign: (claims: Record<string, unknown>) => Promise<string>
/** Signs as the issuer does for its own APIs: a token for the hub's audience that no key the issuer publishes verifies. */
let signLapsed: (claims: Record<string, unknown>) => Promise<string>
/** What the issuer was asked, and what the API was called with. */
const grants: URLSearchParams[] = []
const calls: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[] = []
let apiAnswer = 200
/** What the API answers a success with, in place of its own word. */
let apiBody: string | null = null
/** A token the hub made for dev, as an agent holds one. */
let agentKey: string
let issuerRefuses = false
/** The issuer as it is once the approval's own access token has ended: it trades no assertion, and redeems only a grant it issued. */
let assertionsEnded = false
/** The issuer hands out access tokens that end at once, so none is kept for a later run. */
let shortLived = false
/** The issuer gives no grant that lasts. */
let noRefresh = false
/** While set, the API answers nothing until it resolves. */
let apiGate: Promise<void> | null = null
/** While set, answers in the API's place, on the connection itself. */
let apiAnswers: ((res: ServerResponse) => void) | null = null
const kept: Record<string, string | undefined> = {}

const listen = (server: Server) => new Promise<string>((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`)))
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const id = (email: string, roles = ['User']) => sign({ email, roles })
const access = (email: string, roles = ['User']) => sign({ email, roles, scp: SCOPE })
/** A signed-in request: the ID token, and the person's access token for the hub when the login proxy passes one. */
const session = async (email: string, path: string, init: RequestInit = {}, opts: { roles?: string[]; accessFor?: string | null; lapsed?: boolean } = {}) => {
  const theirs: Record<string, string> = opts.accessFor === null ? {} : { 'x-forwarded-access-token': opts.lapsed ? await signLapsed({ email, roles: opts.roles ?? ['User'], scp: SCOPE }) : await access(opts.accessFor ?? email, opts.roles) }
  return hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${await id(email, opts.roles)}`, ...theirs } }, { surface: 'session' })
}
const admin = (path: string, init?: RequestInit) => session('admin@example.org', path, init, { roles: ['Admin'] })
const unlock = (backend: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  title: 'Unlock an account',
  description: 'Unlocks a locked account.',
  blueprint: 'account',
  inputs: {},
  access: { everyone: true },
  backend: { type: 'webhook', url: `${apiUrl}/users/{{ entity.key }}/unlock`, onBehalf: 'ops', finish: 'answer', body: {}, ...backend },
  ...extra,
})
const run = async (res: Response): Promise<ActionRun> => (await res.json()) as ActionRun

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt().setJti(randomUUID()).setExpirationTime('5m').sign(privateKey)
  const elsewhere = await generateKeyPair('RS256')
  signLapsed = (claims) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1', nonce: 'graph' }).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt().setJti(randomUUID()).setExpirationTime('5m').sign(elsewhere.privateKey)
  issuer = createServer((req, res) => {
    let text = ''
    req.on('data', (chunk: Buffer) => (text += chunk.toString()))
    req.on('end', () => {
      const asked = new URLSearchParams(text)
      grants.push(asked)
      const refreshing = asked.get('grant_type') === 'refresh_token'
      const who = refreshing ? (asked.get('refresh_token') ?? '').replace(/^refresh-\d+-/, '') : asked.get('assertion') ? assertionOf(asked) : ''
      const refused = issuerRefuses ? 'AADSTS65001: The user has not consented.\nTrace ID: 1' : !refreshing && assertionsEnded ? 'AADSTS500133: Assertion is not within its valid time range.\nTrace ID: 2' : refreshing && !who ? 'AADSTS9002313: Invalid request.' : null
      const scope = asked.get('scope') ?? ''
      const lasting = !noRefresh && (refreshing || scope.split(' ').includes('offline_access'))
      res.writeHead(refused ? 400 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(refused ? { error: 'invalid_grant', error_description: refused } : { access_token: `for-${scope.replace(/ offline_access$/, '')}`, expires_in: shortLived ? 60 : 3600, ...(lasting ? { refresh_token: `refresh-${grants.length}-${who}` } : {}) }))
    })
  })
  api = createServer((req, res) => {
    let text = ''
    req.on('data', (chunk: Buffer) => (text += chunk.toString()))
    req.on('end', () => {
      calls.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: text })
      if (apiAnswers) return apiAnswers(res)
      void (apiGate ?? Promise.resolve()).then(() => res.writeHead(apiAnswer).end(apiAnswer >= 400 ? '{"userRoles":"Support"}' : (apiBody ?? '{"unlocked":true}')))
    })
  })
  const issuerUrl = await listen(issuer)
  apiUrl = await listen(api)
  const dir = mkdtempSync(join(tmpdir(), 'orrery-'))
  writeFileSync(join(dir, 'token'), 'the-pods-projected-token\n')
  for (const [k, v] of Object.entries({ AZURE_TENANT_ID: 'tenant', AZURE_CLIENT_ID: 'hub-app', AZURE_FEDERATED_TOKEN_FILE: join(dir, 'token'), AZURE_AUTHORITY_HOST: issuerUrl })) {
    kept[k] = process.env[k]
    process.env[k] = v
  }
  const config = loadConfig({ DATABASE_URL, DATA_DIR: dir, AUTH_MODE: 'proxy', AUTH_ISSUER: ISSUER, AUTH_AUDIENCE: AUDIENCE, AUTH_API_SCOPE: SCOPE, AUTH_DELEGATES: JSON.stringify({ ops: { scope: 'api://ops/.default', urls: [`${apiUrl}/users/`] } }) })
  hub = await createHub(config, 'test', { reset: true, idTokens: idTokenVerifier(ISSUER, AUDIENCE, createLocalJWKSet({ keys: [jwk] }), SCOPE) })
  const made = await admin('/v1/blueprints/account', { method: 'PUT', ...body({ title: 'Account', fields: {}, relations: {} }) })
  expect(await made.text()).toContain('account')
  await hub.sources.save('seed@test', { title: 'seed', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: '3m' })
  const pusher = (await hub.sources.issueToken('source', 'seed', { source: 'seed@test' })).token
  expect((await hub.app.request('/v1/ingest/entities/account/ada', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}` }, ...body({ title: 'Ada' }) }, { surface: 'machine' })).status).toBe(201)
  expect((await hub.app.request('/v1/ingest/entities/account/bob', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}` }, ...body({ title: 'Bob' }) }, { surface: 'machine' })).status).toBe(201)
  await session('dev@example.org', '/v1/whoami')
  expect((await admin('/v1/actions/unlock', { method: 'PUT', ...body(unlock()) })).status).toBe(200)
  // An action made as a person that waits for approval: dev and lead may run it anywhere, and outsider, who holds actions.approve, only on bob.
  const local = { admin: true, permissions: [] as never[], kind: 'user' as const, name: 'local', roles: [] }
  await hub.access.saveRole('lead', { title: 'Lead', permissions: ['actions.approve'] }, local)
  await hub.access.addUser('lead@example.org', ['lead'], local)
  await hub.access.addUser('outsider@example.org', ['lead'], local)
  expect((await admin('/v1/actions/gated', { method: 'PUT', ...body(unlock({}, { approval: true, batch: { max: 5 }, access: { rules: [{ grants: [{ values: ['dev@example.org', 'lead@example.org'] }] }, { grants: [{ values: ['outsider@example.org'] }], where: { field: '$key', op: 'eq', value: 'bob' } }] } })) })).status).toBe(200)
  agentKey = (await hub.sources.issueToken('personal', 'agent', { owner: 'dev@example.org' })).token
})

afterAll(async () => {
  for (const [k, v] of Object.entries(kept)) if (v === undefined) delete process.env[k]
  else process.env[k] = v
  issuer.close()
  api.close()
  await hub.close()
})

beforeEach(() => {
  grants.length = 0
  calls.length = 0
  apiAnswer = 200
  apiBody = null
  issuerRefuses = false
  assertionsEnded = false
  shortLived = false
  noRefresh = false
  apiGate = null
  apiAnswers = null
})

const ask = (email: string, opts?: { accessFor?: string | null; lapsed?: boolean }, action = 'unlock') => session(email, `/v1/actions/${action}/run`, { method: 'POST', ...body({ entity: { blueprint: 'account', key: 'ada' }, inputs: {} }) }, opts)

describe('a delegate that takes the hub\'s own sign-in', () => {
  const urls = [`https://desk.example.org/api/v1/approvals/`]
  const own = (scope: string) => new Behalf({ desk: { scope, urls }, ops: { scope: 'api://ops/.default', urls } }, null, SecretBox.load(Buffer.alloc(32, 7).toString('base64'), '', createLogger('test')), () => Promise.reject(new Error('the issuer is never asked')), undefined, AUDIENCE)
  const at = `${urls[0]}explain`

  it('is handed the person\'s token as it is, with no trade and no identity of the pod', async () => {
    for (const scope of [`api://${AUDIENCE}/${SCOPE}`, `${AUDIENCE}/${SCOPE}`]) {
      expect(await askingAs('dev@example.org', 'their-token', () => own(scope).tokenFor('desk', 'dev@example.org', at))).toBe('their-token')
    }
    // A name that only begins like the hub's is someone else's.
    await expect(askingAs('dev@example.org', 'their-token', () => own(`api://${AUDIENCE}-two/${SCOPE}`).tokenFor('desk', 'dev@example.org', at))).rejects.toThrow('no workload identity')
  })

  it('is called only inside the person\'s own request, at a place it lists', async () => {
    const behalf = own(`api://${AUDIENCE}/${SCOPE}`)
    await expect(behalf.tokenFor('desk', 'dev@example.org', at)).rejects.toThrow('only their own signed-in request')
    await expect(askingAs('ada@example.org', 'hers', () => behalf.tokenFor('desk', 'dev@example.org', at))).rejects.toThrow('this request is from ada@example.org')
    await expect(askingAs('dev@example.org', 'their-token', () => behalf.tokenFor('desk', 'dev@example.org', 'https://elsewhere.example.org/x'))).rejects.toThrow('may not be called')
    // Nothing of it is kept for later: no run and no agent holds one.
    expect(await askingAs('dev@example.org', 'their-token', () => behalf.hold('desk', 'dev@example.org'))).toBeNull()
    expect(behalf.lasting()).toEqual(['ops'])
    expect([behalf.place('desk', '/api/v1/approvals/explain'), behalf.place('desk', '/api/v1/items'), behalf.place('none', '/api/v1/approvals/explain')]).toEqual([at, null, null])
  })
})

describe('a webhook called as the person who asked', () => {
  it('trades their own token for the API\'s and ends the run on the answer', async () => {
    const done = await run(await ask('dev@example.org'))
    expect(done.state).toBe('succeeded')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/users/ada/unlock' })
    expect(calls[0]!.headers.authorization).toBe('Bearer for-api://ops/.default')
    const grant = grants.at(-1)!
    expect(grant.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    expect(grant.get('requested_token_use')).toBe('on_behalf_of')
    expect(grant.get('client_id')).toBe('hub-app')
    expect(grant.get('client_assertion')).toBe('the-pods-projected-token')
    // The assertion is the person's access token for the hub, never their ID token.
    const claims = JSON.parse(Buffer.from(grant.get('assertion')!.split('.')[1]!, 'base64url').toString()) as { email: string; scp: string }
    expect(claims).toMatchObject({ email: 'dev@example.org', scp: SCOPE })
    expect(done.log.at(-1)!.message).toContain('webhook answered 200')
  })

  it('fails the run with what the API said when it refuses the person', async () => {
    apiAnswer = 403
    const done = await run(await ask('dev@example.org'))
    expect(done.state).toBe('failed')
    expect(done.log.at(-1)!.message).toContain('answered 403')
    expect(done.log.at(-1)!.message).toContain('Support')
  })

  it('calls nothing when the request carries no token of theirs, and waits for them to start it', async () => {
    const left = await run(await ask('dev@example.org', { accessFor: null }))
    expect(left).toMatchObject({ state: 'queued', readyAt: expect.any(String) })
    expect(left.log.at(-1)!.message).toContain('ready for dev@example.org to start on its page')
    expect(calls).toHaveLength(0)
    expect(grants).toHaveLength(0)
    expect((await run(await start('dev@example.org', left.id))).state).toBe('succeeded')
  })

  it('never uses a token that names someone else, and sends them to sign in again', async () => {
    const res = await ask('dev@example.org', { accessFor: 'admin@example.org' })
    expect(res.status).toBe(401)
    expect(((await res.json()) as { signIn?: string }).signIn).toBe('/oauth2/start')
    expect(calls).toHaveLength(0)
    expect(grants).toHaveLength(0)
  })

  it('says why when the issuer gives no token', async () => {
    issuerRefuses = true
    // Another person, so no token kept from an earlier run answers.
    const done = await run(await ask('other@example.org'))
    expect(done.state).toBe('failed')
    expect(done.log.at(-1)!.message).toContain('AADSTS65001')
    expect(done.log.at(-1)!.message).not.toContain('Trace ID')
    expect(calls).toHaveLength(0)
  })

  it('sends the token only where the delegate lists', async () => {
    expect((await admin('/v1/actions/elsewhere', { method: 'PUT', ...body(unlock({ url: `${apiUrl}/other/{{ entity.key }}` })) })).status).toBe(200)
    const done = await run(await ask('dev@example.org', undefined, 'elsewhere'))
    expect(done.state).toBe('failed')
    expect(done.log.at(-1)!.message).toContain('may not be called at')
    expect(calls).toHaveLength(0)
  })

  it('adds a rendered query to the URL, encoded, leaving out what nobody filled', async () => {
    const spec = unlock({ url: `${apiUrl}/users/{{ entity.key }}/properties`, method: 'PUT', query: { title: '{{ inputs.title }}', manager: '{{ inputs.manager }}' } }, { inputs: { title: { type: 'string' }, manager: { type: 'string' } } })
    expect((await admin('/v1/actions/props', { method: 'PUT', ...body(spec) })).status).toBe(200)
    const res = await session('dev@example.org', '/v1/actions/props/run', { method: 'POST', ...body({ entity: { blueprint: 'account', key: 'ada' }, inputs: { title: 'Lead & Owner #1' } }) })
    expect((await run(res)).state).toBe('succeeded')
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/users/ada/properties?title=Lead+%26+Owner+%231' })
  })

  it('sends a PATCH when the action asks for one, with its body', async () => {
    const spec = unlock({ url: `${apiUrl}/users/{{ entity.key }}`, method: 'PATCH', body: { title: '{{ inputs.title }}' } }, { inputs: { title: { type: 'string' } } })
    expect((await admin('/v1/actions/rename', { method: 'PUT', ...body(spec) })).status).toBe(200)
    const res = await session('dev@example.org', '/v1/actions/rename/run', { method: 'POST', ...body({ entity: { blueprint: 'account', key: 'ada' }, inputs: { title: 'Lead' } }) })
    expect((await run(res)).state).toBe('succeeded')
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', url: '/users/ada', body: '{"title":"Lead"}' })
  })

  it('takes a person\'s access token on the machine port the same way', async () => {
    const res = await hub.app.request('/v1/actions/unlock/run', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await access('dev@example.org')}` }, ...body({ entity: { blueprint: 'account', key: 'ada' }, inputs: {} }) }, { surface: 'machine' })
    expect((await run(res)).state).toBe('succeeded')
    expect(calls).toHaveLength(1)
  })

  it('refuses a definition that would hand the run on later or with a secret', async () => {
    const saved = async (spec: Record<string, unknown>) => {
      const res = await admin('/v1/actions/bad', { method: 'PUT', ...body(spec) })
      return { status: res.status, text: await res.text() }
    }
    expect(await saved(unlock({ secretRef: 'x' }))).toMatchObject({ status: 400, text: expect.stringContaining('no secret') })
    expect(await saved(unlock({ finish: 'reveal', method: 'GET', body: undefined }, { judge: true }))).toMatchObject({ status: 400, text: expect.stringContaining('nobody waits for it') })
    expect(await saved(unlock({ secret: true }))).toMatchObject({ status: 400, text: expect.stringContaining('finish: reveal') })
    expect(await saved(unlock({}, { retry: { tries: 2, backoff: '10s' } }))).toMatchObject({ status: 400, text: expect.stringContaining('try it again later') })
  })

  it('gives a revealed answer to the request that asked, and keeps it nowhere', async () => {
    expect((await admin('/v1/actions/recover', { method: 'PUT', ...body(unlock({ method: 'GET', finish: 'reveal', body: undefined, url: `${apiUrl}/users/{{ entity.key }}/key` })) })).status).toBe(200)
    const done = await run(await session('dev@example.org', '/v1/actions/recover/run', { method: 'POST', ...body({ entity: { blueprint: 'account', key: 'ada' } }) }))
    expect(done.state).toBe('succeeded')
    expect(done.told).toBe('{"unlocked":true}')
    expect(calls.at(-1)).toMatchObject({ method: 'GET', url: '/users/ada/key', body: '' })
    expect(done.log.at(-1)!.message).toBe('webhook answered 200; the answer was given to dev@example.org and not kept')
    // Read again, the run has no answer, and nothing the hub stored holds it.
    const again = await run(await session('dev@example.org', `/v1/action-runs/${done.id}`))
    expect(again.told).toBeUndefined()
    const kept = await hub.db.query<{ n: number }>(`SELECT (SELECT count(*) FROM action_runs r WHERE r.id = $1 AND r::text LIKE '%unlocked%')::int + (SELECT count(*) FROM changes a WHERE a.detail->>'run' = $1 AND a::text LIKE '%unlocked%')::int AS n`, [done.id])
    expect(kept.rows[0]!.n).toBe(0)
  })

  it('gives a revealed answer to an agent that runs the action, and keeps it nowhere', async () => {
    expect((await admin('/v1/actions/export', { method: 'PUT', ...body(unlock({ method: 'GET', finish: 'reveal', body: undefined, url: `${apiUrl}/users/{{ entity.key }}/rows` })) })).status).toBe(200)
    const answer = { columns: ['id', 'secret'], rows: Array.from({ length: 300 }, (_, i) => ({ id: i, secret: `hidden-value-${i}` })), rowCount: 300, hasMore: false }
    apiBody = JSON.stringify(answer)
    // An agent at /mcp with the token the issuer signed for it, which carries the person's own sign-in for the call made as them.
    const said = await tool(await access('dev@example.org'), 'run_action', { action: 'export', entity: 'account:ada' })
    expect(said).toMatchObject({ state: 'succeeded', answer })
    expect(said.answerCut).toBeUndefined()
    expect(calls.at(-1)).toMatchObject({ method: 'GET', url: '/users/ada/rows' })
    const id = said.run as string
    // Read again, by the agent or on the page, the run holds none of it.
    const read = await tool(await access('dev@example.org'), 'get_action_run', { id })
    expect(JSON.stringify(read)).not.toContain('hidden-value')
    const again = await run(await session('dev@example.org', `/v1/action-runs/${id}`))
    expect(again).toMatchObject({ state: 'succeeded', outputs: {} })
    expect(again.told).toBeUndefined()
    expect(again.log.at(-1)!.message).toMatch(/^webhook answered 200; the answer was given to .+ and not kept$/)
    // No table the hub writes holds it: the run, its log and outputs, the activity log, or any history.
    expect(await holding('hidden-value')).toEqual([])
  })

  it('waits for a revealed answer as long as its timeout says, up to ten minutes, never silent to whoever holds the request, and says plainly when it cut one off', async () => {
    expect(await reveals('slow_reveal', '11m')).toBe(400)
    expect(await reveals('slow_reveal', '10m')).toBe(200)
    expect(await reveals('short_reveal')).toBe(200)
    let open = () => {}
    apiGate = new Promise((r) => (open = r))
    const began = performance.now()
    const agents = async (progressToken?: string) => framesWith(await callTool(await access('dev@example.org'), 'run_action', { action: 'slow_reveal', entity: 'account:ada' }, progressToken))
    const asked = Promise.all([reveal('slow_reveal').then(run), reveal('short_reveal').then(run), reveal('slow_reveal', EVENT_STREAM).then(framesWith), agents('t1'), agents()])
    // Past the half minute a revealed answer waits for when its action names no timeout.
    setTimeout(open, 32_000)
    const [slow, short, page, heard, unheard] = await asked
    expect(slow).toMatchObject({ state: 'succeeded', told: '{"unlocked":true}' })
    expect(short.state).toBe('unknown')
    expect(short.told).toBeUndefined()
    expect(short.log.at(-1)!.message).toBe('webhook did not answer within 30 seconds, so the hub stopped waiting and closed its request. A backend that stops when its caller goes did not finish; one that carries on may have done its work: check before running it again. Its answer was revealed to nobody and is gone')
    // The page is told the run as it starts and its answer last, with nothing silent for longer than the keepalive between.
    expect(page.frames.map((f) => f.event)).toEqual(['run', 'answer'])
    expect(JSON.parse(page.frames[0]!.data)).toMatchObject({ state: 'running' })
    expect(JSON.parse(page.frames[1]!.data)).toMatchObject({ status: 201, body: { state: 'succeeded', told: '{"unlocked":true}' } })
    for (const { at } of [page, heard, unheard]) expect(Math.max(...at.map((t, i) => t - (at[i - 1] ?? began)))).toBeLessThan(KEEPALIVE_MS + 2_000)
    // An agent that asked to hear progress is told so, by a number that only grows; one that did not is only kept connected.
    const said = heard.frames.map((f) => JSON.parse(f.data) as { method?: string; params?: { progressToken: string; progress: number }; id?: number; result?: { content: { text: string }[] } })
    const told = said.slice(0, -1)
    expect(told.length).toBeGreaterThanOrEqual(2)
    expect(told.every((m) => m.method === 'notifications/progress' && m.params?.progressToken === 't1')).toBe(true)
    expect(told.every((m, i) => i === 0 || m.params!.progress > told[i - 1]!.params!.progress)).toBe(true)
    expect(said.at(-1)!.id).toBe(1)
    expect(JSON.parse(said.at(-1)!.result!.content[0]!.text)).toMatchObject({ state: 'succeeded', answer: { unlocked: true } })
    expect(unheard.frames).toHaveLength(1)
  }, 60_000)

  it('hears a backend that streams, tells its steps to the one who asked, and keeps neither them nor the answer', async () => {
    expect(await reveals('streamed', '10m')).toBe(200)
    apiAnswers = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': keepalive\n\nevent: progress\ndata: {"message":"Reading hidden-step","tone":"ok","n":4}\n\n')
      setTimeout(() => res.write('event: progress\ndata: {"message":"Adding hidden-step"}\n\n'), HOLD_MS + 300)
      setTimeout(() => res.end('event: answer\ndata: {"status":200,"body":{"key":"hidden-streamed"}}\n\n'), HOLD_MS + 600)
    }
    const [page, agent, plain] = await Promise.all([
      reveal('streamed', EVENT_STREAM).then(framesWith),
      callTool(await access('dev@example.org'), 'run_action', { action: 'streamed', entity: 'account:ada' }, 't2').then(framesWith),
      reveal('streamed').then(run),
    ])
    expect(calls[0]!.headers.accept).toBe('text/event-stream, */*;q=0.9')
    expect(page.frames.map((f) => f.event)).toEqual(['run', 'progress', 'progress', 'answer'])
    expect(JSON.parse(page.frames[1]!.data)).toEqual({ message: 'Reading hidden-step', tone: 'ok', n: 4 })
    expect(JSON.parse(page.frames[3]!.data)).toMatchObject({ body: { state: 'succeeded', told: '{"key":"hidden-streamed"}' } })
    const steps = agent.frames.map((f) => JSON.parse(f.data) as { params?: { message?: string; _meta?: Record<string, unknown> } }).filter((m) => m.params?.message)
    expect(steps.map((m) => m.params!.message)).toEqual(['Reading hidden-step', 'Adding hidden-step'])
    expect(steps[0]!.params!._meta).toEqual({ 'orchard/step': { message: 'Reading hidden-step', tone: 'ok', n: 4 } })
    expect(plain).toMatchObject({ state: 'succeeded', told: '{"key":"hidden-streamed"}' })
    expect(await holding('hidden-st')).toEqual([])
  })

  it('answers a refusal or a quick answer plainly, though the caller takes a stream', async () => {
    expect(await reveals('quick', '10m')).toBe(200)
    const quick = await reveal('quick', EVENT_STREAM)
    expect(quick.headers.get('content-type')).toContain('application/json')
    expect(await run(quick)).toMatchObject({ state: 'succeeded', told: '{"unlocked":true}' })
    apiAnswers = (res) => void res.writeHead(200, { 'content-type': 'text/event-stream' }).end('event: answer\ndata: {"status":403,"body":"not yours"}\n\n')
    const refused = await run(await reveal('quick'))
    expect(refused.state).toBe('failed')
    expect(refused.told).toBeUndefined()
    expect(refused.log.at(-1)!.message).toContain('answered 403')
    expect((await session('dev@example.org', '/v1/actions/none/run', { method: 'POST', headers: { accept: EVENT_STREAM }, ...body({}) })).status).toBe(404)
  })

  it('ends a run whose backend stopped before its answer as unknown, never as one that worked', async () => {
    expect(await reveals('broken', '10m')).toBe(200)
    apiAnswers = (res) => void res.writeHead(200, { 'content-type': 'text/event-stream' }).end('event: progress\ndata: {"message":"Reading"}\n\n')
    const ended = await run(await reveal('broken'))
    expect(ended.state).toBe('unknown')
    expect(ended.log.at(-1)!.message).toContain('ended its event stream before its answer')
    apiAnswers = (res) => {
      res.writeHead(200, { 'content-length': '500' }).write('{"half":')
      setTimeout(() => res.destroy(), 50)
    }
    const cut = await run(await reveal('broken'))
    expect(cut.state).toBe('unknown')
    expect(cut.told).toBeUndefined()
    expect(cut.log.at(-1)!.message).toContain('closed the connection before it answered')
  })

  it('lets go of the backend as soon as the one who asked is gone, since nobody is left to be given the answer', async () => {
    expect(await reveals('left', '10m')).toBe(200)
    let closed = () => {}
    const backendClosed = new Promise<void>((r) => (closed = r))
    apiAnswers = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': keepalive\n\n')
      res.on('close', closed)
    }
    const res = await reveal('left', EVENT_STREAM)
    const reader = res.body!.getReader()
    const started = JSON.parse(new TextDecoder().decode((await reader.read()).value).split('data: ')[1]!) as ActionRun
    await reader.cancel()
    await backendClosed
    const ended = await vi.waitFor(async () => {
      const now = (await hub.actions.getRun(started.id))!
      expect(now.state).toBe('unknown')
      return now
    })
    expect(ended.log.at(-1)!.message).toContain('the request that asked for it closed before webhook answered')
  })

  it('settles a run whose hub stopped while its answer was on the way, and says the answer is gone', async () => {
    expect(await reveals('stopped', '10m')).toBe(200)
    let finish = () => {}
    apiAnswers = (res) => void (finish = () => void res.end('{}'))
    const res = await reveal('stopped', EVENT_STREAM)
    const frames = framesOf(res.body!)
    const started = JSON.parse((await frames.next()).value!.data) as ActionRun
    await hub.db.query(`UPDATE action_runs SET carried_by = 'orrery-stopped' WHERE id = $1`, [started.id])
    expect(await hub.actions.strays()).toBe(1)
    const ended = (await hub.actions.getRun(started.id))!
    expect(ended.state).toBe('unknown')
    expect(ended.log.at(-1)!.message).toContain('revealed to nobody')
    // The hub was only taken for stopped here: what comes later changes nothing.
    finish()
    await frames.next()
    expect((await hub.actions.getRun(started.id))!.state).toBe('unknown')
  })

  it('refuses a revealed answer that would go to nobody', async () => {
    const saved = async (spec: Record<string, unknown>) => {
      const res = await admin('/v1/actions/bad', { method: 'PUT', ...body(spec) })
      return { status: res.status, text: await res.text() }
    }
    expect(await saved(unlock({ finish: 'reveal', onBehalf: undefined, secretRef: 'x' }))).toMatchObject({ status: 400, text: expect.stringContaining('made as them') })
    expect(await saved(unlock({ finish: 'reveal' }, { batch: { max: 5 } }))).toMatchObject({ status: 400, text: expect.stringContaining('no batch') })
    expect(await saved(unlock({ method: 'GET' }))).toMatchObject({ status: 400, text: expect.stringContaining('a GET carries no body') })
  })
})

/** Saves an action whose answer is revealed; answers with the save's status. */
const reveals = async (id: string, timeout?: string) => (await admin(`/v1/actions/${id}`, { method: 'PUT', ...body(unlock({ method: 'GET', finish: 'reveal', body: undefined, url: `${apiUrl}/users/{{ entity.key }}/rows`, ...(timeout ? { timeout } : {}) })) })).status
/** Runs it as a person in a browser, naming the forms of answer taken when given. */
const reveal = async (id: string, accept?: string) =>
  hub.app.request(`/v1/actions/${id}/run`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await sign({ email: 'dev@example.org', roles: ['User'] })}`, 'x-forwarded-access-token': await access('dev@example.org'), ...(accept ? { accept } : {}) }, ...body({ entity: { blueprint: 'account', key: 'ada' } }) }, { surface: 'session' })
/** A streamed answer's frames, and when each piece of it came. */
async function framesWith(res: Response): Promise<{ frames: Frame[]; at: number[] }> {
  expect(res.headers.get('content-type')).toContain(EVENT_STREAM)
  const at: number[] = []
  const frames: Frame[] = []
  const timed = res.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform: (piece, to) => (at.push(performance.now()), to.enqueue(piece)) }))
  for await (const frame of framesOf(timed)) frames.push(frame)
  return { frames, at }
}
/** The tables the hub keeps that hold a text anywhere in a row. */
async function holding(text: string): Promise<string[]> {
  const tables = await hub.db.query<{ name: string }>(`SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname = current_schema()`)
  const found: string[] = []
  for (const t of tables.rows) if ((await hub.db.query(`SELECT 1 FROM ${t.name} x WHERE x::text LIKE $1 LIMIT 1`, [`%${text}%`])).rowCount) found.push(t.name)
  return found
}
const callTool = (bearer: string, name: string, args: Record<string, unknown>, progressToken?: string) =>
  Promise.resolve(hub.app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${bearer}` }, ...body({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...(progressToken ? { _meta: { progressToken } } : {}) } }) }, { surface: 'machine' }))
/** Calls an agent tool with a token the hub made; answers with what the tool said. */
async function tool(bearer: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await callTool(bearer, name, args)
  const said = (await res.json()) as { result: { content: { text: string }[] } }
  return JSON.parse(said.result.content[0]!.text) as Record<string, unknown>
}
const approve = (email: string, runId: string, opts?: { accessFor?: string | null; lapsed?: boolean }) => session(email, `/v1/action-runs/${runId}/approve`, { method: 'POST', ...body({}) }, opts)
const start = (email: string, runId: string, opts?: { accessFor?: string | null; lapsed?: boolean; roles?: string[] }) => session(email, `/v1/action-runs/${runId}/start`, { method: 'POST', ...body({}) }, opts)
/** Dev's agent asks. By default with a token the hub made, which carries no sign-in of dev's; `signed` asks with one that does. */
const signed = async () => asked(await access('dev@example.org'))
const asked = async (bearer = agentKey): Promise<string> => {
  const said = await tool(bearer, 'run_action', { action: 'gated', entity: 'account:ada' })
  expect(said.state).toBe('awaiting')
  return said.run as string
}
const assertionOf = (grant: URLSearchParams) => (JSON.parse(Buffer.from(grant.get('assertion')!.split('.')[1]!, 'base64url').toString()) as { email: string }).email

describe('an answer that is a secret', () => {
  const secret = (extra: Record<string, unknown> = {}, spec: Record<string, unknown> = {}) => admin('/v1/actions/issue', { method: 'PUT', ...body(unlock({ finish: 'reveal', secret: ['password'], url: `${apiUrl}/users/{{ entity.key }}/issue`, ...extra }, spec)) })
  const issued = async (bearer = agentKey) => tool(bearer, 'run_action', { action: 'issue', entity: 'account:ada' })
  beforeEach(async () => {
    apiBody = '{"account":"ada","password":"hidden-password"}'
    expect((await secret()).status).toBe(200)
  })

  it('is asked for by an agent, and given only to its person, on its page', async () => {
    for (const bearer of [agentKey, await access('dev@example.org')]) {
      calls.length = 0
      const said = await issued(bearer)
      const id = said.run as string
      expect(said).toMatchObject({ state: 'awaiting', approve: `http://localhost:8080/actions/runs/${id}` })
      expect(said.next).toContain('The person you act for may approve it themselves')
      expect(said.next).toContain('never given to you')
      expect(calls).toHaveLength(0)
      // Nobody else is given it: another who may run the action, or one who holds actions.approve.
      for (const other of ['other@example.org', 'lead@example.org']) expect((await approve(other, id)).status).toBe(403)
      expect(calls).toHaveLength(0)
      const done = await run(await approve('dev@example.org', id))
      expect(done).toMatchObject({ state: 'succeeded', told: apiBody, toldSecret: ['password'], decidedBy: 'dev@example.org' })
      expect(calls).toHaveLength(1)
      expect(JSON.stringify(await tool(bearer, 'get_action_run', { id }))).not.toContain('hidden-password')
    }
    // The person's own token is no page of theirs, since an agent holds one: a yes given with it shows nothing, and the page still starts it.
    const id = (await issued()).run as string
    const onMachine = async (act: string) => hub.app.request(`/v1/action-runs/${id}/${act}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await access('dev@example.org')}` }, ...body({}) }, { surface: 'machine' })
    calls.length = 0
    expect(await run(await onMachine('approve'))).toMatchObject({ state: 'queued', readyAt: expect.any(String) })
    const refused = await onMachine('start')
    expect(refused.status).toBe(409)
    expect(await refused.text()).toContain(`/actions/runs/${id}`)
    expect(calls).toHaveLength(0)
    expect(await run(await start('dev@example.org', id))).toMatchObject({ state: 'succeeded', told: apiBody, toldSecret: ['password'] })
    expect(await holding('hidden-password')).toEqual([])
  })

  it('goes straight to a person who asks by hand, and waits for one asked for any other way', async () => {
    expect(await run(await ask('dev@example.org', undefined, 'issue'))).toMatchObject({ state: 'succeeded', told: apiBody, toldSecret: ['password'] })
    const tooled = await run(await hub.app.request('/v1/actions/issue/run', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await access('dev@example.org')}` }, ...body({ entity: { blueprint: 'account', key: 'ada' } }) }, { surface: 'machine' }))
    expect(tooled).toMatchObject({ state: 'awaiting', heldFor: 'self' })
    expect(tooled.told).toBeUndefined()
    // The one who asked is the one who approves, even where they count as having asked it themselves.
    expect(await run(await approve('dev@example.org', tooled.id))).toMatchObject({ state: 'succeeded', told: apiBody })
  })

  it('is approved the same way where the action runs on nothing, and streams to the page when it is slow', async () => {
    expect((await secret({ url: `${apiUrl}/users/new`, secret: true }, { blueprint: undefined })).status).toBe(200)
    const said = await tool(agentKey, 'run_action', { action: 'issue' })
    expect(said.state).toBe('awaiting')
    apiAnswers = (res) => void setTimeout(() => res.writeHead(200).end('hidden-password'), HOLD_MS + 300)
    const page = await framesWith(await hub.app.request(`/v1/action-runs/${said.run as string}/approve`, { method: 'POST', headers: { accept: EVENT_STREAM, authorization: `Bearer ${await id('dev@example.org')}`, 'content-type': 'application/json', 'x-forwarded-access-token': await access('dev@example.org') }, ...body({}) }, { surface: 'session' }))
    expect(page.frames.map((f) => f.event)).toEqual(['run', 'answer'])
    expect(JSON.parse(page.frames[1]!.data)).toMatchObject({ status: 200, body: { state: 'succeeded', told: 'hidden-password', toldSecret: true } })
    expect(await holding('hidden-password')).toEqual([])
  })

  it('is shown to whoever asked, never to the one who approved it', async () => {
    expect((await secret({}, { approval: true })).status).toBe(200)
    const own = await run(await ask('dev@example.org', undefined, 'issue'))
    expect(own).toMatchObject({ state: 'awaiting', heldFor: 'others' })
    const yes = await run(await approve('lead@example.org', own.id))
    expect(yes).toMatchObject({ state: 'queued', readyAt: expect.any(String), decidedBy: 'lead@example.org' })
    expect(yes.told).toBeUndefined()
    expect(calls).toHaveLength(0)
    // Nobody else starts it: not the one who approved it, and no admin.
    for (const [who, roles] of [['lead@example.org', ['User']], ['admin@example.org', ['Admin']]] as const) expect((await start(who, own.id, { roles: [...roles] })).status).toBe(403)
    const shown = await run(await session('dev@example.org', `/v1/action-runs/${own.id}`))
    expect(shown.canStart).toBe(true)
    expect((await run(await session('lead@example.org', `/v1/action-runs/${own.id}`))).canStart).toBeUndefined()
    const done = await run(await start('dev@example.org', own.id))
    expect(done).toMatchObject({ state: 'succeeded', told: apiBody })
    expect(done.log.at(-1)!.message).toBe('webhook answered 200; the answer was given to dev@example.org and not kept')
    expect(assertionOf(grants.at(-1)!)).toBe('dev@example.org')
    // Started once, it is started no more.
    expect((await start('dev@example.org', own.id)).status).toBe(409)
    expect(await holding('hidden-password')).toEqual([])
  })

  it('tells only whoever asked that it is ready, and is given up when they never start it', async () => {
    expect((await secret({}, { approval: true })).status).toBe(200)
    const own = await run(await ask('dev@example.org', undefined, 'issue'))
    await approve('lead@example.org', own.id)
    expect((await hub.db.query(`SELECT 1 FROM changes WHERE kind = 'action.ready' AND detail->>'run' = $1`, [own.id])).rowCount).toBe(1)
    await hub.db.query(`UPDATE action_runs SET ready_at = now() - interval '8 days' WHERE id = $1`, [own.id])
    await hub.actions.expire()
    const over = (await hub.actions.getRun(own.id))!
    expect(over.state).toBe('cancelled')
    expect(over.log.at(-1)!.message).toContain('dev@example.org did not start it within')
  })

  it('joins no change set, and is marked where an agent lists it', async () => {
    const set = await tool(agentKey, 'propose_changes', { title: 'Issue one', items: [{ action: 'issue', entity: 'account:ada' }] })
    expect(JSON.stringify(set)).toContain('ask for it alone')
    const listed = (await tool(agentKey, 'list_actions', { blueprint: 'account' })) as unknown as { id: string; secret?: boolean; approval: boolean }[]
    expect(listed.find((a) => a.id === 'issue')).toMatchObject({ secret: true, approval: true })
    expect(listed.find((a) => a.id === 'unlock')!.secret).toBeUndefined()
  })
})

describe('a run made as a person that waits for approval', () => {
  it('is asked by an agent with a token the hub made, and waits with the link to approve it', async () => {
    const said = await tool(agentKey, 'run_action', { action: 'gated', entity: 'account:ada' })
    expect(said).toMatchObject({ state: 'awaiting', approve: `http://localhost:8080/actions/runs/${said.run as string}` })
    expect(said.next).toContain('runs as the person you act for, whoever approves it')
    expect((said.log as string[])[0]).toBe('requested by agent, the agent of dev@example.org; waiting for approval; it runs as dev@example.org')
    expect(calls).toHaveLength(0)
  })

  it('is taken back by the agent that asked when a newer one takes its place, and by no agent of someone else', async () => {
    const first = await asked()
    const second = await tool(agentKey, 'run_action', { action: 'gated', entity: 'account:ada', revises: first })
    expect(second.state).toBe('awaiting')
    expect((await tool(agentKey, 'get_action_run', { id: first })).state).toBe('cancelled')
    const id = second.run as string
    expect(await tool(await access('lead@example.org'), 'withdraw_run', { id })).toHaveProperty('error')
    expect((await tool(agentKey, 'get_action_run', { id })).state).toBe('awaiting')
    expect(await tool(agentKey, 'withdraw_run', { id, reason: 'no longer wanted' })).toMatchObject({ state: 'cancelled', log: 'withdrawn by agent, the agent of dev@example.org: no longer wanted' })
    expect((await approve('lead@example.org', id)).status).toBe(409)
    expect(calls).toHaveLength(0)
  })

  it('runs as whoever asked, from the sign-in their request left it, whoever approves it', async () => {
    const id = await signed()
    const res = await approve('lead@example.org', id)
    expect(res.status).toBe(200)
    const done = await run(res)
    expect(done).toMatchObject({ state: 'succeeded', by: 'dev@example.org', decidedBy: 'lead@example.org' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.headers.authorization).toBe('Bearer for-api://ops/.default')
    expect(grants.filter((g) => g.get('assertion')).every((g) => assertionOf(g) === 'dev@example.org')).toBe(true)
    expect(done.log.map((l) => l.message)).toContain('approved by lead@example.org; it runs as dev@example.org')
    const row = await hub.db.query<{ detail: { runsAs?: string } }>(`SELECT detail FROM changes WHERE kind = 'action.approved' AND detail->>'run' = $1`, [id])
    expect(row.rows[0]!.detail.runsAs).toBe('dev@example.org')
  })

  it('waits for whoever asked to start it when their request left no sign-in, and runs as them then', async () => {
    const id = await asked()
    expect(await run(await approve('lead@example.org', id))).toMatchObject({ state: 'queued', readyAt: expect.any(String) })
    expect(calls).toHaveLength(0)
    expect((await start('lead@example.org', id)).status).toBe(403)
    expect((await run(await start('dev@example.org', id))).state).toBe('succeeded')
    expect(grants.every((g) => assertionOf(g) === 'dev@example.org')).toBe(true)
  })

  it('is approved by someone who may not run it there themselves, with no sign-in of theirs', async () => {
    const id = await signed()
    const done = await run(await approve('outsider@example.org', id, { accessFor: null }))
    expect(done).toMatchObject({ state: 'succeeded', decidedBy: 'outsider@example.org' })
    expect(calls).toHaveLength(1)
  })

  it('is not approved once whoever asked may no longer run it', async () => {
    expect((await admin('/v1/actions/leaving', { method: 'PUT', ...body(unlock({}, { approval: true, access: { grants: [{ values: ['dev@example.org'] }] } })) })).status).toBe(200)
    const held = await run(await ask('dev@example.org', undefined, 'leaving'))
    expect((await admin('/v1/actions/leaving', { method: 'PUT', ...body(unlock({}, { approval: true, access: { grants: [{ values: ['other@example.org'] }] } })) })).status).toBe(200)
    const res = await approve('lead@example.org', held.id)
    expect(res.status).toBe(409)
    expect(await res.text()).toContain('dev@example.org may no longer run')
    expect(calls).toHaveLength(0)
  })

  it('takes only the people its action names as approvers, who need no right to run it, its asker among them', async () => {
    const named = (who: string[], extra: Record<string, unknown> = {}) => admin('/v1/actions/named', { method: 'PUT', ...body(unlock({}, { approval: true, approvers: [{ values: who }], access: { grants: [{ values: ['dev@example.org'] }] }, ...extra })) })
    expect((await named(['outsider@example.org', 'dev@example.org'])).status).toBe(200)
    const first = await run(await ask('dev@example.org', undefined, 'named'))
    expect(await run(await session('dev@example.org', `/v1/action-runs/${first.id}`))).toMatchObject({ state: 'awaiting', askerDecides: true })
    // Neither a holder of actions.approve, who cannot see it, nor an admin stands in for them.
    expect((await approve('lead@example.org', first.id)).status).toBe(404)
    expect((await session('admin@example.org', `/v1/action-runs/${first.id}/approve`, { method: 'POST', ...body({}) }, { roles: ['Admin'] })).status).toBe(403)
    expect((await run(await session('outsider@example.org', `/v1/action-runs/${first.id}`))).canDecide).toBe(true)
    expect((await run(await approve('outsider@example.org', first.id))).state).toBe('succeeded')
    const second = await run(await ask('dev@example.org', undefined, 'named'))
    expect(await run(await approve('dev@example.org', second.id))).toMatchObject({ state: 'succeeded', decidedBy: 'dev@example.org' })
    expect((await named(['outsider@example.org', 'dev@example.org'], { selfApproval: false })).status).toBe(200)
    const third = await run(await ask('dev@example.org', undefined, 'named'))
    expect((await approve('dev@example.org', third.id)).status).toBe(403)
    // An action nobody approves names nobody to.
    expect((await admin('/v1/actions/named', { method: 'PUT', ...body(unlock({}, { approvers: [{ values: ['lead@example.org'] }] })) })).status).toBe(400)
  })

  it('is approved before the start it was asked with, and runs as whoever asked when that comes', async () => {
    const soon = new Date(Date.now() + 3_600_000).toISOString()
    const put = (start: string) => session('dev@example.org', '/v1/actions/gated/run', { method: 'POST', ...body({ entity: { blueprint: 'account', key: 'ada' }, inputs: {}, start }) })
    for (const bad of ['tomorrow', new Date(Date.now() - 1000).toISOString(), new Date(Date.now() + 400 * 86_400_000).toISOString()]) expect((await put(bad)).status).toBe(400)
    const held = await run(await put(soon))
    expect(held).toMatchObject({ state: 'awaiting', startAt: soon })
    expect(await run(await approve('lead@example.org', held.id))).toMatchObject({ state: 'queued', retryAt: soon })
    await hub.actions.retryDue()
    await hub.actions.turns()
    expect(calls).toHaveLength(0)
    assertionsEnded = true
    await hub.db.query(`UPDATE action_runs SET start_at = now() - interval '1 second', retry_at = now() - interval '1 second' WHERE id = $1`, [held.id])
    await hub.actions.retryDue()
    await vi.waitFor(async () => expect((await hub.actions.getRun(held.id))!.state).toBe('succeeded'))
    expect(calls).toHaveLength(1)
  })

  it('is called off at its start once whoever asked may no longer run it', async () => {
    const save = (who: string) => admin('/v1/actions/later', { method: 'PUT', ...body(unlock({}, { access: { grants: [{ values: [who] }] } })) })
    expect((await save('dev@example.org')).status).toBe(200)
    const put = await run(await session('dev@example.org', '/v1/actions/later/run', { method: 'POST', ...body({ entity: { blueprint: 'account', key: 'ada' }, inputs: {}, start: new Date(Date.now() + 3_600_000).toISOString() }) }))
    expect(put.state).toBe('queued')
    expect((await save('other@example.org')).status).toBe(200)
    await hub.db.query(`UPDATE action_runs SET start_at = now() - interval '1 second', retry_at = now() - interval '1 second' WHERE id = $1`, [put.id])
    await hub.actions.retryDue()
    expect((await hub.actions.getRun(put.id))!.state).toBe('cancelled')
    expect(calls).toHaveLength(0)
  })

  it('is never started by an approval made with a token the hub made, even the approver\'s own', async () => {
    const id = await asked()
    const leadKey = (await hub.sources.issueToken('personal', 'lead agent', { owner: 'lead@example.org' })).token
    const res = await hub.app.request(`/v1/action-runs/${id}/approve`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${leadKey}` }, ...body({}) }, { surface: 'machine' })
    expect(res.status).toBe(403)
    expect((await run(await session('lead@example.org', `/v1/action-runs/${id}`))).state).toBe('awaiting')
    expect(calls).toHaveLength(0)
  })

  it('runs every run of a batch as whoever asked, on one approval', async () => {
    const res = await hub.app.request('/v1/actions/gated/batch', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await access('dev@example.org')}` }, ...body({ entities: [{ blueprint: 'account', key: 'ada' }, { blueprint: 'account', key: 'bob' }] }) }, { surface: 'machine' })
    expect(res.status).toBe(201)
    const batch = ((await res.json()) as { id: string }).id
    expect(calls).toHaveLength(0)
    expect(((await (await session('lead@example.org', `/v1/action-batches/${batch}`)).json()) as { canDecide: boolean }).canDecide).toBe(true)
    const approved = await session('lead@example.org', `/v1/action-batches/${batch}/approve`, { method: 'POST', ...body({}) })
    expect(await approved.json()).toEqual({ approved: 2, voted: 0, refused: [] })
    expect(calls.map((c) => c.url).sort()).toEqual(['/users/ada/unlock', '/users/bob/unlock'])
    expect(calls.every((c) => c.headers.authorization === 'Bearer for-api://ops/.default')).toBe(true)
    const runs = await hub.db.query<{ actor: string; decided_by: string; state: string; log: { message: string }[] }>('SELECT actor, decided_by, state, log FROM action_runs WHERE batch = $1', [batch])
    for (const r of runs.rows) {
      expect(r).toMatchObject({ actor: 'dev@example.org', decided_by: 'lead@example.org', state: 'succeeded' })
      expect(r.log.map((l) => l.message)).toContain('approved by lead@example.org; it runs as dev@example.org')
    }
  })
})

describe('a change set of runs made as a person', () => {
  it('runs every run as whoever asked, on one approval that carries no sign-in', async () => {
    const said = await tool(await access('dev@example.org'), 'propose_changes', { title: 'Unlock both', note: 'They asked on the desk', items: [{ action: 'gated', entity: 'account:ada' }, { action: 'unlock', entity: 'account:bob' }] })
    expect(said).toMatchObject({ decision: 'pending', changes: 2 })
    expect(said.next).toContain('run as the person you act for')
    const set = said.set as string
    expect(calls).toHaveLength(0)
    const approved = await session('lead@example.org', `/v1/change-sets/${set}/approve`, { method: 'POST', ...body({}) }, { accessFor: null })
    expect(approved.status).toBe(200)
    expect(await approved.json()).toMatchObject({ approved: 2, voted: 0 })
    expect(calls.map((c) => c.url).sort()).toEqual(['/users/ada/unlock', '/users/bob/unlock'])
    expect(calls.every((c) => c.headers.authorization === 'Bearer for-api://ops/.default')).toBe(true)
    expect(grants.filter((g) => g.get('assertion')).every((g) => assertionOf(g) === 'dev@example.org')).toBe(true)
    const runs = await hub.db.query<{ actor: string; decided_by: string; state: string }>('SELECT actor, decided_by, state FROM action_runs WHERE change_set = $1 ORDER BY set_index', [set])
    expect(runs.rows).toEqual([
      { actor: 'dev@example.org', decided_by: 'lead@example.org', state: 'succeeded' },
      { actor: 'dev@example.org', decided_by: 'lead@example.org', state: 'succeeded' },
    ])
  })
})

describe('a sign-in whose token for the hub has lapsed', () => {
  // A login proxy that refreshes a session may pass, beside a good ID token, an access token that no longer verifies.
  const refused = async (res: Response) => {
    expect(res.status).toBe(401)
    return (await res.json()) as { error: string; signIn?: string }
  }

  it('asks nothing of an approver, who lends the run nothing', async () => {
    const id = await signed()
    expect((await run(await approve('lead@example.org', id, { lapsed: true }))).state).toBe('succeeded')
  })

  it('sends whoever asked to sign in again before they start or approve their own, and leaves it waiting', async () => {
    const id = await asked()
    expect((await run(await approve('lead@example.org', id))).state).toBe('queued')
    expect((await refused(await start('dev@example.org', id, { lapsed: true }))).error).toBe('Starting this run needs your own sign-in, and the one your browser holds has lapsed: sign in again, then do it once more')
    expect((await run(await session('dev@example.org', `/v1/action-runs/${id}`))).canStart).toBe(true)
    expect(calls).toHaveLength(0)
    expect((await run(await start('dev@example.org', id))).state).toBe('succeeded')
  })

  it('sends a person asking for a run made as them to sign in again, and starts none', async () => {
    const before = await hub.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM action_runs WHERE action = 'unlock'`)
    expect((await refused(await ask('dev@example.org', { lapsed: true }))).error).toBe('Running this needs your own sign-in, and the one your browser holds has lapsed: sign in again, then do it once more')
    const after = await hub.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM action_runs WHERE action = 'unlock'`)
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n)
    expect(calls).toHaveLength(0)
  })

  it('still answers what needs no token of theirs', async () => {
    expect((await session('dev@example.org', '/v1/whoami', {}, { lapsed: true })).status).toBe(200)
  })
})

describe('a change set of runs made as a person that wait their turn', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ action: 'paced', entity: `account:${i % 2 ? 'bob' : 'ada'}`, inputs: { n: String(i + 1) } }))
  const states = async (set: string) => (await hub.db.query<{ state: string; decided_by: string; behalf_grant: string | null }>('SELECT state, decided_by, behalf_grant FROM action_runs WHERE change_set = $1 ORDER BY set_index', [set])).rows
  /** Proposes the set as dev's agent, approves it as lead with the API holding its first answer, then ends the token dev's agent asked with before the rest start. */
  const approvedThenEnded = async (n: number): Promise<string> => {
    const said = await tool(await access('dev@example.org'), 'propose_changes', { title: 'Unlock in turn', items: items(n) })
    expect(said).toMatchObject({ decision: 'pending', changes: n })
    const set = said.set as string
    let open!: () => void
    apiGate = new Promise((r) => (open = r))
    const approved = await session('lead@example.org', `/v1/change-sets/${set}/approve`, { method: 'POST', ...body({}) })
    expect(approved.status, await approved.clone().text()).toBe(200)
    // The first holds its turn; the rest wait it, past the approval.
    const queued = (await states(set)).filter((r) => r.state === 'queued')
    expect(queued).toHaveLength(n - 1)
    // Each holds the grant dev's request left it, sealed, never as the issuer gave it.
    expect(queued.every((r) => !!r.behalf_grant && !r.behalf_grant.includes('dev@example.org'))).toBe(true)
    assertionsEnded = true
    open()
    apiGate = null
    return set
  }

  beforeAll(async () => {
    expect((await admin('/v1/actions/paced', { method: 'PUT', ...body(unlock({}, { approval: true, concurrency: 1, inputs: { n: { type: 'string' } }, access: { grants: [{ values: ['dev@example.org', 'lead@example.org'] }] } })) })).status).toBe(200)
  })

  it('runs every item as whoever asked, though their request\'s token ended before the later ones started', async () => {
    shortLived = true
    const set = await approvedThenEnded(4)
    await vi.waitFor(async () => {
      await hub.actions.turns()
      expect((await states(set)).map((r) => r.state)).toEqual(['succeeded', 'succeeded', 'succeeded', 'succeeded'])
    }, { timeout: 15_000, interval: 100 })
    expect((await states(set)).every((r) => r.decided_by === 'lead@example.org' && r.behalf_grant === null)).toBe(true)
    expect(calls).toHaveLength(4)
    expect(calls.every((c) => c.headers.authorization === 'Bearer for-api://ops/.default')).toBe(true)
    // The later runs asked for their tokens with the grant dev's request left them, and with nothing else.
    const redeemed = grants.filter((g) => g.get('grant_type') === 'refresh_token')
    expect(redeemed.length).toBeGreaterThanOrEqual(2)
    expect(redeemed.every((g) => /^refresh-\d+-dev@example\.org$/.test(g.get('refresh_token') ?? '') && g.get('scope') === 'api://ops/.default')).toBe(true)
  })

  it('leaves the items it holds no sign-in for to whoever asked, each in its turn', async () => {
    const said = await tool(agentKey, 'propose_changes', { title: 'Unlock in turn', items: items(2) })
    const set = said.set as string
    expect((await session('lead@example.org', `/v1/change-sets/${set}/approve`, { method: 'POST', ...body({}) })).status).toBe(200)
    await hub.actions.turns()
    const ready = (await hub.db.query<{ id: string }>(`SELECT id FROM action_runs WHERE change_set = $1 AND ready_at IS NOT NULL`, [set])).rows
    expect(ready).toHaveLength(2)
    for (const { id } of ready) expect((await start('dev@example.org', id)).status).toBe(200)
    await vi.waitFor(async () => {
      await hub.actions.turns()
      expect((await states(set)).map((r) => r.state)).toEqual(['succeeded', 'succeeded'])
    }, { timeout: 15_000, interval: 100 })
    expect(calls).toHaveLength(2)
  })

  it('asks again for the items that failed, and runs them as whoever asks for the new set', async () => {
    apiAnswer = 500
    const set = await approvedThenEnded(3)
    await vi.waitFor(async () => {
      await hub.actions.turns()
      expect((await states(set)).map((r) => r.state)).toEqual(['failed', 'failed', 'failed'])
    }, { timeout: 15_000, interval: 100 })
    assertionsEnded = false
    apiAnswer = 200
    expect(((await (await session('dev@example.org', `/v1/change-sets/${set}`)).json()) as { canRetry: boolean }).canRetry).toBe(true)
    const again = await session('dev@example.org', `/v1/change-sets/${set}/retry`, { method: 'POST', ...body({}) })
    expect(again.status).toBe(201)
    const retry = ((await again.json()) as { id: string }).id
    expect((await states(retry)).map((r) => r.state)).toEqual(['awaiting', 'awaiting', 'awaiting'])
    calls.length = 0
    expect((await session('lead@example.org', `/v1/change-sets/${retry}/approve`, { method: 'POST', ...body({}) })).status).toBe(200)
    await vi.waitFor(async () => {
      await hub.actions.turns()
      expect((await states(retry)).map((r) => r.state)).toEqual(['succeeded', 'succeeded', 'succeeded'])
    }, { timeout: 15_000, interval: 100 })
    expect(calls).toHaveLength(3)
  })
})

describe('a run made as a person that nobody but its asker may run', () => {
  // Only the admin may run it. lead holds actions.approve, and needs no right to run it to say yes.
  const solo = (extra: Record<string, unknown> = {}) => unlock({}, { approval: true, selfApproval: false, batch: { max: 5 }, access: { grants: [{ values: ['admin@example.org'] }] }, ...extra })

  beforeAll(async () => {
    expect((await admin('/v1/actions/solo', { method: 'PUT', ...body(solo()) })).status).toBe(200)
  })

  it('is approved by another, where the action keeps its asker from approving, and still runs as its asker', async () => {
    const held = await run(await admin('/v1/actions/solo/run', { method: 'POST', ...body({ entity: { blueprint: 'account', key: 'ada' }, inputs: {} }) }))
    expect(held).toMatchObject({ state: 'awaiting' })
    expect((await session('admin@example.org', `/v1/action-runs/${held.id}/approve`, { method: 'POST', ...body({}) }, { roles: ['Admin'] })).status).toBe(403)
    expect((await run(await approve('lead@example.org', held.id))).state).toBe('succeeded')
    expect(grants.filter((g) => g.get('assertion')).every((g) => assertionOf(g) === 'admin@example.org')).toBe(true)
  })

  it('lets its asker approve it, signed in, when the action says nothing of self approval, and runs it as them', async () => {
    expect((await admin('/v1/actions/solo', { method: 'PUT', ...body(solo({ selfApproval: undefined })) })).status).toBe(200)
    const res = await admin('/v1/actions/solo/batch', { method: 'POST', ...body({ entities: [{ blueprint: 'account', key: 'ada' }, { blueprint: 'account', key: 'bob' }] }) })
    expect(res.status).toBe(201)
    const batch = ((await res.json()) as { id: string }).id
    expect(calls).toHaveLength(0)
    expect(((await (await admin(`/v1/action-batches/${batch}`)).json()) as { canDecide: boolean }).canDecide).toBe(true)
    const approved = await session('admin@example.org', `/v1/action-batches/${batch}/approve`, { method: 'POST', ...body({}) }, { roles: ['Admin'] })
    expect(await approved.json()).toEqual({ approved: 2, voted: 0, refused: [] })
    expect(calls.map((c) => c.url).sort()).toEqual(['/users/ada/unlock', '/users/bob/unlock'])
    expect(grants.length).toBeGreaterThan(0)
    expect(grants.every((g) => assertionOf(g) === 'admin@example.org')).toBe(true)
    const runs = await hub.db.query<{ actor: string; decided_by: string; state: string }>('SELECT actor, decided_by, state FROM action_runs WHERE batch = $1', [batch])
    for (const r of runs.rows) expect(r).toMatchObject({ actor: 'admin@example.org', decided_by: 'admin@example.org', state: 'succeeded' })
  })
})

describe('an approval record of a run made as a person', () => {
  const recordOf = async (run: string) => (await hub.reader.get({ blueprint: 'approval', key: `orrery/run/${run}` }))!
  const decideFrom = (email: string, run: string, opts?: { accessFor?: string | null; roles?: string[] }) => session(email, '/v1/actions/approve_record/run', { method: 'POST', ...body({ entity: { blueprint: 'approval', key: `orrery/run/${run}` }, inputs: {} }) }, opts)

  beforeAll(async () => {
    expect((await admin('/v1/blueprints/person', { method: 'PUT', ...body({ title: 'Person', fields: { email: { type: 'email' } }, relations: {} }) })).status).toBeLessThan(300)
    expect((await admin('/v1/access/person', { method: 'PUT', ...body({ blueprint: 'person', field: 'email' }) })).status).toBe(200)
    const pusher = (await hub.sources.issueToken('source', 'people', { source: 'seed@test' })).token
    for (const who of ['admin', 'lead', 'dev']) await hub.app.request(`/v1/ingest/entities/person/${who}`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${pusher}` }, ...body({ title: who, fields: { email: `${who}@example.org` } }) }, { surface: 'machine' })
    const approval = { title: 'Approval', fields: { decision: { type: 'enum', values: ['pending', 'approved', 'declined', 'expired'] }, requested_by: { type: 'string' }, decided_by: { type: 'string' }, reason: { type: 'markdown' }, reason_parts: { type: 'array' } }, relations: { requester: { target: 'person' }, approvers: { target: 'person', many: true } } }
    expect((await admin('/v1/blueprints/approval', { method: 'PUT', ...body(approval) })).status).toBeLessThan(300)
    expect((await admin('/v1/access/approvals', { method: 'PUT', ...body({ blueprint: 'approval' }) })).status).toBe(200)
    expect((await admin('/v1/actions/approve_record', { method: 'PUT', ...body({ title: 'Approve', blueprint: 'approval', inputs: {}, access: { everyone: true }, backend: { type: 'decide', verdict: 'approve' } }) })).status).toBe(200)
  })

  it('names who may approve it, and judges them again when the action changes', async () => {
    const id = await asked()
    const gated = (extra: Record<string, unknown> = {}) => unlock({}, { approval: true, batch: { max: 5 }, access: { rules: [{ grants: [{ values: ['dev@example.org', 'lead@example.org'] }] }, { grants: [{ values: ['outsider@example.org'] }], where: { field: '$key', op: 'eq', value: 'bob' } }] }, ...extra })
    const approvers = async () => (await recordOf(id)).relations.approvers?.map((r) => r.key).sort()
    await hub.approvals.pass()
    expect(await approvers()).toEqual(['admin', 'lead'])
    // Named approvers are the whole of who decides it: no admin beside them, and its asker once named.
    expect((await admin('/v1/actions/gated', { method: 'PUT', ...body(gated({ approvers: [{ values: ['lead@example.org', 'dev@example.org'] }] })) })).status).toBe(200)
    await hub.approvals.pass()
    expect(await approvers()).toEqual(['dev', 'lead'])
    expect((await admin('/v1/actions/gated', { method: 'PUT', ...body(gated()) })).status).toBe(200)
    await hub.approvals.pass()
    expect(await approvers()).toEqual(['admin', 'lead'])
  })

  it('says why it was asked as Markdown and part by part, a plan thing by thing', async () => {
    const planned = { items: [{ act: 'remove', kind: 'azurerm_key_vault', name: 'old' }, { act: 'add', kind: 'azurerm_key_vault', name: 'shop', parts: [{ name: 'sku', how: 'added' }] }] }
    expect((await admin('/v1/actions/planned_unlock', { method: 'PUT', ...body(unlock({}, { approval: true, inputs: { environment: { type: 'string', title: 'Environment' }, planned: { type: 'planned', title: 'Planned' } } })) })).status).toBe(200)
    const said = await tool(agentKey, 'run_action', { action: 'planned_unlock', entity: 'account:ada', inputs: { planned, environment: 'prod' } })
    expect(said.state).toBe('awaiting')
    await hub.approvals.pass()
    const { fields } = await recordOf(said.run as string)
    expect(fields.reason).toBe('Asked by: agent, for dev@example.org\n\nEnvironment: prod\n\nPlanned: Removes 1 and adds 1.')
    expect(fields.reason_parts).toEqual([{ title: 'Asked by', value: 'agent, for dev@example.org' }, { title: 'Environment', value: 'prod' }, { title: 'Planned', planned }])
    // What the backend gave only an id for is named as the catalog knows it.
    const grant = { items: [{ act: 'add', name: 'g', access: { who: { title: 'ada', id: 'ada', unnamed: 'Name not found' }, can: 'read', on: { title: 'reports' } } }] }
    const named = await tool(agentKey, 'run_action', { action: 'planned_unlock', entity: 'account:ada', inputs: { planned: grant, environment: 'prod' } })
    await hub.approvals.pass()
    const title = (await hub.reader.get({ blueprint: 'account', key: 'ada' }))!.title
    expect((await recordOf(named.run as string)).fields.reason).toBe(`Asked by: agent, for dev@example.org\n\nEnvironment: prod\n\nPlanned: Lets ${title} read reports.`)
  })

  it('is approved from its row, with no sign-in of the approver, and runs as whoever asked', async () => {
    const id = await signed()
    await hub.approvals.pass()
    const decided = await run(await decideFrom('lead@example.org', id, { accessFor: null }))
    expect(decided.state).toBe('succeeded')
    const done = await run(await session('lead@example.org', `/v1/action-runs/${id}`))
    expect(done).toMatchObject({ state: 'succeeded', by: 'dev@example.org', decidedBy: 'lead@example.org' })
    expect(calls).toHaveLength(1)
    const row = await hub.db.query<{ detail: { runsAs?: string } }>(`SELECT detail FROM changes WHERE kind = 'action.approved' AND detail->>'run' = $1`, [id])
    expect(row.rows[0]!.detail.runsAs).toBe('dev@example.org')
  })

  it('asks a portal for no sign-in of the approver, who lends the run nothing', async () => {
    const id = await asked()
    await hub.approvals.pass()
    await hub.access.saveRole('portal', { title: 'Portal', permissions: ['actions.list', 'actions.ask'] }, { admin: true, permissions: [] })
    const portal = (await hub.sources.issueToken('access', 'portal', { role: 'portal' })).token
    const read = await hub.app.request('/v1/mine/approvals?for=lead@example.org&rows=50', { headers: { authorization: `Bearer ${portal}` } }, { surface: 'machine' })
    const actions = ((await read.json()) as MyApprovals).rows!.find((r) => r.key === `orrery/run/${id}`)!.actions
    expect(actions).toMatchObject([{ id: 'approve_record' }])
    expect(actions[0]!.ownSignIn).toBeUndefined()
  })
})

/** An agent the person connects through the hub's own sign-in, approved in their browser: the token the hub made it, and the grant's id. */
async function connect(email: string, opts: { accessFor?: string | null } = {}): Promise<{ token: string; grant: string }> {
  const redirect = 'http://localhost:51234/callback'
  const reg = await hub.app.request('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, ...body({ client_name: 'Claude Code', redirect_uris: [redirect] }) }, { surface: 'machine' })
  const client = ((await reg.json()) as { client_id: string }).client_id
  const verifier = randomUUID() + randomUUID()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const fields = { client_id: client, redirect_uri: redirect, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's', decision: 'allow' }
  const theirs: Record<string, string> = opts.accessFor === null ? {} : { 'x-forwarded-access-token': await access(opts.accessFor ?? email) }
  // The page says which APIs the agent will call as them, from this approval.
  const page = await hub.app.request(`/oauth/authorize?${new URLSearchParams(fields)}`, { headers: { authorization: `Bearer ${await id(email)}`, ...theirs } }, { surface: 'session' })
  expect(await page.text()).toContain('calls <strong>ops</strong> calls it as you, from this approval')
  const approved = await hub.app.request('/oauth/authorize', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:8080', authorization: `Bearer ${await id(email)}`, ...theirs }, body: new URLSearchParams(fields).toString() }, { surface: 'session' })
  expect(approved.status).toBe(303)
  const code = new URL(approved.headers.get('location')!).searchParams.get('code')!
  const issued = await hub.app.request('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri: redirect }).toString() }, { surface: 'machine' })
  const token = ((await issued.json()) as { access_token: string }).access_token
  const grant = (await hub.db.query<{ id: string }>(`SELECT g.id FROM oauth_grants g JOIN agents a ON a.id = g.agent WHERE a.owner = $1 ORDER BY g.created_at DESC LIMIT 1`, [email])).rows[0]!.id
  return { token, grant }
}

describe('an agent connected through the hub\'s own sign-in', () => {
  it('keeps the person\'s sign-in from their approval, and runs an action made as them with it', async () => {
    // Tokens that end at once, so the run asks with the grant itself rather than one kept from the approval.
    shortLived = true
    const agent = await connect('dev@example.org')
    // The approval traded the person's own token for a grant that lasts, and kept it, sealed, with the agent.
    const held = grants.find((g) => g.get('scope') === 'api://ops/.default offline_access')!
    expect(assertionOf(held)).toBe('dev@example.org')
    const kept = (await hub.db.query<{ behalf: Record<string, string> }>('SELECT behalf FROM oauth_grants WHERE id = $1', [agent.grant])).rows[0]!.behalf
    expect(Object.keys(kept)).toEqual(['ops'])
    expect(JSON.stringify(kept)).not.toContain('refresh-')
    const before = grants.length
    // The agent's own request carries no token of the person's: the run is called from the grant their approval left.
    const said = await tool(agent.token, 'run_action', { action: 'unlock', entity: 'account:ada' })
    expect(said.state).toBe('succeeded')
    expect(calls.at(-1)).toMatchObject({ url: '/users/ada/unlock' })
    expect(calls.at(-1)!.headers.authorization).toBe('Bearer for-api://ops/.default')
    expect(grants.slice(before).map((g) => g.get('grant_type'))).toEqual(['refresh_token'])
    // The issuer turned the grant over, and the agent keeps the new one.
    const turned = (await hub.db.query<{ behalf: Record<string, string> }>('SELECT behalf FROM oauth_grants WHERE id = $1', [agent.grant])).rows[0]!.behalf
    expect(turned.ops).not.toBe(kept.ops)
  })

  it('calls nothing for an agent its person connected without a sign-in to keep', async () => {
    const agent = await connect('dev@example.org', { accessFor: null })
    const said = await tool(agent.token, 'run_action', { action: 'unlock', entity: 'account:ada' })
    expect(said).toMatchObject({ state: 'queued', start: `http://localhost:8080/actions/runs/${said.run as string}` })
    expect((said.log as string[]).at(-1)).toContain('the agent that asked holds no sign-in of theirs for "ops": connect the agent again')
    expect(calls).toHaveLength(0)
  })

  it('leaves its sign-in with a run that waits, which runs as them once another approves it', async () => {
    shortLived = true
    const agent = await connect('dev@example.org')
    const id = await asked(agent.token)
    expect((await hub.db.query(`SELECT 1 FROM action_runs WHERE id = $1 AND behalf_grant IS NOT NULL`, [id])).rowCount).toBe(1)
    expect((await run(await approve('lead@example.org', id, { accessFor: null }))).state).toBe('succeeded')
    expect(calls).toHaveLength(1)
    // A run withdrawn keeps nothing.
    const other = await asked(agent.token)
    await tool(agent.token, 'withdraw_run', { id: other })
    expect((await hub.db.query(`SELECT 1 FROM action_runs WHERE id = ANY($1) AND behalf_grant IS NOT NULL`, [[id, other]])).rowCount).toBe(0)
  })

  it('stops calling as the person once the agent is disconnected', async () => {
    const agent = await connect('dev@example.org')
    const theirs = (await hub.db.query<{ agent: string }>('SELECT agent FROM oauth_grants WHERE id = $1', [agent.grant])).rows[0]!.agent
    expect((await session('dev@example.org', `/v1/me/agents/${theirs}`, { method: 'DELETE' })).status).toBeLessThan(300)
    const res = await hub.app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${agent.token}` }, ...body({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_action', arguments: { action: 'unlock', entity: 'account:ada' } } }) }, { surface: 'machine' })
    expect(res.status).toBe(401)
    expect(calls).toHaveLength(0)
  })
})

describe('an action only agents run', () => {
  const agentsOnly = () => unlock({}, { title: 'Look up an account', agents: true, access: { everyone: true } })

  it('is marked through the action API and read back', async () => {
    expect((await admin('/v1/actions/lookup', { method: 'PUT', ...body(agentsOnly()) })).status).toBe(200)
    const read = (await (await admin('/v1/actions/lookup')).json()) as { agents?: boolean }
    expect(read.agents).toBe(true)
    const both = await admin('/v1/actions/both', { method: 'PUT', ...body(unlock({}, { agents: true, people: true })) })
    expect(both.status).toBe(400)
    expect(await both.text()).toContain('people: true says only a person does')
  })

  it('is offered to no person by hand, and refused from their browser', async () => {
    expect((await admin('/v1/actions/lookup', { method: 'PUT', ...body(agentsOnly()) })).status).toBe(200)
    const listed = (await (await session('dev@example.org', '/v1/actions')).json()) as { actions: { id: string; canRun: boolean; agents?: boolean }[] }
    // Its page says their agent runs it; nothing gives them a form.
    expect(listed.actions.find((a) => a.id === 'lookup')).toMatchObject({ canRun: false, agents: true })
    expect(((await (await session('dev@example.org', '/v1/actions/lookup')).json()) as { canRun: boolean }).canRun).toBe(false)
    const entity = (await (await session('dev@example.org', '/v1/entities/account/ada')).json()) as { entity?: { actions?: string[] }; actions?: string[] }
    const onIt = entity.entity?.actions ?? entity.actions ?? []
    expect(onIt).toContain('unlock')
    expect(onIt).not.toContain('lookup')
    const refused = await ask('dev@example.org', undefined, 'lookup')
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain('run by agents: ask your agent to run it for you')
    const batch = await session('dev@example.org', '/v1/actions/lookup/batch', { method: 'POST', ...body({ entities: [{ blueprint: 'account', key: 'ada' }], inputs: {} }) })
    expect(batch.status).toBe(403)
    expect(calls).toHaveLength(0)
  })

  it('is listed to an agent and run by it as the person, from the sign-in its approval kept', async () => {
    expect((await admin('/v1/actions/lookup', { method: 'PUT', ...body(agentsOnly()) })).status).toBe(200)
    const agent = await connect('dev@example.org')
    const listed = (await tool(agent.token, 'list_actions', { blueprint: 'account' })) as unknown as { id: string; agents?: boolean }[]
    expect(listed.find((a) => a.id === 'lookup')).toMatchObject({ agents: true })
    const said = await tool(agent.token, 'run_action', { action: 'lookup', entity: 'account:bob' })
    expect(said.state).toBe('succeeded')
    expect(calls.at(-1)).toMatchObject({ url: '/users/bob/unlock' })
    expect(calls.at(-1)!.headers.authorization).toBe('Bearer for-api://ops/.default')
    // Its run's page stays readable to the person.
    const page = await session('dev@example.org', `/v1/action-runs/${said.run as string}`)
    expect(page.status).toBe(200)
    // An agent signed in at the issuer runs it too, with the person's own token.
    const direct = await tool(await access('dev@example.org'), 'run_action', { action: 'lookup', entity: 'account:ada' })
    expect(direct.state).toBe('succeeded')
  })
})

describe('the delegates a hub is set up with', () => {
  it('reads them, and refuses one that is not https', () => {
    expect(parseDelegates(undefined)).toEqual({})
    expect(parseDelegates('{"ops":{"scope":"s","urls":["https://ops.example.org/"]}}')).toEqual({ ops: { scope: 's', urls: ['https://ops.example.org/'] } })
    expect(() => parseDelegates('{"ops":{"scope":"s","urls":["http://ops.example.org/"]}}')).toThrow(/https/)
    expect(() => parseDelegates('nope')).toThrow(/JSON/)
  })

  it('keeps a token for the same person and asks again for another', async () => {
    let asked = 0
    const dir = mkdtempSync(join(tmpdir(), 'orrery-'))
    writeFileSync(join(dir, 'token'), 't')
    const behalf = new Behalf({ ops: { scope: 's', urls: ['https://ops.example.org/'] } }, { tenantId: 't', clientId: 'c', tokenFile: join(dir, 'token'), authorityHost: 'https://login.example.com/' }, boxIn(dir), async () => new Response(JSON.stringify({ access_token: `t${++asked}`, expires_in: 3600 })))
    const url = 'https://ops.example.org/x'
    expect(await askingAs('a@example.org', 'tok-a', () => behalf.tokenFor('ops', 'a@example.org', url))).toBe('t1')
    expect(await askingAs('A@example.org', 'tok-a', () => behalf.tokenFor('ops', 'a@example.org', url))).toBe('t1')
    expect(await askingAs('b@example.org', 'tok-b', () => behalf.tokenFor('ops', 'b@example.org', url))).toBe('t2')
    await expect(askingAs('b@example.org', 'tok-b', () => behalf.tokenFor('ops', 'a@example.org', url))).rejects.toBeInstanceOf(BehalfError)
    await expect(behalf.tokenFor('ops', 'a@example.org', url)).rejects.toThrow(/own signed-in request, or an agent they connected/)
    await expect(askingAs('a@example.org', 'tok-a', () => behalf.tokenFor('nope', 'a@example.org', url))).rejects.toThrow(/not set up/)
  })

  it('calls a delegate at the places it lists and nowhere that only starts the same', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orrery-'))
    writeFileSync(join(dir, 'token'), 't')
    const behalf = new Behalf({ ops: { scope: 's', urls: ['https://ops.example.org/api'] } }, { tenantId: 't', clientId: 'c', tokenFile: join(dir, 'token'), authorityHost: 'https://login.example.com/' }, boxIn(dir), async () => new Response(JSON.stringify({ access_token: 'theirs', expires_in: 3600 })))
    const at = (url: string) => askingAs('a@example.org', 'tok-a', () => behalf.tokenFor('ops', 'a@example.org', url))
    for (const url of ['https://ops.example.org/api', 'https://ops.example.org/api/x?y=1']) expect(await at(url)).toBe('theirs')
    for (const url of ['https://ops.example.org/apis', 'https://ops.example.org/api/../admin', 'https://ops.example.org.example.net/api', 'https://a@ops.example.org/api/x']) await expect(at(url), url).rejects.toBeInstanceOf(BehalfError)
    expect(behalf.place('ops', '/api/x')).toBe('https://ops.example.org/api/x')
    expect(behalf.place('ops', '/apis')).toBeNull()
  })

  it('keeps a grant from a signed-in approval, and asks with it outside any request, for that person alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orrery-'))
    writeFileSync(join(dir, 'token'), 't')
    let clock = 0
    const asked: URLSearchParams[] = []
    const behalf = new Behalf({ ops: { scope: 's', urls: ['https://ops.example.org/'] } }, { tenantId: 't', clientId: 'c', tokenFile: join(dir, 'token'), authorityHost: 'https://login.example.com/' }, boxIn(dir), async (_url, init) => {
      const form = new URLSearchParams(String(init.body))
      asked.push(form)
      return new Response(JSON.stringify({ access_token: `t${asked.length}`, expires_in: 120, ...(form.get('scope')?.includes('offline_access') || form.get('grant_type') === 'refresh_token' ? { refresh_token: `refresh-${asked.length}` } : {}) }))
    }, () => clock)
    const url = 'https://ops.example.org/x'
    await expect(behalf.hold('ops', 'a@example.org')).rejects.toThrow(/own signed-in request/)
    const held = (await askingAs('a@example.org', 'tok-a', () => behalf.hold('ops', 'a@example.org')))!
    expect(asked[0]!.get('scope')).toBe('s offline_access')
    // A '-' is never in the box's base64, so this cannot match by chance.
    expect(held).not.toContain('refresh-1')
    // The same request holds the same grant for every run it approves.
    expect(await askingAs('a@example.org', 'tok-a', () => behalf.hold('ops', 'a@example.org'))).toBe(held)
    expect(asked).toHaveLength(1)
    // Long after the approval, with no request under way and the first token ended, the grant asks for a fresh one.
    clock = 10 * 60_000
    expect(await behalf.tokenFor('ops', 'a@example.org', url, held)).toBe('t2')
    expect(Object.fromEntries(asked[1]!)).toEqual(({ grant_type: 'refresh_token', refresh_token: 'refresh-1', scope: 's', client_id: 'c', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: 't' }))
    await expect(behalf.tokenFor('ops', 'b@example.org', url, held)).rejects.toThrow(/a@example.org's/)
    await expect(behalf.tokenFor('ops', 'a@example.org', 'https://elsewhere.example.org/x', held)).rejects.toThrow(/may not be called at/)
    await expect(behalf.tokenFor('ops', 'a@example.org', url, 'not-sealed')).rejects.toThrow(/cannot be read/)
  })
})

function boxIn(dir: string): SecretBox {
  return SecretBox.load(undefined, dir, createLogger('test'))
}
