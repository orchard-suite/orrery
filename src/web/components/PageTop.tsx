// What a page may put above its data: its name, what explains it behind an i,
// one line of facts, and one line of controls. On a phone the name and the
// page's own buttons sit in the top bar, so they cost no row.

import { ChevronLeft, Info, type LucideIcon } from 'lucide-react'
import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { Route } from '../../shared/routes.ts'
import { upFrom, useTrail } from '../trail.ts'
import { PhoneBar } from './PhoneBar.tsx'
import { Popover } from './Popover.tsx'
import { Link } from './ui.tsx'

/** A round button in a phone's top bar. */
export const BAR_ICON = 'grid size-9 shrink-0 place-items-center rounded-full text-ink-300'

/** A page's name in a phone's top bar, then its buttons. `up` is the page above it, for a visit that started here and so has no way back. */
export function PhoneTitle({ title, up, lead, children }: { title: ReactNode; up?: Route; lead?: ReactNode; children?: ReactNode }) {
  const trail = useTrail()
  const [whole, setWhole] = useState<HTMLElement | null>(null)
  return (
    <PhoneBar>
      {up && !upFrom(trail) && (
        <Link to={up} className={`${BAR_ICON} -ml-2`} title="Back" label="Back">
          <ChevronLeft className="size-5" aria-hidden />
        </Link>
      )}
      {lead}
      {/* A name the bar cuts opens whole with a press. */}
      <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight" onClick={(e) => typeof title === 'string' && setWhole(!whole && e.currentTarget.scrollWidth > e.currentTarget.clientWidth ? e.currentTarget : null)}>
        {title}
      </h1>
      {whole && (
        <Popover anchor={whole} label="The whole name" onClose={() => setWhole(null)} className="max-w-sm p-4 text-[15px] font-medium text-ink-50">
          {title}
        </Popover>
      )}
      {children}
    </PhoneBar>
  )
}

/** One of the page's buttons in a phone's top bar. The page's main act is `solid`. */
export function BarButton({ label, icon: Glyph, solid = false, ...rest }: { label: string; icon: LucideIcon; solid?: boolean } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'>) {
  return (
    <button type="button" title={label} aria-label={label} className={solid ? 'btn btn-solid mx-1 size-8 shrink-0 rounded-full p-0' : BAR_ICON} {...rest}>
      <Glyph className={solid ? 'size-4' : 'size-5'} aria-hidden />
    </button>
  )
}

/** What explains a page or a part of it, opened from an i beside its name. */
export function Explain({ about, bar = false, children }: { about: string; bar?: boolean; children: ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <>
      <button type="button" className={bar ? BAR_ICON : 'relative inline-grid size-6 shrink-0 place-items-center rounded-full align-middle text-ink-400 after:absolute after:-inset-2 hover:text-ink-100'} aria-label={`About ${about}`} title={`About ${about}`} aria-haspopup="dialog" aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <Info className={bar ? 'size-5' : 'size-4'} aria-hidden />
      </button>
      {anchor && (
        <Popover anchor={anchor} label={`About ${about}`} onClose={() => setAnchor(null)} className="max-w-sm space-y-3 p-4 text-left font-sans text-sm leading-normal font-normal tracking-normal text-ink-200">
          {children}
        </Popover>
      )}
    </>
  )
}

/** A page's facts, on one line. A line too long for the window opens whole with a press. */
export function Facts({ children, className = '', lines = 1 }: { children: ReactNode; className?: string; lines?: 1 | 2 }) {
  const [whole, setWhole] = useState(false)
  return (
    <p className={`text-[13px] leading-[19px] text-ink-300 ${whole ? 'whitespace-pre-line' : lines === 2 ? 'line-clamp-2 whitespace-pre-line' : 'truncate'} ${className}`} onClick={(e) => !(e.target as HTMLElement).closest('a, button') && setWhole(!whole)}>
      {children}
    </p>
  )
}

/** One line of controls that slides sideways where the window is too narrow for it. */
export function OneRow({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`flex items-center gap-2 overflow-x-auto whitespace-nowrap [scrollbar-width:none] *:shrink-0 ${className}`}>{children}</div>
}
