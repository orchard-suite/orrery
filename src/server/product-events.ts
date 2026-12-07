// Sends a product's event door one CloudEvent, as the hub's own app. The
// events the hub tells products (Orchard decisions 1013 and 1019) are hints:
// each names what to read again, never what it now holds, so a product reads
// the source itself. The token is an app token the hub's workload identity
// gets for the product's scope, never a secret.

import { fetchTimed } from './metrics.ts'

/** One product to tell: its event door, the app token's source, and the event's source. */
export interface ProductTarget {
  url: string
  token: () => Promise<string>
  /** The event's source: the app whose token sends it. */
  source: string
}

/** The fetch products are told through, timed under `products`. */
export const productPost: typeof fetch = (input, init) => fetchTimed('products', input as string | URL, init)

/** Posts one event. A door that does not take it throws, so the caller keeps its mark and sends again. */
export async function tellProduct(post: typeof fetch, target: ProductTarget, token: string, type: string, id: string, data: Record<string, unknown>): Promise<void> {
  const event = { specversion: '1.0', id, source: target.source, type, time: new Date().toISOString(), datacontenttype: 'application/json', data }
  const res = await post(target.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/cloudevents+json' },
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`${target.url} answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
}
