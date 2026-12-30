import { describe, expect, it } from 'vitest'
import { INPUT_KINDS, withoutAttached } from './input-kinds.ts'
import { inSentence, partWords, plannedAlike, plannedCounts, plannedGroups, plannedOrder, plannedShort, plannedText, plannedWho, readPlanned, underTitle, unnamedIds, withNames, type Planned, type PlannedThing } from './planned.ts'

const plan: Planned = {
  items: [
    { act: 'add', kind: 'blob_container', name: 'reports' },
    { act: 'remove', kind: 'app_registration', name: 'legacy-portal' },
    { act: 'replace', kind: 'federated_credential', name: 'deploy', parts: [{ name: 'issuer', how: 'replaces' }, { name: 'id', how: 'later' }] },
    { act: 'add', kind: 'blob_container', name: 'exports' },
  ],
}

describe('a plan of changes', () => {
  it('reads an object or JSON text of one, and keeps only what it names', () => {
    const read = readPlanned(JSON.stringify({ items: [{ act: 'change', name: 'web', kind: 'app', extra: 1, parts: [{ name: 'size', how: 'changed', note: 'x' }] }] }))
    expect(read).toEqual({ ok: true, planned: { items: [{ act: 'change', name: 'web', kind: 'app', parts: [{ name: 'size', how: 'changed' }] }] } })
  })

  it('refuses what is not a plan, naming the item', () => {
    expect(readPlanned('nope')).toMatchObject({ ok: false })
    expect(readPlanned({ items: [{ act: 'destroy', name: 'a' }] })).toMatchObject({ ok: false, error: expect.stringContaining('item 1: act') })
    expect(readPlanned({ items: [{ act: 'add', name: '' }] })).toMatchObject({ ok: false, error: expect.stringContaining('item 1') })
    expect(readPlanned({ items: [{ act: 'add', name: 'a', parts: [{ name: 'b', how: 'moved' }] }] })).toMatchObject({ ok: false })
  })

  it('counts and orders riskiest first, and says it in one sentence', () => {
    expect(plannedCounts(plan)).toEqual([['remove', 1], ['replace', 1], ['add', 2]])
    expect(plannedOrder(plan).map((i) => i.name)).toEqual(['legacy-portal', 'deploy', 'reports', 'exports'])
    expect(plannedText(plan)).toBe('Removes 1, replaces 1, and adds 2.')
    expect(plannedText({ items: [{ act: 'add', name: 'a' }, { act: 'change', name: 'b' }] })).toBe('Changes 1 and adds 1.')
    expect(plannedText({ items: [] })).toBe('Changes nothing.')
  })

  it('is an input kind whose value a list of runs says in one sentence', () => {
    expect(INPUT_KINDS.planned.check({}, plan, { today: '2026-12-04' })).toEqual({ ok: true, value: plan })
    expect(withoutAttached({ planned: { type: 'planned' } }, { planned: plan })).toEqual({ planned: 'Removes 1, replaces 1, and adds 2.' })
  })
})

