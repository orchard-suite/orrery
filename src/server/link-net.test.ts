import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Entity } from '../shared/model.ts'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'
import type { Logger } from './log.ts'
import { Rules } from './rules.ts'

// The net under the re-link passes: on an estate whose relations inherit and
// match in every way there is, it names nothing while the links are right,
// and brings back whatever is broken without the database hearing of it.

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

let hub: Hub
let token = ''

const session = (path: string, init?: RequestInit) => hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } }, { surface: 'session' })
const machine = (path: string, init?: RequestInit) => hub.app.request(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...init?.headers } }, { surface: 'machine' })
const body = (v: unknown) => ({ body: JSON.stringify(v) })

type Said = { msg: string; fields: Record<string, unknown> }
/** Rules over the hub's database that keep what they log, as another hub that takes the lead would run them. */
async function another(): Promise<{ rules: Rules; said: Said[] }> {
  const said: Said[] = []
  const keep = (msg: string, fields?: Record<string, unknown>) => void said.push({ msg, fields: fields ?? {} })
  const log: Logger = { debug: keep, info: keep, warn: keep, error: keep, child: () => log }
  const rules = new Rules(hub.db, hub.blueprints, hub.reader, hub.events, log)
  await rules.load()
  return { rules, said }
}
const lastOf = (said: Said[], msg: string) => said.findLast((s) => s.msg === msg)?.fields

/** Every computed link, as one sorted list. */
const links = async () =>
  (await hub.db.query<{ link: string }>(`SELECT concat_ws(' ', source, key, '->', target_blueprint, target_key) AS link FROM relations WHERE layer IN ('rule', 'inherited') ORDER BY 1`)).rows.map((r) => r.link)

/** Changes rows with every trigger off, as nothing the hub hears of would: a restore, a hand in the database, a bug. */
const behindItsBack = (sql: string, params: unknown[] = []) =>
  hub.db.tx(async (c) => {
    await c.query('SET LOCAL session_replication_role = replica')
    return (await c.query(sql, params)).rowCount
  })

/** Passes until nothing moves. */
async function settle(rules: Rules = hub.rules): Promise<void> {
  for (let i = 0; i < 8; i++) {
    while (await hub.deriver.depth()) await hub.deriver.drain()
    const before = await links()
    await rules.evaluateMoved()
    if (JSON.stringify(await links()) === JSON.stringify(before) && !(await hub.deriver.depth())) return
  }
}

/** Settles, and says all of it was an hour ago: a pass asks again after what changed in the last minute, whatever moved. */
async function stood(): Promise<void> {
  await settle()
  await behindItsBack(`UPDATE entities SET updated_at = updated_at - interval '1 hour', deleted_at = deleted_at - interval '1 hour'`)
  await behindItsBack(`UPDATE derived SET derived_at = derived_at - interval '1 hour'`)
  await settle()
  // A look reads a journal row again while a transaction older than it still runs anywhere on the server, as one of another test's may.
  await behindItsBack('DELETE FROM link_journal')
}

/** A small estate made up by chance, the same each time. */
let seed = 7
const roll = (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return (seed >> 8) % n
}
const some = (of: string[], most: number) => [...new Set(Array.from({ length: roll(most + 1) }, () => of[roll(of.length)]!))]
const name = (kind: string, i: number) => `${kind}-${String.fromCharCode(97 + ((i * 7) % 26))}${i}`

