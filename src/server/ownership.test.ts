import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { entityId } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import { createLogger } from './log.ts'
import pg from 'pg'
import { FIRST_MS, IDLE_MS, JournalPruner, Ownership, countingOwnershipWait } from './ownership.ts'

// Its own database: these tests write links straight into it, under every hub-level check, as any writer might.
const DATABASE_URL = (process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery') + '_ownership'

let hub: Hub

const as = (email: string, groups = 'Admin') => (path: string, init?: RequestInit) =>
  hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', 'x-forwarded-email': email, 'x-forwarded-groups': groups, ...init?.headers } }, { surface: 'session' })
const admin = as('admin@example.org')
const put = (v: unknown) => ({ method: 'PUT', body: JSON.stringify(v) })
const post = (v: unknown) => ({ method: 'POST', body: JSON.stringify(v) })

const PEOPLE = ['ada@example.org', 'bob@example.org', 'cy@example.org']
const TEAMS = ['red', 'blue', 'green']
const THINGS = Array.from({ length: 12 }, (_, i) => `t${i}`)
const OWNS = [
  { as: 'owner', path: '<-owner' },
  { as: 'team', path: '<-lead.<-team' },
  { as: 'member', path: 'team.<-team' },
  { as: 'team', path: '<-lead.<-parent.<-team' },
]
const LAYERS = ['inherited', 'pushed', 'ui'] as const

/** Who owns what, worked out as a fresh walk of the database would: the answer the kept one must always equal. */
async function walked(address: string): Promise<Record<string, string[]>> {
  const me = { blueprint: 'user', key: address }
  const ends = await hub.reader.reachAll([me], OWNS.map((p) => p.path))
  const out: Record<string, string[]> = {}
  for (const p of OWNS) for (const id of ends.get(p.path)?.get(entityId(me)) ?? []) if (!(out[id] ??= []).includes(p.as)) out[id].push(p.as)
  for (const roles of Object.values(out)) roles.sort()
  return out
}

/** Who owns what as the hub keeps it, once a look read what moved before the call. */
async function kept(address: string): Promise<Record<string, string[]>> {
  await hub.visibility.ownershipSettled()
  const owned = await hub.visibility.ownedKept(address)
  if (owned.state !== 'known') return {}
  return Object.fromEntries([...owned.ids].map(([id, roles]) => [id, [...roles].sort()]))
}

/** A write straight to the database, said as every writer says it once it commits. */
async function written(blueprint: string, sql: string, values: unknown[]): Promise<void> {
  await hub.db.query(sql, values)
  hub.events.emit({ type: 'estate', blueprints: [blueprint] })
}
const link = (blueprint: string, key: string, relation: string, layer: string, target: string, targetKey: string) =>
  written(blueprint, `INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`, [blueprint, key, relation, layer, `test:${layer}`, target, targetKey])
const unlink = (blueprint: string, key: string, relation: string, layer: string) => written(blueprint, `DELETE FROM relations WHERE blueprint = $1 AND key = $2 AND relation = $3 AND layer = $4`, [blueprint, key, relation, layer])
const state = (blueprint: string, key: string, to: 'active' | 'deleted' | 'flip') =>
  written(blueprint, `UPDATE entities SET state = CASE WHEN $3 = 'flip' THEN CASE WHEN state = 'deleted' THEN 'active' ELSE 'deleted' END ELSE $3 END WHERE blueprint = $1 AND key = $2`, [blueprint, key, to])

beforeAll(async () => {
  const pg = await import('pg').then(({ default: m }) => new m.Client({ connectionString: DATABASE_URL.replace(/\/[^/]+$/, '/postgres') }))
  await pg.connect()
  await pg.query(`DROP DATABASE IF EXISTS ${DATABASE_URL.split('/').pop()}`)
  await pg.query(`CREATE DATABASE ${DATABASE_URL.split('/').pop()}`)
  await pg.end()
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'proxy' }), 'test', { reset: true })
  const save = async (spec: { id: string }) => expect((await admin(`/v1/blueprints/${spec.id}`, put(spec))).status).toBe(200)
  await save({ id: 'team', title: 'Team', fields: {}, relations: {} } as { id: string })
  await save({ id: 'user', title: 'Person', fields: {}, relations: { team: { target: 'team' } } } as { id: string })
  await save({ id: 'team', title: 'Team', fields: {}, relations: { lead: { target: 'user' }, parent: { target: 'team' } } } as { id: string })
  await save({ id: 'thing', title: 'Thing', fields: {}, relations: { owner: { target: 'user' }, team: { target: 'team' } } } as { id: string })
  const create = async (blueprint: string, key: string) => expect((await admin('/v1/entities', post({ blueprint, key, title: key }))).status).toBe(201)
  for (const p of PEOPLE) await create('user', p)
  for (const t of TEAMS) await create('team', t)
  for (const t of THINGS) await create('thing', t)
  expect((await admin('/v1/access/person', put({ blueprint: 'user', owns: OWNS }))).status).toBe(200)
})

