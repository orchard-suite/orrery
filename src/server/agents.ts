// Agents (ORY-2003): an agent is its own principal, acting for one person,
// as Vantage keeps one. Its row names the person, the name it goes by, the
// client it came through, and the machine or runtime it runs on. A personal
// key belongs to one agent, made with it; a token the issuer signed for a
// client, sent to the agent door, is the agent of that person and client,
// made the first time it calls; a grant of the hub's own sign-in (`oauth.ts`)
// signs in one agent, made when its person approves it. Disconnecting one
// ends it at once: its keys are deleted, its grant ends, and a token the
// issuer signed for it before then is refused.
// Its reach is its person's, never more.

import { randomBytes } from 'node:crypto'
import type { AgentSummary } from '../shared/api.ts'
import type { Db } from './db.ts'

type Queryable = Pick<Db, 'query'>

export interface AgentRow {
  id: string
  owner: string
  name: string
  client: string
  host: string | null
  via: AgentSummary['via']
  created_at: Date
  last_used_at: Date | null
  revoked_at: Date | null
}

/** When an agent was last heard from is stored at most once a minute, as a token's is. */
const SEEN_EVERY = 60_000

const clean = (s: string, max: number): string => s.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max)

/** How an agent reads to people, as Vantage reads it: its name, and the machine it runs on. */
export function agentLabel(a: Pick<AgentRow, 'name' | 'host'>): string {
  return a.host && !a.name.endsWith(` on ${a.host}`) ? `${a.name} on ${a.host}` : a.name
}

/** Makes an agent for a person. */
export async function createAgent(db: Queryable, a: { owner: string; name: string; client: string; host?: string | null; via: AgentRow['via'] }): Promise<AgentRow> {
  const id = `agt_${randomBytes(9).toString('hex')}`
  const host = a.host ? clean(a.host, 120) : ''
  const res = await db.query<AgentRow>('INSERT INTO agents (id, owner, name, client, host, via) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *', [id, a.owner, clean(a.name, 120) || 'an agent', clean(a.client, 200) || 'unknown', host || null, a.via])
  return res.rows[0]!
}

export async function agentById(db: Queryable, id: string): Promise<AgentRow | null> {
  return (await db.query<AgentRow>('SELECT * FROM agents WHERE id = $1', [id])).rows[0] ?? null
}

/**
 * The agent of a person and an issuer's client, for a token the issuer signed at `issuedAt`. Made the first time it
 * calls. A token signed before that client's agent was disconnected is refused: the disconnect ended it. One signed
 * after is a new sign-in, and a new agent.
 */
export async function issuerAgent(db: Queryable, owner: string, client: string, name: string, issuedAt: Date | null): Promise<{ agent: AgentRow; made: boolean } | { refused: 'disconnected' }> {
  const live = (await db.query<AgentRow>(`SELECT * FROM agents WHERE owner = $1 AND client = $2 AND via = 'issuer' AND revoked_at IS NULL`, [owner, client])).rows[0]
  if (live) return { agent: live, made: false }
  const ended = (await db.query<{ revoked_at: Date }>(`SELECT max(revoked_at) AS revoked_at FROM agents WHERE owner = $1 AND client = $2 AND via = 'issuer'`, [owner, client])).rows[0]?.revoked_at
  // A token that says nothing of when it was signed cannot be told from one signed before the disconnect.
  if (ended && (!issuedAt || issuedAt.getTime() <= ended.getTime())) return { refused: 'disconnected' }
  const made = await db.query<AgentRow>(
    `INSERT INTO agents (id, owner, name, client, via) VALUES ($1, $2, $3, $4, 'issuer') ON CONFLICT (owner, client) WHERE via = 'issuer' AND revoked_at IS NULL DO UPDATE SET name = agents.name RETURNING *, (xmax = 0) AS inserted`,
    [`agt_${randomBytes(9).toString('hex')}`, owner, clean(name, 120) || client, clean(client, 200)],
  )
  const row = made.rows[0] as AgentRow & { inserted: boolean }
  const { inserted, ...agent } = row
  return { agent, made: inserted }
}

/** Notes that an agent was heard from, at most once a minute. */
export async function touchAgent(db: Queryable, agent: AgentRow): Promise<void> {
  if (agent.last_used_at && Date.now() - agent.last_used_at.getTime() < SEEN_EVERY) return
  agent.last_used_at = new Date()
  await db.query('UPDATE agents SET last_used_at = $2 WHERE id = $1', [agent.id, agent.last_used_at])
}

/** The agents acting for a person that are not disconnected, newest first, each with its keys. */
export async function listAgents(db: Queryable, owner: string): Promise<AgentSummary[]> {
  const agents = (await db.query<AgentRow>('SELECT * FROM agents WHERE owner = $1 AND revoked_at IS NULL ORDER BY created_at DESC, id', [owner])).rows
  if (!agents.length) return []
  const keys = (await db.query<{ id: string; name: string; agent: string; created_at: Date; last_used_at: Date | null }>(`SELECT id, name, agent, created_at, last_used_at FROM tokens WHERE kind = 'personal' AND owner = $1 AND agent = ANY($2) ORDER BY created_at`, [owner, agents.map((a) => a.id)])).rows
  return agents.map((a) => {
    const own = keys.filter((k) => k.agent === a.id)
    const heard = [a.last_used_at, ...own.map((k) => k.last_used_at)].filter((d): d is Date => !!d).sort((x, y) => y.getTime() - x.getTime())[0]
    return {
      id: a.id,
      name: a.name,
      client: a.client,
      host: a.host,
      label: agentLabel(a),
      via: a.via,
      createdAt: a.created_at.toISOString(),
      lastUsedAt: heard?.toISOString() ?? null,
      keys: own.map((k) => ({ id: k.id, name: k.name, createdAt: k.created_at.toISOString(), lastUsedAt: k.last_used_at?.toISOString() ?? null })),
    }
  })
}

/** Disconnects an agent: its keys are deleted and it is marked ended, now. With `owner`, only that person's agent. */
export async function disconnectAgent(db: Db, id: string, owner?: string): Promise<AgentRow | null> {
  return db.tx(async (tx) => {
    const res = owner
      ? await tx.query<AgentRow>('UPDATE agents SET revoked_at = now() WHERE id = $1 AND owner = $2 AND revoked_at IS NULL RETURNING *', [id, owner])
      : await tx.query<AgentRow>('UPDATE agents SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING *', [id])
    const agent = res.rows[0]
    if (!agent) return null
    await tx.query(`DELETE FROM tokens WHERE kind = 'personal' AND agent = $1`, [id])
    return agent
  })
}

/** A person's agents end with them. */
export async function disconnectOwnedBy(db: Queryable, owner: string): Promise<number> {
  const res = await db.query('UPDATE agents SET revoked_at = now() WHERE owner = $1 AND revoked_at IS NULL', [owner])
  return res.rowCount ?? 0
}
