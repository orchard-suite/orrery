import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FindResponse } from '../shared/api.ts'
import type { Entity } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { fold, mentionsOf } from './find.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = (process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery') + '_find'

let hub: Hub
const admin = (path: string, init?: RequestInit) => hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': 'admin@example.org', 'x-forwarded-groups': 'Admin', ...init?.headers } }, { surface: 'session' })
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })
const find = async (q: string) => {
  const res = await admin(`/v1/find?q=${encodeURIComponent(q)}`)
  expect(res.status, await res.clone().text()).toBe(200)
  return (await res.json()) as FindResponse
}

beforeAll(async () => {
  const pg = await import('pg').then(({ default: m }) => new m.Client({ connectionString: DATABASE_URL.replace(/\/[^/]+$/, '/postgres') }))
  await pg.connect()
  await pg.query(`DROP DATABASE IF EXISTS ${DATABASE_URL.split('/').pop()}`)
  await pg.query(`CREATE DATABASE ${DATABASE_URL.split('/').pop()}`)
  await pg.end()
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  const save = async (spec: Record<string, unknown>) => expect((await admin(`/v1/blueprints/${spec.id as string}`, put(spec))).status).toBe(200)
  await save({ id: 'person', title: 'Person', fields: {}, relations: {} })
  // Each sorts before the person by id, so only the hub's order puts the person first.
  await save({ id: 'drive', title: 'Drive', fields: {}, relations: { owner: { target: 'person' } } })
  await save({ id: 'mailbox', title: 'Mailbox', fields: {}, relations: { person: { target: 'person' } } })
  await save({ id: 'service', title: 'Service', fields: { owner_name: { type: 'string' } }, relations: {} })
  await save({ id: 'workspace', title: 'Workspace', fields: {}, relations: {} })
  expect((await admin('/v1/access/person', put({ blueprint: 'person' }))).status).toBe(200)
  const create = async (blueprint: string, key: string, title: string, fields: Record<string, unknown> = {}, relations: Record<string, unknown> = {}) =>
    expect((await admin('/v1/entities', post({ blueprint, key, title, fields, relations }))).status).toBe(201)
  await create('person', 'ada@example.org', 'Ada Marsh')
  await create('mailbox', 'ada-mail', 'Ada Marsh', {}, { person: 'ada@example.org' })
  await create('drive', 'ada-drive', 'Ada Marsh', {}, { owner: 'ada@example.org' })
  await create('workspace', 'w1', 'Ada Marsh Sandbox')
  await create('workspace', 'w2', 'Team of Ada Marsh')
  await create('workspace', 'w3', 'Ada Marsh')
  for (const key of ['billing', 'search', 'mail']) await create('service', key, key, { owner_name: 'Ada Marsh' })
}, 60_000)

afterAll(async () => {
  await hub?.close()
})

describe('what a search finds', () => {
  it('leads with the person, folds what points at them under them, then ranks the rest by where the words stand', async () => {
    const found = await find('ada marsh')
    expect(found.named.map((f) => f.entity.id)).toEqual(['person:ada@example.org', 'workspace:w3', 'workspace:w1', 'workspace:w2'])
    expect(found.named[0]!.also.map((e) => e.id).sort()).toEqual(['drive:ada-drive', 'mailbox:ada-mail'])
    expect(found.namedTotal).toBe(6)
  })

  it('counts what only mentions the words by kind, apart from what they name', async () => {
    const found = await find('Ada Marsh')
    expect(found.mentions).toEqual([{ blueprint: 'service', count: 3 }])
    expect(found.total).toBe(9)
  })

  it('asks for words', async () => {
    expect((await admin('/v1/find?q=')).status).toBe(400)
  })
})

const thing = (blueprint: string, key: string, links: Record<string, string[]> = {}) =>
  ({ id: `${blueprint}:${key}`, blueprint, key, relations: Object.fromEntries(Object.entries(links).map(([r, ids]) => [r, ids.map((id) => ({ blueprint: id.split(':')[0]!, key: id.split(':')[1]! }))])) }) as unknown as Entity

describe('fold', () => {
  it('puts a thing under the first one before it that it points at, one deep', () => {
    const person = thing('person', 'p')
    const mailbox = thing('mailbox', 'm', { person: ['person:p'] })
    const rule = thing('rule', 'r', { mailbox: ['mailbox:m'] })
    const folded = fold([person, mailbox, rule])
    expect(folded.map((f) => [f.entity.id, f.also.map((a) => a.id)])).toEqual([['person:p', ['mailbox:m']], ['rule:r', []]])
  })

  it('never folds a thing under one that comes after it', () => {
    const mailbox = thing('mailbox', 'm', { person: ['person:p'] })
    expect(fold([mailbox, thing('person', 'p')]).map((f) => f.entity.id)).toEqual(['mailbox:m', 'person:p'])
  })
})

describe('mentionsOf', () => {
  it('is every match less what the words name, most first, none where nothing is left', () => {
    expect(mentionsOf({ service: 5, person: 1, repo: 9 }, { person: 1, service: 2 })).toEqual([{ blueprint: 'repo', count: 9 }, { blueprint: 'service', count: 3 }])
  })
})
