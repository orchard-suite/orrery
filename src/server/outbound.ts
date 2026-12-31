// Where the hub may call. A webhook and a health check name addresses people
// and entities wrote, so what the hub reaches from where it stands and nobody
// outside should (the platform's own metadata, link-local addresses, and the
// hub itself, whose session port trusts what stands in front of it) is refused
// on the connection it made, never by the name alone: a name may answer one
// address when it is looked at and another when it is called. An inside
// address of anything else is an estate's own service, and stays open.

import { BlockList, isIP, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { Agent, buildConnector } from 'undici'
import { recordRefusal } from './metrics.ts'

/** A call the hub never makes, by where it would go. */
export class OutboundRefused extends Error {}

const NEVER = new BlockList()
NEVER.addSubnet('169.254.0.0', 16, 'ipv4')
NEVER.addAddress('168.63.129.16', 'ipv4')
NEVER.addSubnet('fe80::', 10, 'ipv6')
NEVER.addAddress('fd00:ec2::254', 'ipv6')

/** The ports the hub answers on, which it says as it is made. */
const own = new Set<number>()

/** Names the ports the hub itself answers on, so no call it makes reaches them. */
export function guardOwnPorts(ports: number[]): void {
  for (const p of ports) own.add(p)
}

/** An IPv4 address however the socket spells it. */
const plain = (address: string): string => (address.toLowerCase().startsWith('::ffff:') && isIP(address.slice(7)) === 4 ? address.slice(7) : address)

/** Why the hub may not call an address, or null when it may. */
export function mayNotCall(address: string, port: number): string | null {
  const at = plain(address.replace(/^\[|\]$/g, ''))
  const family = isIP(at)
  if (!family) return null
  if (NEVER.check(at, family === 6 ? 'ipv6' : 'ipv4')) return `the hub may not call ${at}: it belongs to the platform the hub runs on`
  if (!own.has(port)) return null
  const mine = at === '::1' || at === '::' || at === '0.0.0.0' || at.startsWith('127.') || Object.values(networkInterfaces()).some((i) => i?.some((a) => a.address === at))
  return mine ? 'the hub may not call itself' : null
}

/** A client that calls anything but what `mayNotCall` names. It sets no limit on an answer, so the caller's signal alone ends the call, and it probes the connection while it waits. */
export function guardedAgent(): Agent {
  const connect = buildConnector({ keepAlive: true, keepAliveInitialDelay: 30_000 })
  return new Agent({
    headersTimeout: 0,
    bodyTimeout: 0,
    connect: (options, done) => {
      const port = Number(options.port) || (options.protocol === 'https:' ? 443 : 80)
      const refuse = (why: string): void => {
        recordRefusal('call_destination')
        done(new OutboundRefused(why), null)
      }
      const named = mayNotCall(options.hostname, port)
      if (named) return refuse(named)
      connect(options, (...came) => {
        const socket: Socket | null = came[1]
        const reached = socket?.remoteAddress ? mayNotCall(socket.remoteAddress, socket.remotePort ?? port) : null
        if (!socket || !reached) return done(...came)
        socket.destroy()
        refuse(reached)
      })
    },
  })
}

/** Why a call failed, when it is because the hub never makes it. */
export function refusedCall(error: unknown): OutboundRefused | null {
  for (let e = error; e instanceof Error; e = e.cause) if (e instanceof OutboundRefused) return e
  return null
}

/** The origin a stored secret may be sent to, as an admin writes one: a scheme, a host, and a port, and nothing after. Null for what is none. */
export function originOf(text: string): string | null {
  if (!URL.canParse(text)) return null
  const u = new URL(text)
  return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null
}
