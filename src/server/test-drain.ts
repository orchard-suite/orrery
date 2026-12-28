// What the derive job of a hub in use does beside its re-link passes, for the
// tests that start a hub with no jobs.

import type { Hub } from './hub.ts'

/** Derives everything that waits on the queue, and lets the passes that follow finish, until nothing waits. */
export async function drained(hub: Pick<Hub, 'deriver' | 'rules'>): Promise<void> {
  await hub.rules.settled()
  while (await hub.deriver.depth()) {
    await hub.deriver.drain()
    await hub.rules.settled()
  }
}
