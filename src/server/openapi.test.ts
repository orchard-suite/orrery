import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { loadConfig } from './config.ts'
import { createHub } from './hub.ts'
import { DEFINITION_PATH, UNLISTED, definition, openapi } from './openapi.ts'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'

describe('the definition kept with the code', () => {
  it('is what the server publishes; run npm run openapi when it is not', () => {
    expect(readFileSync(DEFINITION_PATH, 'utf8')).toBe(definition())
  })
})

describe('the definition names every operation and its errors', () => {
  it('gives each operation a unique operationId and the shared error response', () => {
    const doc = openapi('/', '0.0.0') as { paths: Record<string, Record<string, { operationId?: string; responses?: Record<string, unknown> }>> }
    const ids = new Set<string>()
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(item)) {
        expect(op.operationId, `${method} ${path}`).toBeTruthy()
        expect(ids.has(op.operationId!), `${op.operationId} is used twice`).toBe(false)
        ids.add(op.operationId!)
        expect(op.responses?.default).toEqual({ $ref: '#/components/responses/Error' })
      }
    }
  })
})

describe('the definition lists every route the hub serves', () => {
  it('names each served operation under /v1, and leaves out only what UNLISTED names', async () => {
    const hub = await createHub(loadConfig({ DATABASE_URL, DATA_DIR: mkdtempSync(join(tmpdir(), 'orrery-')), AUTH_MODE: 'none' }), 'test', { reset: true })
    try {
      const doc = openapi('/', '0.0.0') as { paths: Record<string, Record<string, unknown>> }
      const listed = Object.entries(doc.paths).flatMap(([path, item]) => Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`))
      // A middleware is registered as ALL; every operation has its own method.
      const routes = hub.app.routes.filter((r) => r.method !== 'ALL').map((r) => ({ method: r.method, path: r.path.replace(/:(\w+)/g, '{$1}') }))
      const served = [...new Set(routes.filter((r) => !(r.path in UNLISTED)).map((r) => `${r.method} ${r.path}`))]
      expect(served.filter((op) => !listed.includes(op)).sort(), 'served but not in the definition').toEqual([])
      expect(listed.filter((op) => !served.includes(op)).sort(), 'in the definition but not served').toEqual([])
      expect(Object.keys(UNLISTED).filter((path) => path.startsWith('/v1/')), 'every route under /v1 is listed').toEqual([])
    } finally {
      await hub.close()
    }
  })
})

describe('orrery.yaml places every operation in one feature', () => {
  it('matches each operation of the definition by exactly one api surface', () => {
    const doc = openapi('/', '0.0.0') as { paths: Record<string, Record<string, unknown>> }
    const ops = Object.entries(doc.paths).flatMap(([path, item]) => Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`))
    const manifest = parse(readFileSync(resolve(import.meta.dirname, '../../orrery.yaml'), 'utf8')) as { features: { id: string; surfaces?: { api?: string[] } }[] }
    // A surface names one operation, or, ending in /**, every operation under its path.
    const surfaces = manifest.features.flatMap((f) => (f.surfaces?.api ?? []).map((surface) => ({ feature: f.id, surface })))
    const covers = (surface: string, op: string) => (surface.endsWith('/**') ? op.startsWith(surface.slice(0, -2)) : op === surface)
    const placed = ops.map((op) => ({ op, features: surfaces.filter((s) => covers(s.surface, op)).map((s) => s.feature) }))
    expect(placed.filter((p) => p.features.length !== 1)).toEqual([])
    expect(surfaces.filter((s) => !ops.some((op) => covers(s.surface, op))), 'a surface no operation answers').toEqual([])
  })
})
