import { Bot } from 'lucide-react'
import { agentIcon, askWords, type Ask } from '../../shared/asker.ts'
import { addressKey, type PersonShown } from '../../shared/model.ts'
import { useBlueprints } from '../api.ts'
import { Icon } from '../icons.tsx'
import { Face } from './Face.tsx'

/** Whoever asked, as a page draws them. */
export interface Asker {
  /** The person's title, or their address, or the machine's name. */
  name: string
  face: string | null
  logo: string | null
  /** The label of the agent that asked for them, or whose work the machine carries. */
  agent: string | null
  /** The whole of it in words, to follow "Asked by". */
  said: string
}

/** Whoever asked, by what a run, a batch, or a change set says of it. The icon every person has says nothing of this one, so then the face is null and their initial stands. */
export function useAsker(people: Record<string, PersonShown> = {}, machines: Record<string, string> = {}): (ask: Ask) => Asker {
  const kinds = useBlueprints().data?.blueprints ?? []
  const named = (by: string) => people[addressKey(by)]?.title ?? (by.includes('@') ? by : by.charAt(0).toUpperCase() + by.slice(1))
  return (ask) => {
    const person = people[addressKey(ask.by)]
    return {
      name: named(ask.by),
      face: person && person.icon !== kinds.find((b) => b.id === person.blueprint)?.icon ? person.icon : null,
      logo: person ? null : (machines[addressKey(ask.by)] ?? null),
      agent: ask.agent ?? null,
      said: askWords(ask, named),
    }
  }
}

/**
 * Whoever asked for something, as a row draws them: a person by their round
 * face, a machine that has a logo by the logo alone, whole and with nothing
 * behind it. An agent that asked for them, or whose work the machine carries,
 * sits on the corner by its own logo, or as a small robot where the icon set
 * holds none; a plain mark is a person by hand, or a machine alone. It says no
 * name: whatever stands beside it does.
 */
export function AskerMark({ name, face, logo, agent = null, size = 26 }: { name: string; face: string | null; logo: string | null; agent?: string | null; size?: number }) {
  const corner = Math.round(size * 0.6)
  const inside = Math.round(corner * 0.76)
  const icon = agent ? agentIcon(agent) : null
  return (
    <span className="relative block shrink-0" style={{ width: size, height: size, fontSize: size / 2 }} aria-hidden>
      {logo ? <Icon name={logo} className="size-full" /> : <Face email={name} icon={face} className="size-full" />}
      {agent && (
        <span
          className="absolute grid place-items-center overflow-hidden rounded-full bg-ink-850 text-ink-200"
          style={{ right: -Math.round(size * 0.24), bottom: -Math.round(size * 0.16), width: corner, height: corner, boxShadow: `0 0 0 ${Math.max(1.5, size * 0.07)}px var(--color-ink-950)` }}
        >
          <span className="grid place-items-center" style={{ width: inside, height: inside }}>
            {icon ? <Icon name={icon} className="size-full" /> : <Bot className="size-full" strokeWidth={2.6} />}
          </span>
        </span>
      )}
    </span>
  )
}
