import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { MyApprovals } from '../shared/api.ts'
import type { Action, ActionRun } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { idTokenVerifier } from './signin.ts'

// ORY-2004: a member offers its approvals to the estate's inbox with one grant. The hub opens the member's row actions
// to each record's approvers, keeps them for people, and running one calls the member as the person who acted. The
// member here is a fake one that pushes and is called exactly as Vantage's catalog push and decide endpoint are.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const ISSUER = 'https://login.example.com/tenant/v2.0'
const AUDIENCE = 'orrery-login-proxy'
const SCOPE = 'access_as_user'
const STEWARD = 'steward@example.org'
const OTHER = 'other@example.org'
const ADMIN = 'admin@example.org'
const INBOX = 'it_approval'
const KEY = 'member/acme/proposal/PLAN-7'

let hub: Hub
let issuer: Server
let member: Server
let memberUrl: string
let sign: (claims: Record<string, unknown>) => Promise<string>
let memberToken: string
const calls: { url: string; headers: IncomingHttpHeaders; body: string }[] = []
const kept: Record<string, string | undefined> = {}

const listen = (server: Server) => new Promise<string>((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`)))
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const json = async <T = Record<string, unknown>>(r: Response): Promise<T> => (await r.json()) as T
/** A signed-in request, with the person's access token for the hub beside the ID token, as the login proxy passes it. */
const session = async (email: string, path: string, init: RequestInit = {}, roles = ['User']) =>
  hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${await sign({ email, roles })}`, 'x-forwarded-access-token': await sign({ email, roles, scp: SCOPE }) } }, { surface: 'session' })
const admin = (path: string, init?: RequestInit) => session(ADMIN, path, init, ['Admin'])
/** The member's own calls to the hub, with its source token. */
const asMember = (method: string, path: string, payload?: unknown) => Promise.resolve(hub.app.request(path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${memberToken}` }, ...(payload === undefined ? {} : body(payload)) }, { surface: 'machine' }))

/** The row actions the member declares, as Vantage's push declares them (`approvalActions`). */
const memberAction = (verdict: 'approve' | 'decline', extra: Record<string, unknown> = {}) => ({
  id: `member_${verdict}`,
  title: verdict === 'approve' ? 'Approve' : 'Decline',
  description: 'Decide an item that waits in the member, as yourself.',
  blueprint: INBOX,
  where: { field: 'source', op: 'eq', value: 'member' },
  listed: false,
  inputs: { note: { type: 'text', title: 'Note', required: verdict === 'decline' } },
  backend: { type: 'webhook', url: `${memberUrl}/api/v1/approvals/decide`, method: 'POST', onBehalf: 'member', finish: 'answer', body: { key: '{{ entity.key }}', decision: verdict, note: '{{ inputs.note }}' } },
  ...extra,
})
/** One push of the member's approvals: a snapshot of its scope, as Vantage's `pushCatalog` sends it. */
const push = async (records: { key: string; approvers: string[] }[]) => {
  const offer = await asMember('PUT', '/v1/ingest/blueprints', { blueprints: [{ id: INBOX, title: 'Approval', fields: { source: { type: 'enum', title: 'Decided in', values: ['member'] }, reason: { type: 'markdown', title: 'Reason' } } }] })
  expect(offer.status, await offer.clone().text()).toBe(200)
  const run = await json<{ id: string }>(await asMember('POST', '/v1/ingest/runs', { mode: 'snapshot', scope: 'member/acme', write: 'upsert' }))
  const sent = await asMember('PUT', `/v1/ingest/runs/${run.id}/entities`, { entities: records.map((r) => ({ blueprint: INBOX, key: r.key, title: 'PLAN-7 Move the queue', fields: { source: 'member', decision: 'pending', reason: 'Accept or decline the plan change PLAN-7.' }, relations: { requester: null, approvers: r.approvers } })) })
  expect(sent.status, await sent.clone().text()).toBe(200)
  expect((await json<{ rejected?: unknown[] }>(sent)).rejected ?? []).toEqual([])
  expect((await asMember('POST', `/v1/ingest/runs/${run.id}/commit`)).status).toBe(200)
}
const decide = (email: string, verdict: 'approve' | 'decline', note: string) => session(email, `/v1/actions/member_${verdict}/run`, { method: 'POST', ...body({ entity: { blueprint: INBOX, key: KEY }, inputs: { note } }) })

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt().setJti(randomUUID()).setExpirationTime('5m').sign(privateKey)
  // The issuer trades the person's token for one made for the member in their name.
  issuer = createServer((req, res) => {
    let text = ''
    req.on('data', (chunk: Buffer) => (text += chunk.toString()))
    req.on('end', () => {
      const asked = new URLSearchParams(text)
      const person = JSON.parse(Buffer.from((asked.get('assertion') ?? '..').split('.')[1]!, 'base64url').toString()) as { email: string }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: `member-token-for-${person.email}`, expires_in: 3600 }))
    })
  })
  // The member's decide endpoint: it decides by its own rules, as the person the token names.
  member = createServer((req, res) => {
    let text = ''
    req.on('data', (chunk: Buffer) => (text += chunk.toString()))
    req.on('end', () => {
      calls.push({ url: req.url ?? '', headers: req.headers, body: text })
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'PLAN-7 accepted' }))
    })
  })
  const issuerUrl = await listen(issuer)
  memberUrl = await listen(member)
  const dir = mkdtempSync(join(tmpdir(), 'orrery-'))
  writeFileSync(join(dir, 'token'), 'the-pods-projected-token\n')
  for (const [k, v] of Object.entries({ AZURE_TENANT_ID: 'tenant', AZURE_CLIENT_ID: 'hub-app', AZURE_FEDERATED_TOKEN_FILE: join(dir, 'token'), AZURE_AUTHORITY_HOST: issuerUrl })) {
    kept[k] = process.env[k]
    process.env[k] = v
  }
  // What an estate configures: the member's decide address as a delegate.
  const config = loadConfig({ DATABASE_URL, DATA_DIR: dir, AUTH_MODE: 'proxy', AUTH_ISSUER: ISSUER, AUTH_AUDIENCE: AUDIENCE, AUTH_API_SCOPE: SCOPE, AUTH_DELEGATES: JSON.stringify({ member: { scope: 'api://member/.default', urls: [`${memberUrl}/api/v1/approvals/decide`] } }) })
  hub = await createHub(config, 'test', { reset: true, idTokens: idTokenVerifier(ISSUER, AUDIENCE, createLocalJWKSet({ keys: [jwk] }), SCOPE) })
  for (const who of [STEWARD, OTHER]) expect((await session(who, '/v1/whoami')).status).toBe(200)
  // The estate's people, keyed by address, and its inbox, with who asked and who decides as relations to them.
  expect((await admin('/v1/blueprints/person', { method: 'PUT', ...body({ title: 'Person', fields: {}, relations: {} }) })).status).toBeLessThan(300)
  expect((await admin('/v1/access/person', { method: 'PUT', ...body({ blueprint: 'person' }) })).status).toBe(200)
  expect((await admin(`/v1/blueprints/${INBOX}`, { method: 'PUT', ...body({ title: 'Approval', fields: { decision: { type: 'enum', values: ['pending', 'approved', 'declined', 'expired'] } }, relations: { requester: { target: 'person' }, approvers: { target: 'person', many: true } } }) })).status).toBeLessThan(300)
  expect((await admin('/v1/access/approvals', { method: 'PUT', ...body({ blueprint: INBOX }) })).status).toBe(200)
  await hub.sources.save('people', { title: 'People', class: 'pusher', blueprints: ['person'], deleteGrant: [], cadence: null })
  const people = (await hub.sources.issueToken('source', 'people', { source: 'people' })).token
  for (const who of [STEWARD, OTHER]) await hub.app.request(`/v1/ingest/entities/person/${who}`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${people}` }, ...body({ title: who }) }, { surface: 'machine' })
  // The member's source: registered for its own kinds only.
  await hub.sources.save('member', { title: 'The member', class: 'pusher', blueprints: ['member_document'], deleteGrant: [], cadence: null })
  memberToken = (await hub.sources.issueToken('source', 'member', { source: 'member' })).token
})