afterAll(async () => {
  await hub.close()
})

describe('what a person owns', () => {
  it('moves in place as links come and go, and is what a fresh walk finds', async () => {
    await link('thing', 't0', 'owner', 'pushed', 'user', 'ada@example.org')
    await link('team', 'red', 'lead', 'pushed', 'user', 'ada@example.org')
    await link('thing', 't1', 'team', 'pushed', 'team', 'red')
    expect(await kept('ada@example.org')).toEqual({ 'thing:t0': ['owner'], 'thing:t1': ['team'] })
    // A thing the team gains is ada's at once; one it loses is not.
    await link('thing', 't2', 'team', 'pushed', 'team', 'red')
    await unlink('thing', 't1', 'team', 'pushed')
    expect(await kept('ada@example.org')).toEqual({ 'thing:t0': ['owner'], 'thing:t2': ['team'] })
    // The team led by another: everything ada owned through it goes to bob.
    await unlink('team', 'red', 'lead', 'pushed')
    await link('team', 'red', 'lead', 'pushed', 'user', 'bob@example.org')
    expect(await kept('ada@example.org')).toEqual({ 'thing:t0': ['owner'] })
    expect(await kept('bob@example.org')).toEqual({ 'thing:t2': ['team'] })
  })

  it('follows the link that wins its relation, and leaves out what is deleted', async () => {
    // A hand edit over what was pushed names cy; the pushed link to ada no longer counts.
    await link('thing', 't3', 'owner', 'pushed', 'user', 'ada@example.org')
    await link('thing', 't3', 'owner', 'ui', 'user', 'cy@example.org')
    expect(await kept('ada@example.org')).not.toHaveProperty('thing:t3')
    expect(await kept('cy@example.org')).toHaveProperty('thing:t3')
    await unlink('thing', 't3', 'owner', 'ui')
    expect(await kept('ada@example.org')).toHaveProperty('thing:t3')
    await state('thing', 't3', 'deleted')
    expect(await kept('ada@example.org')).not.toHaveProperty('thing:t3')
    await state('thing', 't3', 'active')
    expect(await kept('ada@example.org')).toHaveProperty('thing:t3')
  })

  it('takes a team over its own, and what the teams under a team hold', async () => {
    await link('user', 'cy@example.org', 'team', 'pushed', 'team', 'blue')
    await link('thing', 't6', 'team', 'pushed', 'team', 'blue')
    await link('thing', 't7', 'team', 'pushed', 'team', 'green')
    expect(await kept('cy@example.org')).toMatchObject({ 'thing:t6': ['member'] })
    // A hand edit puts cy on green: blue's things are no longer theirs.
    await link('user', 'cy@example.org', 'team', 'ui', 'team', 'green')
    const after = await kept('cy@example.org')
    expect(after).toHaveProperty('thing:t7')
    expect(after).not.toHaveProperty('thing:t6')
    // Cy leads blue, and green sits under blue: what green holds is cy's by the team too, though nothing names green.
    await link('team', 'green', 'parent', 'pushed', 'team', 'blue')
    await link('team', 'blue', 'lead', 'ui', 'user', 'cy@example.org')
    expect((await kept('cy@example.org'))['thing:t7']).toEqual(['member', 'team'])
    expect(await kept('cy@example.org')).toEqual(await walked('cy@example.org'))
  })

  it('never walks again what it keeps, however much moves', async () => {
    await kept('ada@example.org')
    const walks = vi.spyOn(hub.reader, 'reachAll')
    const statements = vi.spyOn(hub.walks, 'query')
    try {
      await link('thing', 't4', 'owner', 'pushed', 'user', 'ada@example.org')
      statements.mockClear()
      await kept('ada@example.org')
      expect(walks).not.toHaveBeenCalled()
      // A look at what moved, and the links of the one thing it names: never every link into ada.
      expect(statements.mock.calls.length).toBeLessThan(12)
    } finally {
      walks.mockRestore()
      statements.mockRestore()
    }
  })

  it('stays what a fresh walk finds through any run of moves', async () => {
    // A fixed seed, so a failure is the same run every time.
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    const pick = <T,>(list: readonly T[]): T => list[rand(list.length)]!
    const moveOnce = async () => {
      const move = rand(10)
      const layer = pick(LAYERS)
      if (move === 0) await link('thing', pick(THINGS), 'owner', layer, 'user', pick(PEOPLE))
      else if (move === 1) await unlink('thing', pick(THINGS), 'owner', layer)
      else if (move === 2) await link('thing', pick(THINGS), 'team', layer, 'team', pick(TEAMS))
      else if (move === 3) await unlink('thing', pick(THINGS), 'team', layer)
      else if (move === 4) {
        const team = pick(TEAMS)
        await unlink('team', team, 'lead', layer)
        await link('team', team, 'lead', layer, 'user', pick(PEOPLE))
      } else if (move === 5) await link('user', pick(PEOPLE), 'team', layer, 'team', pick(TEAMS))
      else if (move === 6) await unlink('user', pick(PEOPLE), 'team', layer)
      else if (move === 7) await link('team', pick(TEAMS), 'parent', layer, 'team', pick(TEAMS))
      else if (move === 8) await unlink('team', pick(TEAMS), 'parent', layer)
      else if (rand(3)) await state('thing', pick(THINGS), 'flip')
      else await state('team', pick(TEAMS), 'flip')
    }
    // A pass may read several moves at once: one that drops what a person reached above, and one below it.
    for (let step = 0; step < 300; step++) {
      for (let n = 1 + rand(3); n > 0; n--) await moveOnce()
      for (const p of PEOPLE) expect(await kept(p), `${p} after step ${step}`).toEqual(await walked(p))
    }
  })

  it('walks everyone afresh when too much moved to follow, and is what a fresh walk finds', async () => {
    const rebuild = async () => (await hub.db.query<{ r: string }>('SELECT rebuild::text AS r FROM owned_state')).rows[0]!.r
    const before = await rebuild()
    await hub.db.tx(async (c) => {
      await c.query(`INSERT INTO entities (blueprint, key, title, owner) SELECT 'thing', 'bulk-' || n, 'bulk ' || n, 'test' FROM generate_series(1, 21000) n`)
      await c.query(`INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key) SELECT 'thing', 'bulk-' || n, 'owner', 'pushed', 'test:pushed', 'user', 'bob@example.org' FROM generate_series(1, 21000) n`)
    })
    hub.events.emit({ type: 'estate', blueprints: ['thing'] })
    const bob = await kept('bob@example.org')
    expect(await rebuild()).not.toBe(before)
    expect(bob).toHaveProperty('thing:bulk-21000')
    expect(bob).toEqual(await walked('bob@example.org'))
    await hub.db.tx(async (c) => {
      await c.query(`DELETE FROM relations WHERE blueprint = 'thing' AND key LIKE 'bulk-%'`)
      await c.query(`DELETE FROM entities WHERE blueprint = 'thing' AND key LIKE 'bulk-%'`)
    })
    hub.events.emit({ type: 'estate', blueprints: ['thing'] })
    expect(await kept('bob@example.org')).toEqual(await walked('bob@example.org'))
    expect(await kept('bob@example.org')).not.toHaveProperty('thing:bulk-1')
  })
})

