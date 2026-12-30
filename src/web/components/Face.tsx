import { isPhoto } from '../../shared/icons.ts'
import { Icon } from '../icons.tsx'

/** Whoever asked for something, as a row draws them: a person by their round face, a machine that has a logo by the logo alone, whole and with nothing behind it. */
export function AskerMark({ name, face, logo, className = 'size-[22px] text-[11px]' }: { name: string; face: string | null; logo: string | null; className?: string }) {
  if (!logo) return <Face email={name} icon={face} className={className} />
  return (
    <span className={`grid shrink-0 place-items-center ${className}`} aria-hidden>
      <Icon name={logo} className="size-full" />
    </span>
  )
}

/** A person's mark: their picture where the estate holds them, else their address's first letter. Its size and its letter's come from `className`. It says no name: whatever stands beside it, or holds it, does. */
export function Face({ email, icon, ring, className = 'size-8 text-[13px]' }: { email: string; icon?: string | null; ring?: string; className?: string }) {
  return (
    <span className={`grid shrink-0 place-items-center overflow-hidden rounded-full bg-ink-800 font-semibold text-ink-200 ${className}`} style={ring ? { boxShadow: `0 0 0 2px var(--color-ink-950), 0 0 0 4px ${ring}` } : undefined} aria-hidden>
      {icon ? <Icon name={icon} className={isPhoto(icon) ? 'size-full' : 'size-1/2'} /> : email.charAt(0).toUpperCase()}
    </span>
  )
}
