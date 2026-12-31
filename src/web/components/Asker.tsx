import { AppWindow, Bot, Clock, Terminal, Zap } from 'lucide-react'
import type { ComponentType } from 'react'
import { agentIcon, askedVia, askWords, type Ask, type AskedVia } from '../../shared/asker.ts'
import { iconNamed } from '../../shared/icons.ts'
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
  /** What really asked for them, or whose work the machine carries: the mark on the corner. */
  via: AskedVia | null
  /** The logo of the agent or the product that did, where the hub knows one. */
  viaLogo: string | null
  /** The whole of it in words, to follow "Asked by". */
  said: string
}

/** Whoever asked, by what a run, a batch, or a change set says of it. The icon every person has says nothing of this one, so then the face is null and their initial stands. */
export function useAsker(people: Record<string, PersonShown> = {}, machines: Record<string, string> = {}): (ask: Ask) => Asker {
  const kinds = useBlueprints().data?.blueprints ?? []
  const named = (by: string) => people[addressKey(by)]?.title ?? (by.includes('@') ? by : by.charAt(0).toUpperCase() + by.slice(1))
  // A product with no logo of its own goes by the one the icon set has under its name.
  const productLogo = (product: string) => machines[addressKey(product)] ?? (iconNamed(product))
  return (ask) => {
    const person = people[addressKey(ask.by)]
    const via = askedVia(ask)
    return {
      name: named(ask.by),
      face: person && person.icon !== kinds.find((b) => b.id === person.blueprint)?.icon ? person.icon : null,
      logo: person ? null : (machines[addressKey(ask.by)] ?? null),
      via,
      viaLogo: via === 'agent' ? agentIcon(ask.agent!) : via === 'app' ? productLogo(ask.through!) : null,
      said: askWords(ask, named),
    }
  }
}

/** A bare question mark: the set's own has a ring, and the corner is one already. */
function Question({ className, strokeWidth }: { className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </svg>
  )
}

/** The mark of what asked where it has no logo. A person by hand has none: a plain face means them alone. */
const GLYPHS: Record<Exclude<AskedVia, 'hand'>, ComponentType<{ className?: string; strokeWidth?: number }>> = { agent: Bot, schedule: Clock, event: Zap, app: AppWindow, unnamed: Terminal, unknown: Question }

/**
 * Whoever asked for something, as a row draws them: a person by their round
 * face, a machine that has a logo by the logo alone, whole and with nothing
 * behind it. What asked for them sits on the corner: an agent or a product by
 * its logo, a schedule as a clock, an event as a bolt, a program that gave no
 * name as a prompt. A plain face is a person by hand. It says no name:
 * whatever stands beside it does.
 */
export function AskerMark({ who, size = 26 }: { who: Pick<Asker, 'name' | 'face' | 'logo'> & Partial<Pick<Asker, 'via' | 'viaLogo'>>; size?: number }) {
  const { name, face, logo, via, viaLogo } = who
  const corner = Math.round(size * 0.6)
  const inside = Math.round(corner * 0.76)
  const Glyph = via && via !== 'hand' ? GLYPHS[via] : null
  return (
    <span className="relative block shrink-0" style={{ width: size, height: size, fontSize: size / 2 }} aria-hidden>
      {logo ? <Icon name={logo} className="size-full" /> : <Face email={name} icon={face} className="size-full" />}
      {Glyph && (
        <span
          className="absolute grid place-items-center overflow-hidden rounded-full bg-ink-850 text-ink-200"
          style={{ right: -Math.round(size * 0.24), bottom: -Math.round(size * 0.16), width: corner, height: corner, boxShadow: `0 0 0 ${Math.max(1.5, size * 0.07)}px var(--color-ink-950)` }}
        >
          <span className="grid place-items-center" style={{ width: inside, height: inside }}>
            {viaLogo ? <Icon name={viaLogo} className="size-full" /> : <Glyph className="size-full" strokeWidth={2.6} />}
          </span>
        </span>
      )}
    </span>
  )
}
