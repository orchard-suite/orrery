import { metrics } from '@opentelemetry/api'
import { MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics'
import { afterAll, describe, expect, it } from 'vitest'
import { createLogger } from './log.ts'
import { FIELD_GAUGE, METER_VIEWS, observeFields } from './metrics.ts'

class Reader extends MetricReader {
  protected async onShutdown(): Promise<void> {}
  protected async onForceFlush(): Promise<void> {}
}

afterAll(() => metrics.disable())

describe('field gauge', () => {
  it('exports every entity of a metric field, however many there are', async () => {
    const reader = new Reader()
    metrics.setGlobalMeterProvider(new MeterProvider({ views: METER_VIEWS, readers: [reader] }))
    const readings = Array.from({ length: 5_000 }, (_, i) => ({ blueprint: 'widget', field: 'size', key: `w-${i}`, value: i % 4 }))
    observeFields(async () => readings, () => true, createLogger('test'))
    const { resourceMetrics } = await reader.collect()
    const points = resourceMetrics.scopeMetrics.flatMap((s) => s.metrics).find((m) => m.descriptor.name === FIELD_GAUGE)?.dataPoints ?? []
    expect(points.filter((p) => p.attributes['otel.metric.overflow'])).toHaveLength(0)
    expect(new Set(points.map((p) => p.attributes.key)).size).toBe(5_000)
  })

  it('is reported by the hub that leads, and by no other', async () => {
    // The API keeps the first global provider it is given.
    metrics.disable()
    const reader = new Reader()
    metrics.setGlobalMeterProvider(new MeterProvider({ views: METER_VIEWS, readers: [reader] }))
    let leads = false
    observeFields(async () => [{ blueprint: 'widget', field: 'size', key: 'w-1', value: 3 }], () => leads, createLogger('test'))
    const points = async () => (await reader.collect()).resourceMetrics.scopeMetrics.flatMap((s) => s.metrics).find((m) => m.descriptor.name === FIELD_GAUGE)?.dataPoints ?? []
    expect(await points()).toHaveLength(0)
    leads = true
    expect((await points()).map((p) => p.value)).toEqual([3])
  })
})

describe('field gauge read', () => {
  it('serves every exporter that collects within a moment of it from one reading', async () => {
    metrics.disable()
    const readers = [new Reader(), new Reader()]
    metrics.setGlobalMeterProvider(new MeterProvider({ views: METER_VIEWS, readers }))
    let reads = 0
    observeFields(async () => {
      reads++
      return [{ blueprint: 'widget', field: 'size', key: 'w-1', value: 3 }]
    }, () => true, createLogger('test'))
    for (const reader of readers) {
      const { resourceMetrics } = await reader.collect()
      expect(resourceMetrics.scopeMetrics.flatMap((s) => s.metrics).find((m) => m.descriptor.name === FIELD_GAUGE)?.dataPoints.map((p) => p.value)).toEqual([3])
    }
    expect(reads).toBe(1)
  })
})
