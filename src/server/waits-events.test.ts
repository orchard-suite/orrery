import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig, parseProductTargets } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { createLogger } from './log.ts'
import { WaitsEvents, WAITS_EVENT } from './waits-events.ts'

// Orchard decision 1013, point 4: a product that shows what waits on a person keeps it, and reads it again when the
// catalog says it changed. The hub tells it so, naming the people whose approvals moved.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const INBOX = 'it_approval'

let hub: Hub
let inbox: string

const body = (v: unknown) => ({ body: JSON.stringify(v) })
const admin = (path: string, init?: RequestInit) => Promise.resolve(hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'admin@example.com', 'x-forwarded-groups': 'Admin' } }, { surface: 'session' }))
/** Every row reads as settled, so a pass moves its mark past all of them. */
const settle = () => hub.db.query(`UPDATE changes SET logged_at = now() - interval '5 minutes', at = now() - interval '5 minutes'`)
const put = async (key: string, approvers: string[]) => {
  const res = await hub.app.request(`/v1/ingest/entities/${INBOX}/${encodeURIComponent(key)}`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${inbox}` }, ...body({ title: key, fields: { decision: 'pending' }, relations: { approvers } }) }, { surface: 'machine' })
  expect(res.status, await res.clone().text()).toBeLessThan(300)
}

/** A product's event door that keeps each event it takes, or refuses them all. */
function door(status = 202, ownedReadPast: (at: bigint | null, ms: number) => Promise<boolean> = (at, ms) => hub.visibility.ownershipReadPast(at, ms)) {
  const events: { source: string; type: string; id: string; data: { people: string[] } }[] = []
  const post: typeof fetch = async (url, init) => {
    expect(String(url)).toBe('https://product.example.com/api/v1/events')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer app-token')
    expect(new Headers(init?.headers).get('content-type')).toBe('application/cloudevents+json')
    if (status < 300) events.push(JSON.parse(String(init?.body)))
    return new Response(status < 300 ? '{}' : 'down', { status })
  }
  const waits = new WaitsEvents({ db: hub.db, reader: hub.reader, approvals: async () => (await hub.approvals.load(), hub.approvals.setting()?.blueprint ?? null), person: () => hub.visibility.personSetting(), ownedMark: () => hub.visibility.ownershipMark(), ownedReadPast, log: createLogger('approvals-events'), post }, [{ url: 'https://product.example.com/api/v1/events', token: async () => 'app-token', source: 'app:hub-app' }])
  return { events, waits }
}

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy', PUBLIC_URL: 'https://hub.example.com' })
  hub = await createHub(config, '9.9.9', { reset: true })
  expect((await admin('/v1/blueprints/person', { method: 'PUT', ...body({ title: 'Person', fields: {}, relations: {} }) })).status).toBeLessThan(300)
  expect((await admin(`/v1/blueprints/${INBOX}`, { method: 'PUT', ...body({ title: 'Approval', fields: { decision: { type: 'enum', values: ['pending', 'approved', 'declined', 'expired'] } }, relations: { approvers: { target: 'person', many: true } } }) })).status).toBeLessThan(300)
  // People own what waits on them, so the hub keeps what each person owns, as an estate's does.
  expect((await admin('/v1/access/person', { method: 'PUT', ...body({ blueprint: 'person', owns: [{ as: 'approver', path: '<-approvers' }] }) })).status).toBe(200)
  await hub.sources.save('people', { title: 'People', class: 'pusher', blueprints: ['person'], deleteGrant: [], cadence: null })
  const people = (await hub.sources.issueToken('source', 'people', { source: 'people' })).token
  for (const who of ['ada@example.com', 'bo@example.com', 'cy@example.com']) await hub.app.request(`/v1/ingest/entities/person/${who}`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${people}` }, ...body({ title: who }) }, { surface: 'machine' })
  await hub.sources.save('inbox', { title: 'The inbox', class: 'pusher', blueprints: [INBOX], deleteGrant: [], cadence: null })
  inbox = (await hub.sources.issueToken('source', 'inbox', { source: 'inbox' })).token
})

afterAll(async () => {
  await hub.close()
})

