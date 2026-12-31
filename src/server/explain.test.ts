import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ActionRun } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { idTokenVerifier } from './signin.ts'

// An estate whose apps share one sign-in: a person's token for the hub is one for its Vantage too.
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const ISSUER = 'https://login.example.com/tenant/v2.0'
const AUDIENCE = 'estate-app'
const SCOPE = 'access_as_user'
const LEAD = 'lead@example.org'

let hub: Hub
let vantage: Server
let sign: (claims: Record<string, unknown>) => Promise<string>
const calls: { method: string; url: string; bearer: string; body: Record<string, unknown> | null }[] = []
let answer: { status: number; body: unknown }
let run: ActionRun

const session = async (email: string, path: string, init: RequestInit = {}, token: string | null | undefined = undefined) => {
  const roles = ['Admin']
  const theirs = token === undefined ? await sign({ email, roles, scp: SCOPE }) : token
  return hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${await sign({ email, roles })}`, ...(theirs ? { 'x-forwarded-access-token': theirs } : {}) } }, { surface: 'session' })
}
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })
const planned = {
  why: 'Sign-ins need room.',
  where: { name: 'prod', live: true },
  items: [
    { act: 'remove', kind: 'store', name: 'exports', title: 'Old exports', code: 'password = "hunter2"' },
    { act: 'add', kind: 'grant', name: 'reads', code: 'secret', access: { who: { title: 'shop-web', id: '1111-2222' }, can: 'read the secrets in', on: { title: 'shop-keys', id: '3333-4444' } } },
  ],
  edits: [{ title: 'cache.tf', says: 'its size', code: '+ secret' }],
}

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt().setJti(randomUUID()).setExpirationTime('5m').sign(privateKey)
  vantage = createServer((req, res) => {
    let text = ''
    req.on('data', (chunk: Buffer) => (text += chunk.toString()))
    req.on('end', () => {
      calls.push({ method: req.method!, url: req.url!, bearer: req.headers.authorization ?? '', body: text ? (JSON.parse(text) as Record<string, unknown>) : null })
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body))
    })
  })
  await new Promise<void>((r) => vantage.listen(0, '127.0.0.1', r))
  const at = `http://127.0.0.1:${(vantage.address() as AddressInfo).port}`
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), PUBLIC_URL: 'https://orrery.example.org', AUTH_MODE: 'proxy', AUTH_ISSUER: ISSUER, AUTH_AUDIENCE: AUDIENCE, AUTH_API_SCOPE: SCOPE, AUTH_DELEGATES: JSON.stringify({ vantage: { scope: `api://${AUDIENCE}/${SCOPE}`, urls: [`${at}/api/v1/approvals/`] } }) })
  hub = await createHub(config, 'test', { reset: true, idTokens: idTokenVerifier(ISSUER, AUDIENCE, createLocalJWKSet({ keys: [jwk] }), SCOPE) })
  const saved = await session(LEAD, '/v1/actions/apply', { method: 'PUT', body: JSON.stringify({ title: 'Apply infrastructure', description: 'Applies a plan.', inputs: { plan: { type: 'planned', title: 'Plan' } }, access: { everyone: true }, approval: true, backend: { type: 'caller' } }) })
  expect(saved.status, await saved.clone().text()).toBe(200)
  const asked = await session('ada@example.org', '/v1/actions/apply/run', post({ inputs: { plan: planned }, work: ['https://work.example.org/i/SHOP-42'], why: 'Before the spring sale.' }))
  run = (await asked.json()) as ActionRun
  expect(run.state).toBe('awaiting')
})

afterAll(async () => {
  vantage.close()
  await hub.close()
})

beforeEach(() => {
  calls.length = 0
  answer = { status: 200, body: { more: 'https://vantage.example.org/go/ask' } }
})