const MODEL = `
blueprints:
  - id: region
    title: Region
    fields: {}
  - id: depot
    title: Depot
    fields:
      code: { type: string }
      codes: { type: array }
      place: { type: object }
      loud: { type: string, calculation: "lower(code)" }
    relations:
      region: { target: region }
      crates_here: { target: crate, many: true, inherit: "<-shelf:depot.<-crate:shelf" }
  - id: shelf
    title: Shelf
    fields: { colour: { type: string } }
    relations:
      depot: { target: depot }
      spare: { target: depot, many: true }
  - id: crate
    title: Crate
    fields:
      colour: { type: string }
      code: { type: string }
      codes: { type: array }
      place: { type: object }
      shout: { type: string, calculation: "lower(code)" }
    relations:
      shelf: { target: shelf }
      shelves: { target: shelf, many: true }
      depot: { target: depot, inherit: shelf.depot }
      first_depot: { target: depot, inherit: shelves.spare }
      every_depot: { target: depot, many: true, inherit: shelves.spare }
      region: { target: region, inherit: depot.region }
      nearby: { target: crate, many: true, inherit: "shelf.<-crate:shelf" }
      by_case:
        target: depot
        inherit:
          - { when: { field: colour, op: eq, value: red }, path: shelf.depot }
          - { when: { field: colour, op: eq, value: blue }, target: depot-a0 }
          - { path: shelves.spare }
          - { target: depot-h1 }
      coded: { target: depot }
      listed: { target: depot }
      tagged: { target: depot, many: true }
      placed: { target: depot }
      said: { target: depot }
      titled: { target: depot }
relationRules:
  - { id: crate.coded, blueprint: crate, relation: coded, optional: true, match: { target: depot, where: "target.code == source.code" } }
  - { id: crate.listed, blueprint: crate, relation: listed, optional: true, match: { target: depot, where: "target.code == source.codes" } }
  - { id: crate.tagged, blueprint: crate, relation: tagged, optional: true, match: { target: depot, where: "target.codes == source.codes" } }
  - { id: crate.placed, blueprint: crate, relation: placed, optional: true, match: { target: depot, where: "target.key == source.place.depot" } }
  - { id: crate.said, blueprint: crate, relation: said, optional: true, match: { target: depot, where: "target.loud == source.shout" } }
  - { id: crate.titled, blueprint: crate, relation: titled, optional: true, match: { target: depot, where: "target.title == source.code" } }
`

beforeAll(async () => {
  hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'none', FINDINGS_SETTLE_SECONDS: '0' }), 'test', { reset: true })
  await hub.sources.save('estate', { title: 'estate', class: 'pusher', blueprints: ['*'], deleteGrant: [], cadence: null })
  token = (await hub.sources.issueToken('source', 'estate', { source: 'estate' })).token
  const brought = await session('/v1/model/import', { method: 'POST', ...body({ yaml: MODEL }) })
  expect(((await brought.json()) as { errors: unknown[] }).errors).toEqual([])
  const regions = Array.from({ length: 3 }, (_, i) => name('region', i))
  const depots = Array.from({ length: 12 }, (_, i) => name('depot', i))
  const shelves = Array.from({ length: 20 }, (_, i) => name('shelf', i))
  const codes = ['A1', 'B2', 'C3', 'D4', 'E5', 'F6', 'G7']
  const colours = ['red', 'blue', 'green']
  const put = async (blueprint: string, key: string, entity: { title: string; fields?: Record<string, unknown>; relations?: Record<string, string | string[]> }) => {
    const res = await machine(`/v1/ingest/entities/${blueprint}/${key}`, { method: 'PUT', ...body(entity) })
    expect([200, 201], await res.clone().text()).toContain(res.status)
  }
  const one = (of: string[]) => of[roll(of.length)]!
  for (const key of regions) await put('region', key, { title: key })
  for (const [i, key] of depots.entries()) await put('depot', key, { title: i < 3 ? codes[i]! : key, fields: { code: one(codes), codes: some(codes, 3), place: { depot: key } }, relations: roll(4) ? { region: one(regions) } : {} })
  for (const key of shelves) await put('shelf', key, { title: key, fields: { colour: one(colours) }, relations: { ...(roll(5) ? { depot: one(depots) } : {}), spare: some(depots, 3) } })
  for (let i = 0; i < 60; i++) {
    const fields = { ...(roll(6) ? { colour: one(colours) } : {}), ...(roll(6) ? { code: one(codes) } : {}), codes: some([...codes, 'none'], 4), place: roll(3) ? { depot: one(depots) } : {} }
    // Some are set by the source itself, which wins over what they would inherit.
    await put('crate', name('crate', i), { title: name('crate', i), fields, relations: { ...(roll(6) ? { shelf: one(shelves) } : {}), shelves: some(shelves, 3), ...(roll(7) ? {} : { depot: one(depots) }), ...(roll(9) ? {} : { every_depot: some(depots, 2) }) } })
  }
  // One of several that match may be missing, and one a path steps through may be gone.
  await hub.db.query(`UPDATE entities SET state = 'missing' WHERE blueprint = 'depot' AND key = ANY($1)`, [[depots[4], depots[9]]])
  hub.rules.touch(['depot'])
  await hub.entities.tombstone([{ blueprint: 'shelf', key: shelves[3]! }, { blueprint: 'depot', key: depots[6]! }], 'estate', null, { reason: 'test' }, false)
  await settle()
}, 60_000)

