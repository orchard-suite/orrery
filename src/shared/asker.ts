// Who asked for a run, a batch, or a change set, as every surface says it: the
// desk's rows, a run's own page, a notice, and the approvals record.

/** What says who asked: the person or the machine, the agent if one did, and whom a machine asked it for. */
export interface Ask {
  by: string
  agent?: string | null
  byHand?: boolean | null
  requestedFor?: string | null
}

/** An agent's own name, from its label "<name> on <host>". */
export const agentName = (label: string): string => label.replace(/ on \S+$/, '')

/** Whether whoever asked is a person: a person is kept by the address they sign in with, a machine by its token's name. */
const isPerson = (by: string): boolean => by.includes('@')

/**
 * Who asked, in words: an agent for its person; a machine for whoever it asked
 * for, with the agent whose work it carries; a person by hand; or the one name
 * the hub kept. `named` says a person or a machine as the reader knows them.
 */
export function askWords(ask: Ask, named: (by: string) => string = (by) => by): string {
  const agent = ask.agent ? agentName(ask.agent) : null
  if (agent && isPerson(ask.by)) return `${agent}, for ${named(ask.by)}`
  const who = `${named(ask.by)}${ask.requestedFor ? `, for ${named(ask.requestedFor)}` : ''}`
  if (agent) return `${who}. ${agent} wrote the change`
  return ask.byHand ? `${who}, by hand in Orrery` : who
}

/** The makers whose agents have a logo in the icon set, by a word their name holds. */
const AGENT_ICONS: [RegExp, string][] = [
  [/claude/i, 'claude'],
  [/codex|chatgpt|openai/i, 'openai'],
  [/gemini/i, 'gemini'],
  [/cursor/i, 'cursor'],
  [/copilot/i, 'github_copilot'],
  [/grok/i, 'grok'],
]

/** The logo of the agent a label names, or null where the icon set holds none. */
export const agentIcon = (label: string): string | null => AGENT_ICONS.find(([name]) => name.test(agentName(label)))?.[1] ?? null