describe('Explain with Sprout on a waiting run', () => {
  it('is offered, and asked of Vantage as the reader with their own token and only what their page shows', async () => {
    const token = await sign({ email: LEAD, roles: ['Admin'], scp: SCOPE })
    expect(((await (await session(LEAD, `/v1/action-runs/${run.id}`)).json()) as { explains?: boolean }).explains).toBe(true)
    answer = { status: 200, body: { ask: 'a 1', more: 'https://vantage.example.org/go/ask' } }
    const res = await session(LEAD, `/v1/action-runs/${run.id}/explain`, post({ press: true }), token)
    expect(await res.json()).toEqual({ ask: 'a 1', more: 'https://vantage.example.org/go/ask' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/v1/approvals/explain', bearer: `Bearer ${token}` })
    expect(calls[0]!.body).toMatchObject({ key: `orrery/run/${run.id}`, press: true, page: `https://orrery.example.org/actions/runs/${run.id}`, change: { title: 'Apply infrastructure', why: 'Before the spring sale.', work: ['https://work.example.org/i/SHOP-42'], planned: { where: { name: 'prod' }, edits: [{ title: 'cache.tf', says: 'its size' }] } } })
    // The backend's own text of each change, and the ids things live under, stay in the hub.
    expect(JSON.stringify(calls[0]!.body)).not.toMatch(/hunter2|secret"|1111|3333|"code"/)
    const said = { said: { lead: ['A story of ', { title: 'SHOP-42 (Stay signed in)', url: 'https://work.example.org/i/SHOP-42' }], pick: ['A yes does it.'] }, at: '2026-01-05T15:00:00Z' }
    answer = { status: 200, body: said }
    expect(await (await session(LEAD, `/v1/action-runs/${run.id}/explain/a%201`)).json()).toEqual(said)
    expect(calls[1]).toMatchObject({ method: 'GET', url: '/api/v1/approvals/explain/a%201' })
  })

  it('writes nothing on a look', async () => {
    await session(LEAD, `/v1/action-runs/${run.id}/explain`, post({}))
    expect(calls[0]!.body).toMatchObject({ press: false })
  })

  it('is neither offered nor asked without a sign-in of the reader\'s own', async () => {
    expect(((await (await session(LEAD, `/v1/action-runs/${run.id}`, {}, null)).json()) as { explains?: boolean }).explains).toBeUndefined()
    expect((await session(LEAD, `/v1/action-runs/${run.id}/explain`, post({ press: true }), null)).status).toBe(403)
    // Someone else's token beside the session is never used.
    expect((await session(LEAD, `/v1/action-runs/${run.id}/explain`, post({ press: true }), await sign({ email: 'ada@example.org', scp: SCOPE }))).status).toBe(401)
    expect(calls).toHaveLength(0)
  })

  it('passes on Vantage\'s no, and says plainly when Vantage does not answer', async () => {
    const press = async () => {
      const res = await session(LEAD, `/v1/action-runs/${run.id}/explain`, post({ press: true }))
      return { status: res.status, ...((await res.json()) as { error: string }) }
    }
    answer = { status: 403, body: { error: 'an admin turned Sprout off for you' } }
    expect(await press()).toEqual({ status: 403, error: 'an admin turned Sprout off for you' })
    for (const bad of [{ status: 500, body: {} }, { status: 401, body: { error: 'who?' } }, { status: 200, body: { said: 'a string' } }]) {
      answer = bad
      expect(await press()).toEqual({ status: 502, error: 'Vantage did not answer, so Sprout cannot explain this now. Nothing on the page changed.' })
    }
    // The approval stands without it.
    expect((await session(LEAD, `/v1/action-runs/${run.id}`)).status).toBe(200)
  })

  it('is no longer offered once the run is decided', async () => {
    expect((await session(LEAD, `/v1/action-runs/${run.id}/approve`, post({}))).status).toBe(200)
    expect(((await (await session(LEAD, `/v1/action-runs/${run.id}`)).json()) as { explains?: boolean }).explains).toBeUndefined()
    expect((await session(LEAD, `/v1/action-runs/${run.id}/explain`, post({ press: true }))).status).toBe(403)
    expect(calls).toHaveLength(0)
  })
})