afterAll(async () => {
  await hub.close()
})

describe('the net under the re-link passes', () => {
  it('names nothing while every link is what its rule or path says', async () => {
    const { rules, said } = await another()
    const before = await links()
    // Each kind of relation holds some, or there is nothing here to agree on.
    for (const relation of ['depot', 'first_depot', 'every_depot', 'region', 'nearby', 'by_case']) expect(before.filter((l) => l.startsWith(`inherit:crate.${relation} `)).length, relation).toBeGreaterThan(3)
    for (const rule of ['coded', 'listed', 'tagged', 'placed', 'said', 'titled']) expect(before.filter((l) => l.startsWith(`rule:crate.${rule} `)).length, rule).toBeGreaterThan(1)
    await rules.evaluateAll()
    expect(lastOf(said, 'every link compared')).toMatchObject({ workedOutAgain: 0, mended: 0 })
    expect(await links()).toEqual(before)
  })

  it('agrees with working every link out from nothing', async () => {
    const before = await links()
    await behindItsBack(`DELETE FROM relations WHERE layer IN ('rule', 'inherited')`)
    await hub.db.query('DELETE FROM relink_state')
    const { rules, said } = await another()
    await rules.evaluateMoved()
    expect(lastOf(said, 're-link pass')).toMatchObject({ changed: 'everything', net: false })
    await settle(rules)
    expect(await links()).toEqual(before)
  })

  it('finds a link broken behind the hub’s back, whichever way it is wrong, and mends it', async () => {
    const right = await links()
    const sources = [...new Set(right.map((l) => l.split(' ')[0]!))]
    expect(sources).toHaveLength(13)
    for (const source of sources) {
      const { blueprint, relation, layer, target } = (await hub.db.query<{ blueprint: string; relation: string; layer: string; target: string }>('SELECT DISTINCT blueprint, relation, layer, target_blueprint AS target FROM relations WHERE source = $1', [source])).rows[0]!
      const breaks = {
        gone: () => behindItsBack(`DELETE FROM relations WHERE ctid = (SELECT ctid FROM relations WHERE source = $1 ORDER BY key, target_key LIMIT 1)`, [source]),
        'one too many': () =>
          behindItsBack(
            `INSERT INTO relations (blueprint, key, relation, layer, source, target_blueprint, target_key)
             SELECT $1, e.key, $2, $3, $4, $5, t.key FROM entities e, entities t WHERE e.blueprint = $1 AND t.blueprint = $5 AND e.state <> 'deleted' AND t.state <> 'deleted'
               AND NOT EXISTS (SELECT 1 FROM relations r WHERE r.source = $4 AND r.key = e.key AND r.target_key = t.key) ORDER BY e.key, t.key LIMIT 1`,
            [blueprint, relation, layer, source, target],
          ),
        elsewhere: () =>
          behindItsBack(
            `UPDATE relations r SET target_key = (SELECT t.key FROM entities t WHERE t.blueprint = $2 AND t.state <> 'deleted' AND NOT EXISTS (SELECT 1 FROM relations o WHERE o.source = $1 AND o.key = r.key AND o.target_key = t.key) ORDER BY t.key LIMIT 1)
             WHERE ctid = (SELECT ctid FROM relations WHERE source = $1 ORDER BY key DESC, target_key LIMIT 1)`,
            [source, target],
          ),
      }
      for (const [how, breakIt] of Object.entries(breaks)) {
        await stood()
        expect(await breakIt(), `${source}: ${how}`).toBe(1)
        // Nothing said so: the pass that follows what moved finds nothing.
        await hub.rules.evaluateMoved()
        const { rules, said } = await another()
        expect(await links(), `${source}: ${how}`).not.toEqual(right)
        await rules.evaluateAll()
        expect((lastOf(said, 'links were wrong and nothing had said so: the net mended them')?.mended as string[]) ?? [], `${source}: ${how}`).toContain(source)
        await settle()
        expect(await links(), `${source}: ${how}`).toEqual(right)
      }
    }
  }, 60_000)

  it('mends a wrong link on its own time, with nobody asking for it', async () => {
    await stood()
    const right = await links()
    await behindItsBack(`DELETE FROM relations WHERE source = 'inherit:crate.nearby'`)
    await hub.rules.evaluateDue(60 * 60_000)
    await hub.rules.settled()
    expect(await links()).not.toEqual(right)
    await hub.db.query(`UPDATE relink_state SET all_at = now() - interval '2 hours'`)
    const { rules } = await another()
    await rules.evaluateDue(60 * 60_000)
    await settle()
    expect(await links()).toEqual(right)
  })
})

