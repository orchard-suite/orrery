// How a hub stops on SIGTERM. `main.ts` gives the steps; the order is here.

export interface StopSteps {
  /** Stops asking for traffic: readiness turns 503, and requests are still answered. */
  drain: () => void
  /** Lets go of the lead: the background work stops, and the lock passes to the next hub. */
  letGo: () => Promise<void>
  /** Keeps answering while the load balancer moves away. */
  grace: () => Promise<void>
  /** Takes no new requests, finishes the ones held, and closes the rest. */
  close: () => Promise<void>
}

/**
 * Stops a hub. The lead goes before the grace: a hub that drains fires no
 * schedule and starts none of the background work, so the next hub runs it
 * while this one still answers, and nothing it would start is cut short as
 * it exits.
 */
export async function stopHub(steps: StopSteps): Promise<void> {
  steps.drain()
  await steps.letGo()
  await steps.grace()
  await steps.close()
}