describe('a plan said in plain words', () => {
  const graph = { title: 'Directory', icon: 'microsoft', about: 'directory' }
  const reader = { title: 'reader-app', icon: 'azure_managed_identities', about: 'managed identity' }
  const grant = (can: string, role: string, act: 'add' | 'remove' = 'add', on: PlannedThing = graph) => ({ act, kind: 'app_role_assignment', name: `grant.${role}`, access: { who: reader, can, on, role, wide: 'whole directory' } })

  it('keeps the plain words, the access, the code, and where it lands', () => {
    const read = readPlanned({ where: { name: 'prod', live: true }, items: [{ ...grant('read every profile in', 'User.Read.All'), code: '+ resource "x" {}' }, { act: 'replace', name: 'insights', title: 'insights', parts: [{ name: 'location', title: 'region', how: 'replaces', was: 'centralus', now: 'eastus2' }] }] })
    expect(read).toEqual({
      ok: true,
      planned: {
        where: { name: 'prod', live: true },
        items: [
          { act: 'add', kind: 'app_role_assignment', name: 'grant.User.Read.All', access: { who: reader, can: 'read every profile in', on: graph, role: 'User.Read.All', wide: 'whole directory' }, code: '+ resource "x" {}' },
          { act: 'replace', name: 'insights', title: 'insights', parts: [{ name: 'location', title: 'region', how: 'replaces', was: 'centralus', now: 'eastus2' }] },
        ],
      },
    })
  })

  it('refuses plain words that break the rules, naming the item', () => {
    expect(readPlanned({ items: [{ act: 'add', name: 'a', icon: 'photo:abc' }] })).toMatchObject({ ok: false, error: expect.stringContaining('item 1: an icon') })
    expect(readPlanned({ items: [{ act: 'add', name: 'a', access: { who: reader, on: graph } }] })).toMatchObject({ ok: false, error: expect.stringContaining('item 1: access needs') })
    expect(readPlanned({ items: [{ act: 'add', name: 'a', code: 'x'.repeat(4001) }] })).toMatchObject({ ok: false, error: expect.stringContaining('code') })
    expect(readPlanned({ items: [], where: { live: true } })).toMatchObject({ ok: false, error: expect.stringContaining('where') })
  })

  it('says one thing gaining or losing access as that', () => {
    expect(plannedText({ items: [grant('read every profile in', 'User.Read.All'), grant('read every group in', 'GroupMember.Read.All')] })).toBe('reader-app gets 2 permissions on Directory.')
    const secret = (t: string) => ({ title: t, about: 'secret' })
    expect(plannedText({ items: [grant('read', 'r', 'remove', secret('a')), grant('read', 'r', 'remove', secret('b'))] })).toBe('reader-app loses access to 2 secrets.')
  })

  it('keeps the id under a name, and why a thing has none', () => {
    const lets = (who: PlannedThing, act: 'add' | 'remove' = 'remove') => ({ act, name: 'g', access: { who, can: 'read', on: graph } })
    const app = { title: 'reader-app', id: '11111111-1111-1111-1111-111111111111' }
    const lost = { title: app.id, id: app.id, unnamed: 'Name not found' }
    expect(readPlanned({ items: [lets(app), lets(lost)] })).toEqual({ ok: true, planned: { items: [lets(app), lets(lost)] } })
    expect(readPlanned({ items: [lets({ ...app, id: '' })] })).toMatchObject({ ok: false, error: expect.stringContaining('who: id') })
    expect(underTitle(app)).toBe(app.id)
    expect(underTitle(lost)).toBe('Name not found')
    expect(underTitle(graph)).toBeUndefined()
    expect(plannedWho({ items: [lets(app), lets(app)] })).toEqual(app)
    expect(plannedWho({ items: [lets(app), lets(app, 'add')] })).toBeUndefined()
    // Two apps that share a name are two apps, never one that loses two permissions.
    const twins: Planned = { items: [lets(app), lets({ ...app, id: '22222222-2222-2222-2222-222222222222' })] }
    expect(plannedWho(twins)).toBeUndefined()
    expect(plannedText(twins)).toBe('Takes 2 away.')
  })

  it('takes the catalog\'s name for what the backend could not name, and nothing else', () => {
    const id = '11111111-1111-1111-1111-111111111111'
    const lost = { title: id, id, unnamed: 'Name not found' }
    const app = { title: 'reader-app', id: '22222222-2222-2222-2222-222222222222' }
    const p: Planned = { items: [{ act: 'add', name: 'a', access: { who: lost, can: 'read', on: graph } }, { act: 'add', name: 'b', access: { who: app, can: 'read', on: graph } }, { act: 'add', name: 'c' }] }
    expect(unnamedIds(p)).toEqual([id])
    const names = { [id]: { title: 'job-starter', about: 'managed identity', entity: 'identity:job-starter' }, [app.id]: { title: 'other', entity: 'identity:other' } }
    const named = withNames(p, names)
    expect(named.items.map((i) => i.access?.who)).toEqual([{ title: 'job-starter', about: 'managed identity', id, entity: 'identity:job-starter' }, app, undefined])
    expect(underTitle(named.items[0]!.access!.who)).toBe(id)
    expect(withNames(p, undefined)).toBe(p)
    // A backend's own word for which entity a thing is is not read: a link is the hub's to give.
    expect(readPlanned({ items: [{ act: 'add', name: 'a', access: { who: { ...lost, entity: 'identity:x' }, can: 'read', on: graph } }] })).toMatchObject({ planned: { items: [{ access: { who: lost } }] } })
    expect(JSON.stringify(readPlanned({ items: [{ act: 'add', name: 'a', access: { who: { ...lost, entity: 'identity:x' }, can: 'read', on: graph } }] }))).not.toContain('identity:x')
  })

  it('says a plan of one access whole, and where it holds', () => {
    const use = (act: 'add' | 'remove'): Planned => ({ items: [{ act, name: 'g', access: { who: reader, can: 'use', on: { title: 'Ledger' }, in: 'Chat' } }] })
    expect(plannedText(use('add'))).toBe('Lets reader-app use Ledger in Chat.')
    expect(plannedText(use('remove'))).toBe('reader-app can no longer use Ledger in Chat.')
    expect(plannedText({ items: [grant('read every group in', 'r')] })).toBe('Lets reader-app read every group in Directory.')
  })

  it('counts by a kind of thing, never by a sentence the backend sent in its place', () => {
    const made = (about: string, kind?: string): Planned['items'][number] => ({ act: 'add', name: 'x', about, ...(kind ? { kind } : {}) })
    expect(plannedText({ items: [made('1 person gains it', 'Tool')] })).toBe('Makes 1 tool.')
    expect(plannedText({ items: [made('Role added in the east cluster', 'role_binding')] })).toBe('Makes 1 thing.')
    expect(plannedText({ items: [made('Managed identity', 'managed_identity'), made('Managed identity', 'managed_identity')] })).toBe('Makes 2 managed identities.')
  })

  it('keeps why it was asked for and the edits behind it, and counts neither', () => {
    const p: Planned = {
      items: [{ ...grant('use', 'g'), detail: 'Reads the whole directory.' }],
      why: 'give the readers the directory',
      asks: 'Who holds a tool is always a person\'s call',
      edits: [{ title: 'tools.yaml', says: '1 tool added', code: '+  - tool: directory' }],
    }
    expect(readPlanned(JSON.stringify(p))).toEqual({ ok: true, planned: p })
    expect(plannedCounts(p)).toEqual([['add', 1]])
    expect(plannedText(p)).toBe('Lets reader-app use Directory.')
    expect(readPlanned({ items: [], edits: [{ says: 'x' }] })).toMatchObject({ ok: false, error: expect.stringContaining('edit 1') })
    expect(readPlanned({ items: [], why: 3 })).toMatchObject({ ok: false, error: expect.stringContaining('why') })
    expect(readPlanned({ items: [{ act: 'add', name: 'a', detail: '' }] })).toMatchObject({ ok: false, error: expect.stringContaining('item 1: detail') })
  })

  it('says any other plan by what it does, riskiest first', () => {
    expect(plannedText({ items: [{ act: 'add', name: 'id', title: 'reader-app', about: 'Managed identity' }, grant('read', 'a'), grant('sign in as', 'b'), { ...grant('read', 'c'), act: 'remove' }] })).toBe('Makes 1 managed identity, gives 2 accesses, and takes 1 away.')
    expect(plannedText({ items: [{ act: 'change', name: 'dns', title: 'dns' }, { act: 'remove', name: 'web', title: 'web' }, { act: 'replace', name: 'ins', title: 'ins' }] })).toBe('Replaces 1 thing, removes 1 thing, and changes 1 thing.')
  })

  it('names what every number counts', () => {
    const setting = (act: 'add' | 'remove' | 'replace' | 'change' | 'import', n: number, about = 'Tool setting') => Array.from({ length: n }, (_, i) => ({ act, name: `${act}-${i}`, about }))
    expect(plannedText({ items: setting('change', 5) })).toBe('Changes 5 tool settings.')
    expect(plannedText({ items: [...setting('replace', 1, 'database'), ...setting('remove', 2, 'secret'), ...setting('import', 3)] })).toBe('Replaces 1 database, removes 2 secrets, and takes in 3 tool settings.')
    expect(plannedText({ items: [...setting('change', 1), ...setting('change', 1, 'secret')] })).toBe('Changes 2 things.')
    expect(plannedText({ items: [{ ...grant('read', 'a'), act: 'replace' }, { ...grant('read', 'b'), act: 'replace' }] })).toBe('Replaces 2 accesses.')
  })

  it('groups a plan riskiest first, grants apart from things', () => {
    const p: Planned = { items: [{ act: 'add', name: 'id' }, grant('read', 'a'), { act: 'remove', name: 'old' }, { ...grant('read', 'b'), act: 'remove' }, { act: 'replace', name: 'r' }, { act: 'change', name: 'c' }] }
    expect(plannedGroups(p).map(([g, l]) => [g, l.length])).toEqual([['removed', 1], ['replaced', 1], ['lost', 1], ['given', 1], ['changed', 1], ['made', 1]])
  })
})

