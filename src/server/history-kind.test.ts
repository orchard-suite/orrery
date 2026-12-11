import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

// A kind of record that happened, kept for a while and then let go by age,
// pointing at the things it is about: expiry reads only what is due, a grid
// of one target's records reads only theirs, and a count of who points in is
// counted in the database without the counting row reading any of them.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let token = ''

const session = (path: string, init?: RequestInit) => hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } }, { surface: 'session' })
const machine = (path: string, init?: RequestInit) => hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...init?.headers } }, { surface: 'machine' })
const body = (v: unknown) => ({ body: JSON.stringify(v) })
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()

async function put(blueprint: string, key: string, fields: Record<string, unknown> = {}, relations: Record<string, string> = {}): Promise<void> {
  const res = await machine(`/v1/ingest/entities/${blueprint}/${key}`, { method: 'PUT', ...body({ title: key, fields, relations }) })
  expect([200, 201], await res.clone().text()).toContain(res.status)
}
/** A note already old: one past its kind's keeping is never brought in, so it comes young and is dated back. */
async function aged(key: string, days: number, shelf: string): Promise<void> {
  await put('note', key, { written_at: daysAgo(1) }, { shelf })
  await put('note', key, { written_at: daysAgo(days) }, { shelf })
}
const settle = async () => {
  while (await hub.deriver.depth()) await hub.deriver.drain()
}
const state = async (key: string) => (await hub.db.query<{ state: string }>(`SELECT state FROM entities WHERE blueprint = 'note' AND key = $1`, [key])).rows[0]?.state
const notes = async (target: string) => {
  const res = await session(`/v1/entities?blueprint=note&filter=${encodeURIComponent(JSON.stringify({ relation: 'shelf', target }))}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { entities: { key: string }[] }).entities.map((e) => e.key).sort()
}
const shelf = async (key: string) => (await (await session(`/v1/entities/shelf/${key}`)).json()) as { fields: { notes: number } }

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'none' }), 'test', { reset: true })
  await hub.sources.save('estate', { title: 'estate', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: null })
  token = (await hub.sources.issueToken('source', 'estate', { source: 'estate' })).token
  expect((await session('/v1/blueprints/shelf', { method: 'PUT', ...body({ title: 'Shelf', fields: { notes: { type: 'number', aggregation: { relation: '<-note:shelf', fn: 'count' } } }, relations: {} }) })).status).toBe(200)
  expect(
    (
      await session('/v1/blueprints/note', {
        method: 'PUT',
        ...body({ title: 'Note', fields: { written_at: { type: 'datetime' } }, relations: { shelf: { target: 'shelf' } }, lifecycle: { expire: { after: '30d', field: 'written_at' } } }),
      })
    ).status,
  ).toBe(200)
  await put('shelf', 'north')
  await put('shelf', 'south')
})

afterAll(async () => {
  await hub.close()
})

describe('a kind that leaves by age', () => {
  it('lets go of what its field says is old, and keeps the rest', async () => {
    await aged('old', 40, 'north')
    await put('note', 'young', { written_at: daysAgo(5) }, { shelf: 'north' })
    await put('note', 'timeless', {}, { shelf: 'north' })
    // A row written in SQL holds its time to the microsecond, finer than a JS date reads it.
    await hub.db.query(`UPDATE entities SET updated_at = updated_at + interval '1 microsecond' WHERE blueprint = 'note'`)
    expect(await hub.runs.expireAged()).toBe(1)
    expect(await state('old')).toBe('deleted')
    expect(await state('young')).toBe('active')
    expect(await state('timeless')).toBe('active')
  })

  it('reads the field again once a write moves it', async () => {
    expect(await hub.runs.expireAged()).toBe(0)
    await put('note', 'young', { written_at: daysAgo(31) }, { shelf: 'north' })
    expect(await hub.runs.expireAged()).toBe(1)
    expect(await state('young')).toBe('deleted')
  })

  it('reads every age again when the policy names another field', async () => {
    await aged('dated', 60, 'south')
    const res = await session('/v1/blueprints/note', { method: 'PUT', ...body({ title: 'Note', fields: { written_at: { type: 'datetime' } }, relations: { shelf: { target: 'shelf' } }, lifecycle: { expire: { after: '30d' } } }) })
    expect(res.status).toBe(200)
    // Counted from when the hub first saw them, every note is new.
    expect(await hub.runs.expireAged()).toBe(0)
    expect(await state('dated')).toBe('active')
    await hub.db.query(`UPDATE entities SET created_at = now() - interval '45 days', aged_from = NULL WHERE blueprint = 'note' AND key = 'timeless'`)
    expect(await hub.runs.expireAged()).toBe(1)
    expect(await state('timeless')).toBe('deleted')
  })

  it('says when what it holds leaves, from the kept ages', async () => {
    const held = await hub.runs.held(90)
    const note = held.blueprints.find((b) => b.id === 'note')!
    expect(note.expire?.afterDays).toBe(30)
    expect(note.expire?.ahead.reduce((a, b) => a + b, 0)).toBe(1)
    expect(note.expire?.ahead[30]).toBe(1)
  })
})

describe('records pointing at one thing', () => {
  it('are found by what they point at, by id, key, or title', async () => {
    await put('note', 'n1', { written_at: daysAgo(1) }, { shelf: 'north' })
    await put('note', 'n2', { written_at: daysAgo(1) }, { shelf: 'south' })
    await put('note', 'n3', { written_at: daysAgo(1) }, { shelf: 'north' })
    expect(await notes('shelf:north')).toEqual(['n1', 'n3'])
    expect(await notes('north')).toEqual(['n1', 'n3'])
    expect(await notes('south')).toEqual(['dated', 'n2'])
    expect(await notes('nowhere')).toEqual([])
  })

  it('are found by the link that wins, not one a lower layer still holds', async () => {
    const res = await session('/v1/entities/note/n1', { method: 'PATCH', ...body({ relations: { shelf: ['south'] } }) })
    expect(res.status, await res.clone().text()).toBe(200)
    expect(await notes('shelf:north')).toEqual(['n3'])
    expect(await notes('shelf:south')).toEqual(['dated', 'n1', 'n2'])
  })

  it('are counted in the database, and the count reads none of them', async () => {
    await settle()
    expect((await shelf('north')).fields.notes).toBe(1)
    expect((await shelf('south')).fields.notes).toBe(3)
    const reads = await hub.db.query<{ reads: string[] }>(`SELECT reads FROM derived WHERE blueprint = 'shelf' AND key = 'south'`)
    expect(reads.rows[0]!.reads).toEqual([])
  })

  it('count again when one they count goes or comes back', async () => {
    await hub.entities.tombstone([{ blueprint: 'note', key: 'n2' }], 'estate', null, {}, false)
    await settle()
    expect((await shelf('south')).fields.notes).toBe(2)
    await put('note', 'n4', { written_at: daysAgo(1) }, { shelf: 'south' })
    expect((await shelf('south')).fields.notes).toBe(3)
    await hub.db.query(`UPDATE entities SET state = 'missing' WHERE blueprint = 'note' AND key = 'n4'`)
    await hub.db.tx((client) => hub.deriver.enqueueReaders(client, [{ blueprint: 'note', key: 'n4' }]))
    await settle()
    expect((await shelf('south')).fields.notes).toBe(2)
  })
})