describe('saving a part of the model', () => {
  /** What the passes a change asks for worked out whole. */
  async function worked(change: () => Promise<Response>): Promise<{ everyEntity: string[]; passes: Said[] }> {
    const said: Said[] = []
    const inner = hub.rules as unknown as { log: Logger }
    const spy = vi.spyOn(inner.log, 'info').mockImplementation((msg, fields) => void said.push({ msg, fields: fields ?? {} }))
    const res = await change()
    expect(res.status, await res.clone().text()).toBe(200)
    await hub.rules.settled()
    await hub.rules.evaluateMoved()
    spy.mockRestore()
    return { everyEntity: said.filter((s) => s.msg === 'relation inherited' && s.fields.asked === 'every entity').map((s) => `${String(s.fields.blueprint)}.${String(s.fields.relation)}`), passes: said.filter((s) => s.msg === 're-link pass') }
  }
  const patch = (id: string, change: unknown) => Promise.resolve(session(`/v1/blueprints/${id}`, { method: 'PATCH', ...body(change) }))

  it('that no link depends on, such as a description, starts no look at the links', async () => {
    await settle()
    const { everyEntity, passes } = await worked(() => patch('crate', { description: 'What is stacked on a shelf.', fields: { colour: { title: 'Colour', description: 'Painted on its side.' } } }))
    expect(everyEntity).toEqual([])
    expect(passes).toEqual([])
    expect(hub.blueprints.get('crate')?.description).toBe('What is stacked on a shelf.')
  })

  it('that one link depends on works out that one, and no other', async () => {
    const { everyEntity, passes } = await worked(() => patch('crate', { relations: { first_depot: { inherit: 'shelf.spare' } } }))
    // The one whose cases ask what a crate says, and the rule that matches on a worked-out field, read the crate's definition too, whatever of it moved.
    expect(everyEntity.sort()).toEqual(['crate.by_case', 'crate.first_depot'])
    expect(passes[0]?.fields).toMatchObject({ net: false })
    expect((passes[0]?.fields.changed as string[]).sort()).toEqual(['inherit:crate.by_case', 'inherit:crate.first_depot', 'rule:crate.said'])
    const crates = (await hub.reader.list({ blueprint: 'crate' })).entities
    const shelves = new Map((await hub.reader.list({ blueprint: 'shelf' })).entities.map((s: Entity) => [s.key, s]))
    const firsts = crates.flatMap((c: Entity) => (c.relations.first_depot ?? []).map((d) => [c.key, d.key] as const))
    expect(firsts.length).toBeGreaterThan(3)
    for (const [crate, depot] of firsts) {
      const shelf = shelves.get(crates.find((c: Entity) => c.key === crate)!.relations.shelf![0]!.key)!
      expect(shelf.relations.spare!.map((d) => d.key)).toContain(depot)
    }
    await patch('crate', { relations: { first_depot: { inherit: 'shelves.spare' } } })
    await settle()
  })

  it('that a rule no longer fills lets its links go', async () => {
    expect((await links()).some((l) => l.startsWith('rule:crate.titled '))).toBe(true)
    expect((await session('/v1/rules/crate.titled', { method: 'DELETE' })).status).toBeLessThan(300)
    await settle()
    expect((await links()).some((l) => l.startsWith('rule:crate.titled '))).toBe(false)
  })
})