describe('a read of what people own', () => {
  const CROWD = Array.from({ length: 200 }, (_, i) => `crowd${i}@example.org`)
  const user = (address: string) => ({ blueprint: 'user', key: address })
  /** A hub that only serves: it reads what the keeper keeps, and keeps nothing itself. */
  const serving = (log = createLogger('ownership')) => {
    const reader = new Ownership(hub.walks, hub.blueprints, log)
    reader.setPaths(OWNS, [], 'user')
    return reader
  }
  const idsOf = (got: Map<string, { ids: ReadonlyMap<string, string[]> }>, address: string) =>
    Object.fromEntries([...got.get(`user:${address}`)!.ids].map(([id, roles]) => [id, [...roles].sort()]))

  beforeAll(async () => {
    for (const p of CROWD) expect((await admin('/v1/entities', post({ blueprint: 'user', key: p, title: p }))).status).toBe(201)
    await hub.visibility.ownershipSettled()
  })

  it('keeps everyone of the person blueprint without anyone asking', async () => {
    const kept = await hub.db.query<{ key: string }>("SELECT key FROM owned_roots WHERE node = 0 AND built > 0")
    expect(kept.rows.map((r) => r.key).sort()).toEqual([...PEOPLE, ...CROWD].sort())
  })

  it('reads two hundred people on a hub that only serves with a few indexed reads, and walks nobody', async () => {
    const reader = serving()
    const statements = vi.spyOn(hub.walks, 'query')
    try {
      const { value, waited } = await countingOwnershipWait(() => reader.of([...CROWD, 'ada@example.org'].map(user)))
      expect(waited.first).toBe(0)
      expect(waited.on.first).toBe(0)
      const sent = statements.mock.calls.map(([sql]) => String(sql))
      expect(sent.some((sql) => sql.includes('relations'))).toBe(false)
      // Where the keeping stands, who is kept, and the sets twenty people a statement.
      expect(sent.length).toBeLessThanOrEqual(2 + Math.ceil(201 / 20))
      expect(idsOf(value, 'ada@example.org')).toEqual(await walked('ada@example.org'))
      // Asked again while nothing moved, it reads nothing.
      statements.mockClear()
      await reader.of([user('ada@example.org')])
      expect(statements).not.toHaveBeenCalled()
    } finally {
      statements.mockRestore()
    }
  })

  it('brings a copy up to what moved by reading only what moved', async () => {
    expect((await admin('/v1/entities', post({ blueprint: 'thing', key: 'solo', title: 'Solo' }))).status).toBe(201)
    await hub.visibility.ownershipSettled()
    const reader = serving()
    await reader.of([user('ada@example.org')])
    await link('thing', 'solo', 'owner', 'pushed', 'user', 'ada@example.org')
    await hub.visibility.ownershipSettled()
    await reader.reload()
    const statements = vi.spyOn(hub.walks, 'query')
    try {
      const got = await reader.of([user('ada@example.org')])
      expect(idsOf(got, 'ada@example.org')).toHaveProperty('thing:solo')
      expect(idsOf(got, 'ada@example.org')).toEqual(await walked('ada@example.org'))
      const read = await Promise.all(statements.mock.results.map((r) => r.value as Promise<{ rows: unknown[] }>))
      // The one row that moved, never the whole set.
      expect(read.at(-1)!.rows.length).toBe(1)
    } finally {
      statements.mockRestore()
    }
  })

  it("waits for a pass only on the caller's own write, and reads it", async () => {
    await kept('bob@example.org')
    await kept('cy@example.org')
    const asBob = await countingOwnershipWait(async () => {
      // Bob's own write, told in his own request.
      await link('thing', 't11', 'owner', 'pushed', 'user', 'bob@example.org')
      return hub.visibility.ownedKept('bob@example.org')
    }, () => 'bob@example.org')
    const bob = asBob.value
    expect(bob.state === 'known' && bob.ids.has('thing:t11')).toBe(true)
    expect(asBob.waited.first).toBe(0)
    // Cy did not write: her read waits for no pass.
    await link('thing', 't11', 'owner', 'ui', 'user', 'cy@example.org')
    const asCy = await countingOwnershipWait(() => hub.visibility.ownedKept('cy@example.org'), () => 'cy@example.org')
    expect(asCy.waited.on.look).toBe(0)
    expect(asCy.waited.first).toBe(0)
    await unlink('thing', 't11', 'owner', 'ui')
  })

  it("answers a person's own front page while the hub reads two hundred people for the posture", async () => {
    await kept('bob@example.org')
    const bob = as('bob@example.org', 'User')
    const posture = hub.visibility.warm(CROWD)
    await link('thing', 't9', 'owner', 'pushed', 'user', 'bob@example.org')
    const began = performance.now()
    const mine = await bob('/v1/mine')
    expect(mine.status).toBe(200)
    expect(performance.now() - began).toBeLessThan(1_000)
    await posture
  })

  it("works out an open event stream's access once for a burst of writes, not once a write", async () => {
    const views = vi.spyOn(hub.visibility, 'view')
    const stream = await as('bob@example.org', 'User')('/v1/events')
    const reader = stream.body!.getReader()
    try {
      await reader.read()
      views.mockClear()
      for (let i = 0; i < 50; i++) hub.events.emit({ type: 'entity', blueprint: 'user', key: CROWD[i]! })
      await new Promise((done) => setTimeout(done, 100))
      expect(views.mock.calls.length).toBe(1)
      // A change to the rules is asked again at once.
      hub.events.emit({ type: 'access' })
      hub.events.emit({ type: 'entity', blueprint: 'user', key: CROWD[0]! })
      await new Promise((done) => setTimeout(done, 100))
      expect(views.mock.calls.length).toBe(2)
    } finally {
      await reader.cancel()
      views.mockRestore()
    }
  })

  it('lists the actions a person may run by their homes without waiting, however many there are', async () => {
    await link('thing', 't11', 'owner', 'pushed', 'user', 'bob@example.org')
    const homed = Array.from({ length: 20 }, (_, i) => `homed${i}`)
    for (const id of homed) expect((await admin(`/v1/actions/${id}`, put({ title: id, backend: { type: 'caller' }, inputs: {}, home: 'thing:t11', access: { home: ['owner'] } }))).status).toBe(200)
    await kept('bob@example.org')
    const bob = as('bob@example.org', 'User')
    let going = true
    const writing = (async () => {
      for (let i = 0; going; i++) {
        await link('thing', `t${i % 4}`, 'team', 'pushed', 'team', TEAMS[i % TEAMS.length]!)
        await new Promise((done) => setTimeout(done, 20))
      }
    })()
    try {
      const began = performance.now()
      const listed = (await (await bob('/v1/actions')).json()) as { actions: { id: string; canRun: boolean }[] }
      expect(performance.now() - began).toBeLessThan(500)
      expect(listed.actions.filter((a) => homed.includes(a.id) && a.canRun)).toHaveLength(homed.length)
    } finally {
      going = false
      await writing
      for (const id of homed) await admin(`/v1/actions/${id}`, { method: 'DELETE' })
    }
  })

  it('moves a crowd that changes team at once, and each is what a fresh walk finds', async () => {
    const crowd = CROWD.slice(0, 60)
    await hub.db.query(`INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key) SELECT 'user', k, 'team', 'pushed', 'test:crowd', 'team', 'blue' FROM unnest($1::text[]) AS k ON CONFLICT DO NOTHING`, [crowd])
    hub.events.emit({ type: 'estate', blueprints: ['user'] })
    try {
      expect(await kept(crowd[0]!)).toEqual(await walked(crowd[0]!))
      await hub.db.query(`UPDATE relations SET target_key = 'green' WHERE blueprint = 'user' AND relation = 'team' AND source = 'test:crowd'`)
      hub.events.emit({ type: 'estate', blueprints: ['user'] })
      for (const p of [crowd[0]!, crowd[59]!]) expect(await kept(p)).toEqual(await walked(p))
    } finally {
      await hub.db.query(`DELETE FROM relations WHERE source = 'test:crowd'`)
      hub.events.emit({ type: 'estate', blueprints: ['user'] })
    }
  })

  it('keeps what a team holds once, however many are in it, and moves it once', async () => {
    const crowd = CROWD.slice(0, 60)
    await hub.db.query(`INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key) SELECT 'user', k, 'team', 'pushed', 'test:once', 'team', 'blue' FROM unnest($1::text[]) AS k ON CONFLICT DO NOTHING`, [crowd])
    hub.events.emit({ type: 'estate', blueprints: ['user'] })
    try {
      expect(await kept(crowd[0]!)).toEqual(await walked(crowd[0]!))
      const rows = async (key: string) => Number((await hub.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM owned o JOIN owned_roots r ON r.id = o.root WHERE o.blueprint = 'thing' AND o.key = $1 AND (o.owns OR cardinality(o.opens) > 0)`, [key])).rows[0]!.n)
      // Every one of the sixty is kept first, so what moves after is the move alone.
      await hub.visibility.ownershipSettled()
      const before = (await hub.db.query<{ v: string }>('SELECT coalesce(max(version), 0)::text AS v FROM owned')).rows[0]!.v
      const held = await rows('t8')
      // A thing moves onto blue: sixty people gain it, and it is written once, in what blue holds.
      await link('thing', 't8', 'team', 'ui', 'team', 'blue')
      expect(await kept(crowd[59]!)).toHaveProperty('thing:t8', ['member'])
      await hub.visibility.ownershipSettled()
      const moved = Number((await hub.db.query<{ n: string }>('SELECT count(*)::text AS n FROM owned WHERE version > $1', [before])).rows[0]!.n)
      expect(moved).toBeLessThanOrEqual(2)
      expect(await rows('t8')).toBeLessThanOrEqual(held + 1)
      for (const p of [crowd[0]!, crowd[30]!]) expect(await kept(p)).toEqual(await walked(p))
    } finally {
      await unlink('thing', 't8', 'team', 'ui')
      await hub.db.query(`DELETE FROM relations WHERE source = 'test:once'`)
      hub.events.emit({ type: 'estate', blueprints: ['user'] })
    }
  })

  it('keeps a person who arrives, without a read asking', async () => {
    expect((await admin('/v1/entities', post({ blueprint: 'user', key: 'fay@example.org', title: 'Fay' }))).status).toBe(201)
    await link('thing', 't10', 'owner', 'pushed', 'user', 'fay@example.org')
    await hub.visibility.ownershipSettled()
    const { value, waited } = await countingOwnershipWait(() => serving().of([user('fay@example.org')]))
    expect(waited.first).toBe(0)
    expect(idsOf(value, 'fay@example.org')).toEqual({ 'thing:t10': ['owner'] })
  })

  it('asks the keeper for a person it keeps nothing for, and reads them once kept, never walking', async () => {
    // A person the keeper never heard arrive: their row is written with the journal's line about it taken out.
    await hub.db.tx(async (c) => {
      await c.query(`INSERT INTO entities (blueprint, key, title, owner) VALUES ('user', 'gus@example.org', 'Gus', 'test')`)
      await c.query(`INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key) VALUES ('user', 'gus@example.org', 'team', 'pushed', 'test:gus', 'team', 'red')`)
      await c.query(`DELETE FROM link_journal WHERE key = 'gus@example.org'`)
    })
    const walks = vi.spyOn(hub.reader, 'reachAll')
    const listen = new pg.Client({ connectionString: DATABASE_URL })
    await listen.connect()
    const told: string[] = []
    listen.on('notification', (n) => told.push(String(n.payload)))
    await listen.query('LISTEN orrery_definitions')
    try {
      // A hub that only serves asks, and every hub is told; the keeper hears it as the bridge tells it.
      const reader = serving()
      const asking = countingOwnershipWait(() => reader.of([user('gus@example.org')]))
      while (!told.some((t) => t.endsWith(' owned_asks'))) await new Promise((done) => setTimeout(done, 5))
      hub.visibility.ownershipAsked()
      const { waited } = await asking
      expect(waited.on.first).toBeGreaterThan(0)
      expect(waited.on.first).toBeLessThan(FIRST_MS + 200)
      // However long the keeper took, it kept them, and the next read reads them kept.
      await hub.visibility.ownershipSettled()
      const again = await countingOwnershipWait(() => reader.of([user('gus@example.org')]))
      expect(again.waited.first).toBe(0)
      expect(walks).not.toHaveBeenCalled()
      expect(idsOf(again.value, 'gus@example.org')).toEqual(await walked('gus@example.org'))
      expect(Object.keys(idsOf(again.value, 'gus@example.org')).length).toBeGreaterThan(0)
    } finally {
      walks.mockRestore()
      await listen.end()
    }
  })

  it('answers that what a person owns is not known yet when the keeper does not keep them in time, and never walks', async () => {
    // Paths no keeper keeps: nobody keeps anything for this reader.
    const reader = new Ownership(hub.walks, hub.blueprints, createLogger('ownership'))
    reader.setPaths(OWNS.slice(0, 2), [], 'user')
    const walks = vi.spyOn(hub.reader, 'reachAll')
    try {
      const { value, waited } = await countingOwnershipWait(() => reader.of([user('ada@example.org')]))
      expect(value.has('user:ada@example.org')).toBe(false)
      expect(waited.first).toBe(1)
      expect(waited.on.first).toBeLessThan(FIRST_MS + 200)
      // Asked again at once, it does not wait again.
      const again = await countingOwnershipWait(() => reader.of([user('ada@example.org')]))
      expect(again.waited.on.first).toBeLessThan(50)
      expect(walks).not.toHaveBeenCalled()
    } finally {
      walks.mockRestore()
    }
  })

  it('lets go of people nobody asked about lately, and reads one afresh when asked again', async () => {
    const reader = serving()
    await reader.of(CROWD.slice(0, 20).map(user))
    await reader.of([user('ada@example.org')])
    expect(reader.kept).toBe(21)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + IDLE_MS + 60_000)
    try {
      await reader.of([user('ada@example.org')])
      expect(reader.kept).toBe(1)
    } finally {
      clock.mockRestore()
    }
  })
})

describe('what people own across a change of the model', () => {
  it('keeps every set when the hub catches up, and walks everyone afresh in the keeper once a hop reads otherwise', async () => {
    const ask = () => countingOwnershipWait(() => hub.visibility.ownedKept('ada@example.org'), () => 'ada@example.org')
    await ask()
    // Taking the lead reads everything again and says the model moved: nothing any path reads did.
    await hub.catchUp()
    expect((await ask()).waited.first).toBe(0)
    // A kind gains the relation an incoming hop of every kind reads (`team.<-team`): what it reaches may move.
    expect((await admin('/v1/blueprints/gadget', put({ title: 'Gadget', fields: {}, relations: { team: { target: 'team' } } }))).status).toBe(200)
    await hub.visibility.ownershipSettled()
    const after = await ask()
    expect(after.waited.first).toBe(0)
    expect(after.value.state).toBe('known')
    expect(await kept('ada@example.org')).toEqual(await walked('ada@example.org'))
  })
})

describe('a keeper with nothing to do', () => {
  it('reads nothing and writes nothing, though the journal carries rows another server wrote', async () => {
    await link('team', 'blue', 'lead', 'pushed', 'user', 'cy@example.org')
    await link('thing', 't3', 'team', 'pushed', 'team', 'blue')
    await hub.visibility.ownershipSettled()
    // Rows stamped past what this database has counted, as a database restored from another server's copy carries.
    const carried = await hub.db.query(
      `INSERT INTO link_journal (xid, blueprint, key, relation, target_blueprint, target_key)
       SELECT (pg_current_xact_id()::text::bigint + 1000000)::text::xid8, blueprint, key, relation, target_blueprint, target_key FROM relations LIMIT 50`,
    )
    expect(carried.rowCount).toBeGreaterThan(0)
    await hub.visibility.ownershipSettled()
    const before = { ...hub.visibility.ownershipKeeper }
    await new Promise((done) => setTimeout(done, 3500))
    const after = hub.visibility.ownershipKeeper
    // The keeper still passes, every second, and finds nothing to read or to say.
    expect(after.passes - before.passes).toBeGreaterThanOrEqual(2)
    expect(after.read - before.read).toBe(0)
    expect(after.wrote - before.wrote).toBe(0)
    // The pruner lets the carried rows go at once.
    await new JournalPruner(hub.db, createLogger('ownership')).pass()
    const left = await hub.db.query('SELECT 1 FROM link_journal WHERE xid >= pg_snapshot_xmax(pg_current_snapshot())')
    expect(left.rowCount).toBe(0)
  })
})

describe('many paths that start alike', () => {
  const KINDS = Array.from({ length: 20 }, (_, i) => `kind${i}`)
  // Each kind is opened to the people of a team two ways, as a rule's `owners.through` opens many kinds through one relation.
  const OPENS = KINDS.flatMap((k) => [{ path: `team.<-${k}:team`, opens: k }, { path: `<-lead.<-${k}:team`, opens: k }])
  const DEE = { blueprint: 'user', key: 'dee@example.org' }
  let keeper: Ownership

  /** What each kind is opened to Dee, as a fresh walk of the database finds it. */
  async function fresh(): Promise<Record<string, string[]>> {
    const ends = await hub.reader.reachAll([DEE], OPENS.map((p) => p.path))
    const out: Record<string, string[]> = {}
    for (const p of OPENS) for (const id of ends.get(p.path)?.get(entityId(DEE)) ?? []) (out[p.opens] ??= []).push(id)
    for (const k of Object.keys(out)) out[k] = [...new Set(out[k])].sort()
    return out
  }
  const opened = (got: Map<string, { opened: ReadonlyMap<string, ReadonlySet<string>> }>) =>
    Object.fromEntries([...got.get(entityId(DEE))!.opened].filter(([, ids]) => ids.size).map(([k, ids]) => [k, [...ids].sort()]))

  beforeAll(async () => {
    for (const k of KINDS) expect((await admin(`/v1/blueprints/${k}`, put({ title: k, fields: {}, relations: { team: { target: 'team' } } }))).status).toBe(200)
    expect((await admin('/v1/entities', post({ blueprint: 'user', key: DEE.key, title: 'Dee', relations: { team: 'red' } }))).status).toBe(201)
    for (const [i, k] of KINDS.entries()) for (let n = 0; n < 3; n++) {
      expect((await admin('/v1/entities', post({ blueprint: k, key: `${k}-${n}`, title: `${k} ${n}`, relations: { team: TEAMS[(i + n) % TEAMS.length] } }))).status).toBe(201)
    }
    // A keeper of these paths alone: the hub's own keeps other paths, and two keepers of different paths undo each other.
    await hub.visibility.stopOwnership()
    keeper = new Ownership(hub.walks, hub.blueprints, createLogger('ownership'), () => {}, true)
    keeper.setPaths(OWNS, OPENS, 'user')
  })

  afterAll(async () => {
    await keeper.stop()
  })

  it('keeps and moves what every path opens, as a fresh walk finds it', async () => {
    await keeper.settled()
    const first = await countingOwnershipWait(() => keeper.of([DEE], entityId(DEE)))
    expect(first.waited.first).toBe(0)
    expect(opened(first.value)).toEqual(await fresh())
    try {
      // Things of every kind move between teams, and Dee moves team: every path moves.
      for (const k of KINDS) await link(k, `${k}-0`, 'team', 'ui', 'team', 'blue')
      await link('user', DEE.key, 'team', 'ui', 'team', 'green')
      await keeper.settled()
      expect(opened(await keeper.of([DEE]))).toEqual(await fresh())
    } finally {
      for (const k of KINDS) await unlink(k, `${k}-0`, 'team', 'ui')
      await unlink('user', DEE.key, 'team', 'ui')
    }
    await keeper.settled()
    expect(opened(await keeper.of([DEE]))).toEqual(await fresh())
  })
})

describe('the journal of moved links', () => {
  it('lets go only of what is older than every look a hub may still trust', async () => {
    const pruner = new JournalPruner(hub.db, createLogger('ownership'))
    const before = Number((await hub.db.query<{ n: string }>('SELECT count(*)::text AS n FROM link_journal')).rows[0]!.n)
    expect(before).toBeGreaterThan(0)
    await pruner.pass()
    expect(Number((await hub.db.query<{ n: string }>('SELECT count(*)::text AS n FROM link_journal')).rows[0]!.n)).toBe(before)
    // An hour on, what was open then is let go.
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61 * 60_000)
    try {
      await link('thing', 't5', 'owner', 'pushed', 'user', 'cy@example.org')
      await pruner.pass()
    } finally {
      clock.mockRestore()
    }
    const after = Number((await hub.db.query<{ n: string }>('SELECT count(*)::text AS n FROM link_journal')).rows[0]!.n)
    expect(after).toBeLessThan(before)
  })
})
