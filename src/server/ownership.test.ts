import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { entityId } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import type { Db } from './db.ts'
import { createHub, type Hub } from './hub.ts'
import { createLogger } from './log.ts'
import { IDLE_MS, JournalPruner, Ownership, countingOwnershipWait } from './ownership.ts'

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
  for (const p of OWNS) for (const id of ends.get(p.path)?.get(entityId(me)) ?? []) (out[id] ??= []).push(p.as)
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
    for (let step = 0; step < 300; step++) {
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
      for (const p of PEOPLE) expect(await kept(p), `${p} after step ${step}`).toEqual(await walked(p))
    }
  })
})

describe('a read of what people own beside other work', () => {
  const CROWD = Array.from({ length: 200 }, (_, i) => `crowd${i}@example.org`)
  const user = (address: string) => ({ blueprint: 'user', key: address })

  /** Holds every step of a walk on `db` that starts from at least `size` entities until `release` is called, and says when one is held. */
  function holdWalksOf(size: number, db: Db = hub.db): { held: Promise<void>; release: () => void; restore: () => void } {
    const original = db.query.bind(db)
    let release = () => {}
    const gate = new Promise<void>((done) => (release = done))
    let heldNow = () => {}
    const held = new Promise<void>((done) => (heldNow = done))
    const spy = vi.spyOn(db, 'query').mockImplementation((async (sql: string, values?: unknown[]) => {
      if (sql.includes('JOIN relations r') && Array.isArray(values?.[0]) && values[0].length >= size) {
        heldNow()
        await gate
      }
      return original(sql, values)
    }) as typeof db.query)
    return { held, release, restore: () => spy.mockRestore() }
  }

  /** The answer, or 'late' when it takes longer than `ms`. */
  const within = <T,>(ms: number, work: Promise<T>): Promise<T | 'late'> => Promise.race([work, new Promise<'late'>((done) => setTimeout(() => done('late'), ms))])

  beforeAll(async () => {
    for (const p of CROWD) expect((await admin('/v1/entities', post({ blueprint: 'user', key: p, title: p }))).status).toBe(201)
  })

  it('answers a person walked before, and one never walked, while a walk of two hundred people is under way', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS)
    await owning.of([user('ada@example.org')])
    const hold = holdWalksOf(CROWD.length)
    try {
      const crowd = owning.of(CROWD.map(user))
      await hold.held
      // Something moves while the crowd is walked: the look that reads it runs beside the walk, not after it.
      await link('thing', 't8', 'owner', 'pushed', 'user', 'ada@example.org')
      owning.moved()
      expect(await within(2_000, owning.settled())).not.toBe('late')
      const ada = await within(2_000, owning.of([user('ada@example.org')]))
      expect(ada).not.toBe('late')
      expect([...(ada as Map<string, { ids: ReadonlyMap<string, string[]> }>).get('user:ada@example.org')!.ids.keys()]).toContain('thing:t8')
      // A person nobody walked yet is walked alone, at once.
      const cy = await within(2_000, owning.of([user('cy@example.org')]))
      expect(cy).not.toBe('late')
      hold.release()
      expect((await crowd).size).toBe(CROWD.length)
    } finally {
      hold.release()
      hold.restore()
    }
  })

  it("answers a person's own front page while the hub walks two hundred people for the posture", async () => {
    await kept('bob@example.org')
    const bob = as('bob@example.org', 'User')
    const hold = holdWalksOf(CROWD.length, hub.walks)
    try {
      const posture = hub.visibility.warm(CROWD)
      await hold.held
      await link('thing', 't9', 'owner', 'pushed', 'user', 'bob@example.org')
      const began = performance.now()
      const mine = await within(2_000, Promise.resolve(bob('/v1/mine')))
      expect(mine).not.toBe('late')
      expect((mine as Response).status).toBe(200)
      expect(performance.now() - began).toBeLessThan(1_000)
      hold.release()
      await posture
    } finally {
      hold.release()
      hold.restore()
    }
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

  /** Holds every read of the link journal until `release` is called. */
  function holdLooks(): { release: () => void; restore: () => void } {
    const original = hub.db.query.bind(hub.db)
    let release = () => {}
    const gate = new Promise<void>((done) => (release = done))
    const spy = vi.spyOn(hub.db, 'query').mockImplementation((async (sql: string, values?: unknown[]) => {
      if (sql.includes('link_journal')) await gate
      return original(sql, values)
    }) as typeof hub.db.query)
    return { release, restore: () => spy.mockRestore() }
  }

  it('gives a person walked before what is known at once while a look reads what moved, and the look once it ends', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS)
    const before = [...(await owning.of([user('ada@example.org')])).get('user:ada@example.org')!.ids.keys()]
    const hold = holdLooks()
    try {
      await link('thing', 't10', 'owner', 'pushed', 'user', 'ada@example.org')
      owning.moved()
      // However many reads ask, none waits for the look.
      for (let i = 0; i < 10; i++) {
        const began = performance.now()
        const meanwhile = [...(await owning.of([user('ada@example.org')])).get('user:ada@example.org')!.ids.keys()]
        expect(performance.now() - began).toBeLessThan(50)
        expect(meanwhile).toEqual(before)
      }
      hold.release()
      // The look ends; the next read takes what it found.
      await vi.waitFor(async () => expect([...(await owning.of([user('ada@example.org')])).get('user:ada@example.org')!.ids.keys()]).toContain('thing:t10'))
    } finally {
      hold.release()
      hold.restore()
    }
  })

  it("waits for the look only on the caller's own write, and reads it", async () => {
    await kept('bob@example.org')
    await kept('cy@example.org')
    const original = hub.walks.query.bind(hub.walks)
    // Every look takes a while.
    const spy = vi.spyOn(hub.walks, 'query').mockImplementation((async (sql: string, values?: unknown[]) => {
      if (sql.includes('link_journal')) await new Promise((done) => setTimeout(done, 150))
      return original(sql, values)
    }) as typeof hub.walks.query)
    try {
      const asBob = await countingOwnershipWait(async () => {
        // Bob's own write, told in his own request.
        await link('thing', 't11', 'owner', 'pushed', 'user', 'bob@example.org')
        return hub.visibility.ownedKept('bob@example.org')
      }, () => 'bob@example.org')
      const bob = asBob.value
      expect(bob.state === 'known' && bob.ids.has('thing:t11')).toBe(true)
      expect(asBob.waited.on.look).toBeGreaterThan(100)
      // Cy did not write: her read waits for nothing while the look runs.
      await link('thing', 't11', 'owner', 'ui', 'user', 'cy@example.org')
      const asCy = await countingOwnershipWait(() => hub.visibility.ownedKept('cy@example.org'), () => 'cy@example.org')
      expect(asCy.waited.ms).toBeLessThan(50)
      expect(asCy.waited.on.look).toBe(0)
    } finally {
      spy.mockRestore()
      await unlink('thing', 't11', 'owner', 'ui')
    }
  })

  it('lists the actions a person may run by their homes without waiting on a look, however many there are', async () => {
    await link('thing', 't11', 'owner', 'pushed', 'user', 'bob@example.org')
    const homed = Array.from({ length: 20 }, (_, i) => `homed${i}`)
    for (const id of homed) expect((await admin(`/v1/actions/${id}`, put({ title: id, backend: { type: 'caller' }, inputs: {}, home: 'thing:t11', access: { home: ['owner'] } }))).status).toBe(200)
    await kept('bob@example.org')
    const bob = as('bob@example.org', 'User')
    // Writes stream in, and every look is slow.
    const original = hub.walks.query.bind(hub.walks)
    const spy = vi.spyOn(hub.walks, 'query').mockImplementation((async (sql: string, values?: unknown[]) => {
      if (sql.includes('link_journal')) await new Promise((done) => setTimeout(done, 200))
      return original(sql, values)
    }) as typeof hub.walks.query)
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
      // Each action's home is judged from what is known: twenty homes never add up to twenty waits.
      expect(performance.now() - began).toBeLessThan(500)
      expect(listed.actions.filter((a) => homed.includes(a.id) && a.canRun)).toHaveLength(homed.length)
    } finally {
      going = false
      await writing
      spy.mockRestore()
      for (const id of homed) await admin(`/v1/actions/${id}`, { method: 'DELETE' })
    }
  })

  it('reads each row of the journal once, though an old transaction stays open', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS)
    await owning.of([user('ada@example.org')])
    const pg = await import('pg').then(({ default: m }) => new m.Client({ connectionString: DATABASE_URL }))
    await pg.connect()
    const original = hub.db.query.bind(hub.db)
    const rows: number[] = []
    const spy = vi.spyOn(hub.db, 'query').mockImplementation((async (sql: string, values?: unknown[]) => {
      const res = await original(sql, values)
      if (sql.includes('link_journal')) rows.push(res.rows.filter((r: { seq?: string | null }) => r.seq !== null).length)
      return res
    }) as typeof hub.db.query)
    try {
      // A transaction that stays open holds back what every snapshot shows as done.
      await pg.query('BEGIN')
      await pg.query('SELECT pg_current_xact_id()')
      for (let i = 0; i < 5; i++) await link('thing', `t${i}`, 'owner', 'pushed', 'user', 'ada@example.org')
      owning.moved()
      await owning.settled()
      expect(rows.at(-1)).toBeGreaterThan(0)
      // The hub's own reader of what people own reads them too: let it.
      await hub.visibility.ownershipSettled()
      rows.length = 0
      for (let i = 0; i < 2; i++) {
        owning.moved()
        await owning.settled()
      }
      expect(rows.length).toBeGreaterThanOrEqual(2)
      expect(rows.every((n) => n === 0)).toBe(true)
    } finally {
      spy.mockRestore()
      await pg.query('ROLLBACK')
      await pg.end()
    }
  })

  it('moves a crowd in place with a statement a step, not one a person', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS)
    const crowd = CROWD.slice(0, 60)
    await hub.db.query(`INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key) SELECT 'user', k, 'team', 'pushed', 'test:crowd', 'team', 'blue' FROM unnest($1::text[]) AS k ON CONFLICT DO NOTHING`, [crowd])
    await owning.of(crowd.map(user))
    const statements = vi.spyOn(hub.db, 'query')
    try {
      // The whole crowd moves to another team at once: each of them reaches its things anew.
      await hub.db.query(`UPDATE relations SET target_key = 'green' WHERE blueprint = 'user' AND relation = 'team' AND source = 'test:crowd'`)
      statements.mockClear()
      owning.moved()
      await owning.settled()
      expect(statements.mock.calls.filter(([sql]) => String(sql).includes('JOIN relations r')).length).toBeLessThan(10)
      const got = await owning.of([user(crowd[0]!)])
      const ids = Object.fromEntries([...got.get(`user:${crowd[0]}`)!.ids].map(([id, roles]) => [id, [...roles].sort()]))
      expect(ids).toEqual(await walked(crowd[0]!))
    } finally {
      statements.mockRestore()
      await hub.db.query(`DELETE FROM relations WHERE source = 'test:crowd'`)
    }
  })

  it('works a look out for the people a move reaches, never everyone kept', async () => {
    const log = createLogger('ownership')
    const said = vi.spyOn(log, 'debug')
    const owning = new Ownership(hub.db, hub.blueprints, log)
    owning.setPaths(OWNS)
    await owning.of([...CROWD.map(user), user('ada@example.org')])
    expect(owning.kept).toBe(CROWD.length + 1)
    try {
      // A thing moves to Ada's own name: the crowd owns nothing it reaches.
      await link('thing', 't11', 'owner', 'ui', 'user', 'ada@example.org')
      said.mockClear()
      owning.moved()
      await owning.settled()
      const moved = said.mock.calls.find(([msg]) => msg === 'what people own moved in place')?.[1]
      expect(moved?.people).toBe(CROWD.length + 1)
      expect(moved?.moved).toBe(1)
      const ada = await owning.of([user('ada@example.org')])
      expect(Object.fromEntries([...ada.get('user:ada@example.org')!.ids].map(([id, roles]) => [id, [...roles].sort()]))).toEqual(await walked('ada@example.org'))
    } finally {
      await unlink('thing', 't11', 'owner', 'ui')
    }
  })

  it('runs one look for many reads after many moves', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS)
    await owning.of([user('ada@example.org'), user('bob@example.org')])
    const statements = vi.spyOn(hub.db, 'query')
    try {
      for (let i = 0; i < 5; i++) {
        await link('thing', `t${i}`, 'team', 'pushed', 'team', 'blue')
        owning.moved()
      }
      statements.mockClear()
      await Promise.all(Array.from({ length: 20 }, (_, i) => owning.of([user(i % 2 ? 'ada@example.org' : 'bob@example.org')])))
      await owning.settled()
      // The reads share the look the moves started, and the one that settles them.
      expect(statements.mock.calls.filter(([sql]) => String(sql).includes('link_journal')).length).toBeLessThanOrEqual(2)
    } finally {
      statements.mockRestore()
    }
  })

  it('walks people who ask at once together, in a few walks, never one a person', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS)
    const people = CROWD.slice(100, 160).map(user)
    const statements = vi.spyOn(hub.db, 'query')
    try {
      // Sixty people ask at once, each alone, as when a hub starts and every page reconnects.
      const got = await Promise.all(people.map((p) => owning.of([p])))
      const walks = statements.mock.calls.filter(([sql]) => String(sql).includes('pg_current_snapshot()::text AS snapshot')).length
      // The first two start at once; everyone who asks while they run is walked together in the next.
      expect(walks).toBeLessThanOrEqual(3)
      expect(statements.mock.calls.length).toBeLessThanOrEqual(walks * (1 + 3))
      expect(got.every((m, i) => m.has(entityId(people[i]!)))).toBe(true)
      expect(owning.kept).toBe(people.length)
    } finally {
      statements.mockRestore()
    }
  })

  it('lets go of people nobody asked about lately, and walks one afresh when asked again', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS)
    await owning.of(CROWD.slice(0, 20).map(user))
    await owning.of([user('ada@example.org')])
    expect(owning.kept).toBe(21)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + IDLE_MS + 60_000)
    try {
      // Ada is asked again first; the crowd is not.
      const ada = await owning.of([user('ada@example.org')])
      expect(ada.get('user:ada@example.org')!.ids.size).toBeGreaterThan(0)
      owning.moved()
      await owning.settled()
      expect(owning.kept).toBe(1)
      expect((await owning.of([user(CROWD[0]!)])).has(`user:${CROWD[0]}`)).toBe(true)
      expect(owning.kept).toBe(2)
    } finally {
      clock.mockRestore()
    }
  })
})