afterAll(async () => {
  for (const [k, v] of Object.entries(kept)) if (v === undefined) delete process.env[k]
  else process.env[k] = v
  issuer.close()
  member.close()
  await hub.close()
})

beforeEach(() => {
  calls.length = 0
})

describe('a member without the approvals grant', () => {
  it('may neither write the inbox nor declare its actions', async () => {
    const offer = await asMember('PUT', '/v1/ingest/blueprints', { blueprints: [{ id: INBOX, title: 'Approval', fields: {} }] })
    expect((await json<{ rejected: unknown[] }>(offer)).rejected).toHaveLength(1)
    expect((await asMember('PUT', '/v1/actions/member_approve', memberAction('approve'))).status).toBe(403)
  })

  it('is given the grant by an admin alone', async () => {
    const member = hub.sources.get('member')!
    const own = await session(STEWARD, '/v1/sources/member', { method: 'PUT', ...body({ title: member.title, class: member.class, blueprints: member.blueprints, approvals: true }) })
    expect(own.status).toBe(403)
    const granted = await admin('/v1/sources/member', { method: 'PUT', ...body({ title: member.title, class: member.class, blueprints: member.blueprints, approvals: true }) })
    expect(granted.status, await granted.clone().text()).toBe(200)
    expect(hub.sources.get('member')?.approvals).toBe(true)
  })
})