describe('a plan in a list', () => {
  it('is its counts, riskiest first with access apart, and where it lands', () => {
    const access = { who: { title: 'reader' }, can: 'read', on: { title: 'token' } }
    const where = { name: 'prod', live: true }
    expect(plannedShort({ where, items: [{ act: 'add', name: 'a' }, { act: 'add', name: 'b', access }, { act: 'add', name: 'c', access }, { act: 'remove', name: 'd', access }, { act: 'remove', name: 'e' }] })).toEqual({ where, counts: [['removed', 1], ['lost', 1], ['given', 2], ['made', 1]] })
    expect(plannedShort({ items: [] })).toEqual({ counts: [] })
  })
})

describe('things changed alike', () => {
  const app = (title: string, part = 'owners') => ({ act: 'change' as const, name: `app.${title}`, title, about: 'app registration', parts: [{ name: part }] })
  it('are one, where the first of them stands, and a thing the backend says less of stands alone', () => {
    const items = [app('Beacon'), { act: 'change' as const, name: 'bare', parts: [{ name: 'owners' }] }, app('Comet'), app('Delta', 'secrets'), { act: 'change' as const, name: 'bare', parts: [{ name: 'owners' }] }]
    expect(plannedAlike(items).map((group) => group.map((item) => item.name))).toEqual([['app.Beacon', 'app.Comet'], ['bare'], ['app.Delta'], ['bare']])
  })

  it('say a part and a kind in plain words', () => {
    expect([partWords({ name: 'body["audiences"]' }), partWords({ name: 'owners' }), partWords({ name: 'x', title: 'location' })]).toEqual(['audiences', 'owners', 'location'])
    expect(['App registration', 'Azure resource', 'VM', 'GitLab project'].map(inSentence)).toEqual(['app registration', 'Azure resource', 'VM', 'GitLab project'])
  })
})
