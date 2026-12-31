// Who asked for a run, a batch, or a change set, and how, as every surface
// says it: the desk's rows, a run's own page, a notice, and the approvals
// record.

/** What says who asked: the person or the machine, how it reached the hub, and whom a machine asked it for. */
export interface Ask {
  by: string
  agent?: string | null
  byHand?: boolean | null
  requestedFor?: string | null
  /** The schedule that fired it. */
  schedule?: string | null
  /** The type of the event that started it. */
  event?: string | null
  /** The product that asked in the person's name, or sent the event. */
  through?: string | null
  /** The run whose job asked for it. */
  askedByRun?: string | null
}

/**
 * What really asked for something that carries a person's name: their agent, a
 * schedule, an event, a product, the person by hand, something that gave no
 * name, or `unknown` where it was asked before the hub kept it.
 */
export type AskedVia = 'agent' | 'schedule' | 'event' | 'app' | 'hand' | 'unnamed' | 'unknown'

/** The name the hub goes by where it asks for a run itself, to publish a report or read a dataset. */
export const HUB_ASKS = 'orrery'

/** An agent's own name, from its label "<name> on <host>". */
export const agentName = (label: string): string => label.replace(/ on \S+$/, '')

/** Whether whoever asked is a person: a person is kept by the address they sign in with, a machine by its token's name. */
const isPerson = (by: string): boolean => by.includes('@')

/**
 * What really asked, or null where there is nothing to add: a machine that
 * asked as itself, or a hub that does not say. The one reading of it, for the
 * mark a page draws and for the words.
 */
export function askedVia(ask: Ask): AskedVia | null {
  if (ask.agent) return 'agent'
  if (!isPerson(ask.by)) return null
  if (ask.schedule) return 'schedule'
  if (ask.event) return 'event'
  if (ask.askedByRun) return 'unnamed'
  if (ask.through) return 'app'
  if (ask.byHand === undefined) return null
  return ask.byHand === null ? 'unknown' : ask.byHand ? 'hand' : 'unnamed'
}

/**
 * Who asked, in words: what asked for a person before the person it asked
 * for; a machine for whoever it asked for, with the agent whose work it
 * carries; a person by hand; or the one name the hub kept. `named` says a
 * person or a machine as the reader knows them.
 */
export function askWords(ask: Ask, named: (by: string) => string = (by) => by): string {
  const who = `${named(ask.by)}${ask.requestedFor ? `, for ${named(ask.requestedFor)}` : ''}`
  switch (askedVia(ask)) {
    case 'agent':
      return isPerson(ask.by) ? `${agentName(ask.agent!)}, for ${named(ask.by)}` : `${who}. ${agentName(ask.agent!)} wrote the change`
    case 'schedule':
      return `a schedule, for ${who}`
    case 'event':
      return `an event, for ${who}`
    case 'app':
      return `${named(ask.through!)}, for ${who}`
    case 'unnamed':
      return `${ask.askedByRun ? 'the job of another run' : 'a program that gave no name'}, for ${who}`
    case 'hand':
      return `${who}, by hand in Orrery`
    case 'unknown':
      return `${who}, before Orrery kept how`
    case null:
      return who
  }
}

/** The one name of what asked, to begin a sentence with: "Claude Code ran it", "A schedule ran it". */
export function askerName(ask: Ask): string {
  const via = askedVia(ask)
  return via === 'agent' ? agentName(ask.agent!) : via === 'schedule' ? 'A schedule' : via === 'event' ? 'An event' : via === 'app' ? ask.through! : ask.by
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