describe('a member with the approvals grant', () => {
  beforeAll(async () => {
    if (!hub.sources.get('member')?.approvals) await hub.sources.save('member', { title: 'The member', class: 'pusher', blueprints: ['member_document'], deleteGrant: [], cadence: null, approvals: true })
    for (const verdict of ['approve', 'decline'] as const) {
      const put = await asMember('PUT', `/v1/actions/member_${verdict}`, memberAction(verdict))
      expect(put.status, await put.clone().text()).toBe(200)
    }
    await push([{ key: KEY, approvers: [STEWARD] }])
  })

  it('declares actions on the inbox alone, and never says who runs them', async () => {
    const elsewhere = await asMember('PUT', '/v1/actions/member_other', { ...memberAction('approve'), id: 'member_other', blueprint: 'person', where: undefined })
    expect(elsewhere.status).toBe(403)
    expect(await elsewhere.text()).toContain('approvals blueprint')
    expect((await asMember('PUT', '/v1/actions/member_approve', memberAction('approve', { access: { everyone: true } }))).status).toBe(403)
  })

  it('has its actions opened by the hub to each record\'s approvers, for people alone, off the Self-service page', () => {
    const action = hub.actions.get('member_approve') as Action
    expect(action).toMatchObject({ people: true, listed: false, access: { rules: [{ where: { relation: 'approvers', target: '@me' } }] } })
  })

  it('lists its records in the inbox, in its own words, waiting for the approvers they name', async () => {
    const record = await hub.reader.get({ blueprint: INBOX, key: KEY })
    expect(record).toMatchObject({ title: 'PLAN-7 Move the queue', fields: { source: 'member', decision: 'pending', reason: 'Accept or decline the plan change PLAN-7.' } })
    expect(record!.relations.approvers?.map((r) => r.key)).toEqual([STEWARD])
    expect(await json<MyApprovals>(await session(STEWARD, '/v1/mine/approvals'))).toEqual({ blueprint: INBOX, waiting: 1 })
    expect(await json<MyApprovals>(await session(OTHER, '/v1/mine/approvals'))).toEqual({ blueprint: INBOX, waiting: 0 })
  })

  it('is listed for its approver to a portal that reads for people, with the row actions they may run on it', async () => {
    await hub.access.saveRole('portal', { title: 'Portal', permissions: ['actions.list', 'actions.ask'] }, { admin: true, permissions: [] })
    const portal = (await hub.sources.issueToken('access', 'portal', { role: 'portal' })).token
    const read = (path: string, token = portal) => Promise.resolve(hub.app.request(path, { headers: { authorization: `Bearer ${token}` } }, { surface: 'machine' }))
    const mine = await json<MyApprovals>(await read(`/v1/mine/approvals?for=${STEWARD}&rows=5`))
    expect(mine).toMatchObject({ blueprint: INBOX, waiting: 1, rows: [{ key: KEY, title: 'PLAN-7 Move the queue', fields: { source: 'member', decision: 'pending' }, requester: null }] })
    expect(mine.rows![0]!.actions.map((a) => a.id).sort()).toEqual(['member_approve', 'member_decline'])
    expect(mine.rows![0]!.actions.find((a) => a.id === 'member_decline')!.inputs.note).toMatchObject({ type: 'text', required: true })
    expect(await json<MyApprovals>(await read(`/v1/mine/approvals?for=${OTHER}&rows=5`))).toEqual({ blueprint: INBOX, waiting: 0, rows: [] })
    expect(await json<MyApprovals>(await read(`/v1/mine/approvals?for=${STEWARD}`))).toEqual({ blueprint: INBOX, waiting: 1 })
    const viewer = (await hub.sources.issueToken('access', 'bot', { role: 'viewer' })).token
    expect((await read(`/v1/mine/approvals?for=${STEWARD}&rows=5`, viewer)).status).toBe(403)
  })

  it('is decided from the record by its approver, calling the member as them', async () => {
    const res = await decide(STEWARD, 'approve', 'Looks right')
    expect(res.status, await res.clone().text()).toBe(201)
    const run = await json<ActionRun>(res)
    expect(run).toMatchObject({ state: 'succeeded', by: STEWARD })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('/api/v1/approvals/decide')
    expect(calls[0]!.headers.authorization).toBe(`Bearer member-token-for-${STEWARD}`)
    expect(JSON.parse(calls[0]!.body)).toEqual({ key: KEY, decision: 'approve', note: 'Looks right' })
  })

  it('is refused to someone the record does not name', async () => {
    const res = await decide(OTHER, 'decline', 'Not mine')
    // As a run on nothing is: the record is not one the action runs on for them.
    expect(res.status, await res.clone().text()).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('is refused to the approver\'s agent: only a person decides', async () => {
    const key = (await hub.sources.issueToken('personal', 'claude-code', { owner: STEWARD })).token
    const res = await hub.app.request('/v1/actions/member_approve/run', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, ...body({ entity: { blueprint: INBOX, key: KEY }, inputs: { note: 'by my agent' } }) }, { surface: 'machine' })
    expect(res.status).toBe(403)
    expect(await res.text()).toContain('reserved for people')
    expect(calls).toHaveLength(0)
  })

  it('leaves the inbox when the member\'s next push no longer holds it', async () => {
    await push([])
    expect(await json<MyApprovals>(await session(STEWARD, '/v1/mine/approvals'))).toEqual({ blueprint: INBOX, waiting: 0 })
  })
})