describe('the pass that follows what moved', () => {
  it('works a rule out again when only the state of what it matched moved', async () => {
    // Two depots answer to one code: the one still seen is linked, and neither where both are.
    const put = (key: string) => machine(`/v1/ingest/entities/depot/${key}`, { method: 'PUT', ...body({ title: key, fields: { code: 'Z9' } }) })
    await put('twin-one')
    await put('twin-two')
    await machine('/v1/ingest/entities/crate/crate-z', { method: 'PUT', ...body({ title: 'crate-z', fields: { code: 'Z9' } }) })
    await settle()
    const coded = async () => (await links()).filter((l) => l.startsWith('rule:crate.coded crate-z '))
    expect(await coded()).toEqual([])
    await hub.db.query(`UPDATE entities SET state = 'missing', updated_at = now() WHERE blueprint = 'depot' AND key = 'twin-one'`)
    hub.rules.touch(['depot'])
    await settle()
    expect(await coded()).toEqual(['rule:crate.coded crate-z -> depot twin-two'])
    const { said } = await compare()
    expect(lastOf(said, 'every link compared'), JSON.stringify(lastOf(said, 'links were wrong and nothing had said so: the net mended them'))).toMatchObject({ workedOutAgain: 0 })
  })

  it('works a relation with a condition out again when a link it reads moves', async () => {
    await machine('/v1/ingest/entities/shelf/shelf-z', { method: 'PUT', ...body({ title: 'shelf-z', relations: { depot: 'twin-one' } }) })
    await machine('/v1/ingest/entities/crate/crate-z', { method: 'PUT', ...body({ title: 'crate-z', fields: { code: 'Z9', colour: 'red' }, relations: { shelf: 'shelf-z' } }) })
    await settle()
    const byCase = async () => (await links()).filter((l) => l.startsWith('inherit:crate.by_case crate-z '))
    expect(await byCase()).toEqual(['inherit:crate.by_case crate-z -> depot twin-one'])
    // A move the hub reads from the journal alone: another hub's, whose word of it is not here yet.
    await hub.db.query(`UPDATE relations SET target_key = 'twin-two' WHERE blueprint = 'shelf' AND key = 'shelf-z' AND relation = 'depot'`)
    hub.rules.touch(['region'])
    await settle()
    expect(await byCase()).toEqual(['inherit:crate.by_case crate-z -> depot twin-two'])
  })

  /** Every link compared, by rules of their own. */
  async function compare(): Promise<{ said: Said[] }> {
    const { rules, said } = await another()
    await rules.evaluateAll()
    return { said }
  }
})