describe('what people own across a change of the model', () => {
  it('keeps every walk when the hub catches up, and walks afresh once a hop reads otherwise', async () => {
    const ask = () => countingOwnershipWait(() => hub.visibility.ownedKept('ada@example.org'), () => 'ada@example.org')
    await ask()
    // Taking the lead reads everything again and says the model moved: nothing any path reads did.
    await hub.catchUp()
    const kept = await ask()
    expect(kept.waited.walked).toBe(0)
    // A kind gains the relation an incoming hop of every kind reads (`team.<-team`): what it reaches may move.
    expect((await admin('/v1/blueprints/gadget', put({ title: 'Gadget', fields: {}, relations: { team: { target: 'team' } } }))).status).toBe(200)
    const after = await ask()
    expect(after.waited.walked).toBe(1)
    expect(after.value.state).toBe('known')
  })
})

describe('many paths that start alike', () => {
  const KINDS = Array.from({ length: 20 }, (_, i) => `kind${i}`)
  // Each kind is opened to the people of a team two ways, as a rule's `owners.through` opens many kinds through one relation.
  const OPENS = KINDS.flatMap((k) => [{ path: `team.<-${k}:team`, opens: k }, { path: `<-lead.<-${k}:team`, opens: k }])
  const DEE = { blueprint: 'user', key: 'dee@example.org' }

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
  })

  it('walks a person in one statement a depth, however many paths and relations, and finds what a fresh walk finds', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS, OPENS)
    const statements = vi.spyOn(hub.db, 'query')
    const { value, waited } = await countingOwnershipWait(() => owning.of([DEE], entityId(DEE)))
    const sent = statements.mock.calls.map(([sql]) => String(sql))
    statements.mockRestore()
    // Forty-four paths over twenty-two relations, three hops deep at most: the journal's snapshot and one read a depth
    // that reaches anything.
    expect(sent.filter((sql) => sql.includes('JOIN relations r')).length).toBeLessThanOrEqual(3)
    expect(sent.length).toBeLessThanOrEqual(4)
    expect(waited.walked).toBe(1)
    expect(waited.walk.statements).toBe(sent.length)
    expect(waited.walk.runMs).toBeGreaterThan(0)
    expect(opened(value)).toEqual(await fresh())
  })

  it('moves a person in place in two statements a depth at most, not one a path', async () => {
    const owning = new Ownership(hub.db, hub.blueprints, createLogger('ownership'))
    owning.setPaths(OWNS, OPENS)
    await owning.of([DEE])
    const statements = vi.spyOn(hub.db, 'query')
    try {
      // Things of every kind move between teams, and Dee moves team: every path moves.
      for (const k of KINDS) await link(k, `${k}-0`, 'team', 'ui', 'team', 'blue')
      await link('user', DEE.key, 'team', 'ui', 'team', 'green')
      statements.mockClear()
      owning.moved()
      await owning.settled()
      // Two reads a depth at most: the links of what moved, and the links on from what arrived.
      expect(statements.mock.calls.filter(([sql]) => String(sql).includes('JOIN relations r')).length).toBeLessThanOrEqual(6)
      expect(opened(await owning.of([DEE]))).toEqual(await fresh())
    } finally {
      statements.mockRestore()
      for (const k of KINDS) await unlink(k, `${k}-0`, 'team', 'ui')
      await unlink('user', DEE.key, 'team', 'ui')
    }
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
