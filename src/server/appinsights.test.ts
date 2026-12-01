import { ValueType, type HrTime } from '@opentelemetry/api'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { AggregationTemporality, DataPointType, type ResourceMetrics } from '@opentelemetry/sdk-metrics'
import { describe, expect, it } from 'vitest'
import { AppInsightsMetricExporter, Ingestion, RESEND_MS, type Envelope } from './appinsights.ts'
import { createLogger } from './log.ts'

const GAUGE = 'widget.size'
const time: HrTime = [0, 0]

/** One collection of the gauge: a point for each key, with its value. */
function collection(values: Record<string, number>): ResourceMetrics {
  return {
    resource: resourceFromAttributes({ 'service.name': 'test' }),
    scopeMetrics: [
      {
        scope: { name: 'test' },
        metrics: [
          {
            descriptor: { name: GAUGE, description: '', unit: '', valueType: ValueType.DOUBLE },
            aggregationTemporality: AggregationTemporality.CUMULATIVE,
            dataPointType: DataPointType.GAUGE,
            dataPoints: Object.entries(values).map(([key, value]) => ({ startTime: time, endTime: time, attributes: { key }, value })),
          },
        ],
      },
    ],
  }
}

/** An exporter whose posts are recorded and answered as `answer` says, on a clock the test moves. */
function exporter() {
  const posts: Envelope[][] = []
  const state = { now: 0, ok: true }
  const post = (async (_url: string, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body)) as Envelope[])
    return new Response('', { status: state.ok ? 200 : 500 })
  }) as typeof fetch
  const ingestion = new Ingestion({ instrumentationKey: 'key', endpoint: 'https://example.com/' }, createLogger('test'), post)
  const sender = new AppInsightsMetricExporter(ingestion, new Set([GAUGE]), () => state.now)
  const send = (values: Record<string, number>) => new Promise<string[]>((done) => {
    const before = posts.length
    sender.export(collection(values), () => done(posts.slice(before).flat().map((e) => (e.data.baseData.properties as Record<string, string>).key ?? '')))
  })
  return { send, state }
}

describe('the metric exporter', () => {
  it('sends a series when its value moves, and once an hour while it holds', async () => {
    const { send, state } = exporter()
    expect(await send({ a: 1, b: 2 })).toEqual(['a', 'b'])
    state.now = 60_000
    expect(await send({ a: 1, b: 3 })).toEqual(['b'])
    state.now = RESEND_MS - 1
    expect(await send({ a: 1, b: 3 })).toEqual([])
    state.now = RESEND_MS
    expect(await send({ a: 1, b: 3 })).toEqual(['a'])
  })

  it('sends again what a refused batch carried', async () => {
    const { send, state } = exporter()
    state.ok = false
    expect(await send({ a: 1 })).toEqual(['a'])
    state.ok = true
    state.now = 60_000
    expect(await send({ a: 1 })).toEqual(['a'])
    state.now = 120_000
    expect(await send({ a: 1 })).toEqual([])
  })

  it('forgets a series no collection names, and sends it when it comes back', async () => {
    const { send, state } = exporter()
    await send({ a: 1, b: 2 })
    state.now = 60_000
    expect(await send({ a: 1 })).toEqual([])
    state.now = 120_000
    expect(await send({ a: 1, b: 2 })).toEqual(['b'])
  })
})