describe('products told when what waits on a person changed', () => {
  it('hear nothing while the hub keeps no approvals blueprint, and the mark moves on', async () => {
    await put('run/r0', ['ada@example.com'])
    await settle()
    const d = door()
    expect(await d.waits.pass()).toBe(0)
    expect(d.events).toEqual([])
  })

  it('hear the people a record names as its approvers, once, from the hub as its app', async () => {
    expect((await admin('/v1/access/approvals', { method: 'PUT', ...body({ blueprint: INBOX }) })).status).toBe(200)
    await put('run/r1', ['ada@example.com', 'bo@example.com'])
    const d = door()
    expect(await d.waits.pass()).toBe(2)
    expect(d.events).toHaveLength(1)
    expect(d.events[0]).toMatchObject({ source: 'app:hub-app', type: WAITS_EVENT, data: { people: expect.arrayContaining(['ada@example.com', 'bo@example.com']) } })
    // The rows are not settled yet, so they come up again; the hub told of them already.
    expect(await d.waits.pass()).toBe(0)
    await settle()
    expect(await d.waits.pass()).toBe(0)
    expect(d.events).toHaveLength(1)
  })

  it('hear the approvers a decision took off a record, though it names none now', async () => {
    await put('run/r3', ['ada@example.com', 'bo@example.com'])
    await door().waits.pass()
    await settle()
    const res = await hub.app.request(`/v1/ingest/entities/${INBOX}/run%2Fr3`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${inbox}` }, ...body({ title: 'run/r3', fields: { decision: 'approved' }, relations: { approvers: [] } }) }, { surface: 'machine' })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    const d = door()
    expect(await d.waits.pass()).toBe(2)
    expect(d.events[0]!.data.people).toEqual(expect.arrayContaining(['ada@example.com', 'bo@example.com']))
    await settle()
    await door().waits.pass()
  })

  it('tell a product again on the next pass when it did not take the event', async () => {
    await put('run/r2', ['cy@example.com'])
    const down = door(503)
    await expect(down.waits.pass()).rejects.toThrow('answered 503')
    const up = door()
    expect(await up.waits.pass()).toBe(1)
    expect(up.events[0]!.data.people).toEqual(['cy@example.com'])
  })

  it('hold the event until what people own read the records, so a product never reads one without its actions', async () => {
    await settle()
    await door().waits.pass()
    await put('run/r4', ['bo@example.com'])
    const behind = door(202, async () => false)
    expect(await behind.waits.pass()).toBe(0)
    expect(behind.events).toEqual([])
    await settle()
    // Settled rows still wait: the mark does not move past records nobody was told of.
    expect(await behind.waits.pass()).toBe(0)
    const caught = door()
    expect(await caught.waits.pass()).toBe(1)
    expect(caught.events[0]!.data.people).toEqual(['bo@example.com'])
  })

  it('tell of a decision on a quiet hub, where nothing else moves for what people own to read', async () => {
    await settle()
    await door().waits.pass()
    await put('run/r5', ['cy@example.com'])
    await door().waits.pass()
    await settle()
    await hub.visibility.ownershipSettled()
    // A decision that moves no link: what people own has nothing new to read, and nothing else is written.
    const res = await hub.app.request(`/v1/ingest/entities/${INBOX}/run%2Fr5`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${inbox}` }, ...body({ title: 'run/r5', fields: { decision: 'approved' }, relations: { approvers: ['cy@example.com'] } }) }, { surface: 'machine' })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    const d = door()
    expect(await d.waits.pass()).toBe(1)
    expect(d.events[0]!.data.people).toEqual(['cy@example.com'])
  })

  it('read the products to tell from one setting', () => {
    expect(parseProductTargets(undefined, 'APPROVALS_EVENTS')).toEqual([])
    expect(parseProductTargets('[{"url":"https://product.example.com/api/v1/events","scope":"api://product/.default"}]', 'APPROVALS_EVENTS')).toEqual([{ url: 'https://product.example.com/api/v1/events', scope: 'api://product/.default' }])
    expect(() => parseProductTargets('[{"url":"nope"}]', 'APPROVALS_EVENTS')).toThrow('APPROVALS_EVENTS')
  })
})
