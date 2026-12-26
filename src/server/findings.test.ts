import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadConfig } from './config.ts'
import { createHub, type Hub } from './hub.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
const config = (role: 'all' | 'api') => loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'none', ROLE: role, FINDINGS_SETTLE_SECONDS: '0' })

// A hub that does the background work, and one beside it that only serves, on one database.
let working: Hub
let serving: Hub

beforeAll(async () => {
  working = await createHub(config('all'), 'test', { reset: true })
  serving = await createHub(config('api'), 'test')
  await serving.bridge.start()
  await working.blueprints.save({ id: 'gadget', title: 'Gadget', fields: {}, relations: { part: { target: 'gadget' } } }, { kind: 'ui' }, 'test', async () => [])
  await serving.catchUp()
  // The serving hub hears of the save on its own time, and reads everything again then: let it, before a test counts its reads.
  await vi.waitFor(() => expect(serving.blueprints.get('gadget')).toBeTruthy())
  await new Promise((done) => setTimeout(done, 200))
  await serving.bridge.settled()
})

afterAll(async () => {
  await serving.close()
  await working.close()
})

const lonely = (found: { kind: string; entity?: { key: string } }[]) => found.filter((f) => f.kind === 'no_relations').map((f) => f.entity?.key).sort()

describe('findings on a hub that only serves', () => {
  it('gives what the working hub kept, and never works them out itself', async () => {
    await working.entities.createFromUi({ blueprint: 'gadget', key: 'g1', title: 'G1' }, 'test')
    expect(lonely(await working.findings.list())).toEqual(['g1'])
    const statements = vi.spyOn(serving.db, 'query')
    try {
      // The serving hub hears through the bridge that new ones were kept, on its own time.
      await vi.waitFor(async () => expect(lonely(await serving.findings.list())).toEqual(['g1']))
      // Reads of what was kept; nothing that reads the estate.
      expect(statements.mock.calls.map(([sql]) => String(sql)).filter((sql) => !sql.includes('findings_kept'))).toEqual([])
    } finally {
      statements.mockRestore()
    }
  })

  it('reads them again when the working hub keeps new ones', async () => {
    await working.entities.createFromUi({ blueprint: 'gadget', key: 'g2', title: 'G2' }, 'test')
    working.lists.moved(null)
    await vi.waitFor(async () => expect(lonely(await working.findings.list())).toEqual(['g1', 'g2']))
    await vi.waitFor(async () => expect(lonely(await serving.findings.list())).toEqual(['g1', 'g2']))
  })

  it('gives what was kept while a working hub that just started works out its first', async () => {
    const again = await createHub(config('all'), 'test')
    try {
      const first = await again.findings.list()
      // What the hub before it kept, at once; the hub's own are worked out behind it.
      expect(lonely(first)).toEqual(['g1', 'g2'])
      await vi.waitFor(async () => expect(lonely(await again.findings.list())).toEqual(['g1', 'g2']))
    } finally {
      await again.close()
    }
  })
})

describe('the scans of every link', () => {
  type Ref = { blueprint: string; key: string }
  type Moved = { entities: Map<string, Ref>; links: Map<string, Ref> }
  type Scans = { danglingRows(scanned: unknown, moved: Moved | null): Promise<unknown[]>; lonelyRows(from: string[], defined: unknown, at: Ref[] | null): Promise<unknown[]>; scans: unknown }
  const keys = (at: Ref[] | null) => at && at.map((r) => `${r.blueprint}:${r.key}`).sort()
  const dangling = (found: { kind: string; title: string }[]) => found.filter((f) => f.kind === 'dangling_relation').map((f) => f.title).sort()
  const scans = () => working.findings as unknown as Scans

  beforeAll(async () => {
    await working.blueprints.save({ id: 'widget', title: 'Widget', fields: {}, relations: { gadget: { target: 'gadget' } } }, { kind: 'ui' }, 'test', async () => [])
    working.lists.moved(null)
    await working.findings.list()
  })

  it('reads again only the entities the journal says moved', async () => {
    const dangled = vi.spyOn(scans(), 'danglingRows')
    const lonelies = vi.spyOn(scans(), 'lonelyRows')
    try {
      await working.entities.createFromUi({ blueprint: 'widget', key: 'w1', title: 'W1', relations: {} }, 'test')
      working.lists.moved(null)
      await vi.waitFor(async () => expect(lonely(await working.findings.list())).toEqual(['g1', 'g2', 'w1']))
      expect(dangled.mock.calls.map(([, moved]) => moved && [keys([...moved.entities.values()]), moved.links.size])).toEqual([[['widget:w1'], 0]])
      expect(lonelies.mock.calls.map(([, , at]) => keys(at))).toEqual([['widget:w1']])

      // A pass with nothing moved reads neither.
      dangled.mockClear()
      lonelies.mockClear()
      working.lists.moved(null)
      await working.findings.list()
      await vi.waitFor(() => expect((working.findings as unknown as { worked: boolean }).worked).toBe(true))
      await new Promise((done) => setTimeout(done, 50))
      expect(dangled).not.toHaveBeenCalled()
      expect(lonelies).not.toHaveBeenCalled()
    } finally {
      dangled.mockRestore()
      lonelies.mockRestore()
    }
  })

  it('hears of an entity that is hidden, goes missing, or is renamed, though no link moved', async () => {
    await working.entities.createFromUi({ blueprint: 'widget', key: 'w2', title: 'W2', relations: { gadget: ['g2'] } }, 'test')
    working.lists.moved(null)
    await vi.waitFor(async () => expect(lonely(await working.findings.list())).toEqual(['g1', 'w1']))
    await working.db.query(`UPDATE entities SET hidden = true WHERE blueprint = 'gadget' AND key = 'g1'`)
    await working.db.query(`UPDATE entities SET state = 'missing' WHERE blueprint = 'gadget' AND key = 'g2'`)
    await working.db.query(`UPDATE entities SET title = 'W2 renamed' WHERE blueprint = 'widget' AND key = 'w2'`)
    working.lists.moved(null)
    await vi.waitFor(async () => {
      const found = await working.findings.list()
      expect(lonely(found)).toEqual(['w1'])
      expect(dangling(found)).toEqual(['W2 renamed → gadget:g2 is missing'])
    })
    // A whole read finds the same.
    const kept = await working.findings.list()
    scans().scans = null
    working.lists.moved(null)
    const whole = vi.spyOn(scans(), 'danglingRows')
    try {
      await vi.waitFor(async () => {
        await working.findings.list()
        expect(whole.mock.calls.map(([, moved]) => moved)).toEqual([null])
      })
    } finally {
      whole.mockRestore()
    }
    const found = await working.findings.list()
    expect(lonely(found)).toEqual(lonely(kept))
    expect(dangling(found)).toEqual(dangling(kept))
  })
})
