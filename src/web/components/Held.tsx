// Held entries (ORY-2005): what waits to be vetted on the held blueprints the
// reader vets, each with a release, and, for an admin, which blueprints are
// held and who vets each. The Access page shows both; the desk shows what waits to
// a member of a vetting audience. What the hub answers decides who sees what:
// nothing here tests a role.

import { useState } from 'react'
import type { HeldEntity, HoldsResponse } from '../../shared/api.ts'
import { RESERVED_PREFIX } from '../../shared/model.ts'
import { useBlueprintName, useBlueprints, useHeld, useIsAdmin, useRelease, useSaveHolds, useViewingAs } from '../api.ts'
import { ago } from '../format.ts'
import { Button, ErrorNote, Fold, input, Link } from './ui.tsx'

/** What waits, oldest first, each with its release. Nothing at all when the reader vets no held blueprint. */
export function Waiting({ heading = 'Waiting to be vetted', quiet = true }: { heading?: string; quiet?: boolean }) {
  const held = useHeld()
  const name = useBlueprintName()
  if (held.error) return <ErrorNote error={held.error} />
  const data = held.data
  if (!data?.blueprints.length) return null
  if (!data.waiting.length && quiet) return null
  return (
    <section aria-labelledby="held-waiting" className="min-w-0">
      <h2 id="held-waiting" className="flex items-baseline justify-between border-b border-ink-800 pb-3 text-lg font-semibold tracking-tight text-ink-50">
        {heading}
        <span className="text-[13px] font-normal text-ink-400 tabular-nums">{data.waiting.length.toLocaleString('en-US')}</span>
      </h2>
      {data.waiting.length === 0 && <p className="py-4 text-sm text-ink-300">Nothing waits. A new entry of a held kind shows here until someone releases it.</p>}
      <ul className="divide-y divide-ink-800/70 border-b border-ink-800/70">
        {data.waiting.map((e) => (
          <li key={`${e.blueprint}:${e.key}`}>
            <HeldRow entry={e} data={data} kind={name(e.blueprint)} />
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One entry that waits: what it is, where it came from, when, and its release where the reader may give one. */
export function HeldRow({ entry, data, kind }: { entry: HeldEntity; data: HoldsResponse; kind: string }) {
  const release = useRelease()
  const viewing = useViewingAs()
  const [to, setTo] = useState<string>('')
  const releases = !viewing && !!data.blueprints.find((b) => b.blueprint === entry.blueprint)?.releases
  const ref = { blueprint: entry.blueprint, key: entry.key }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
      <div className="min-w-0 flex-1">
        <Link to={{ page: 'entity', ...ref }} className="font-medium text-ink-100 underline decoration-ink-600 underline-offset-4 hover:decoration-ink-300">
          {entry.title}
        </Link>
        <p className="text-[13px] text-ink-400">
          {kind} · from {entry.owner === 'ui' ? 'a person' : entry.owner} · {ago(entry.heldAt)}
        </p>
      </div>
      {releases && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            release.mutate({ ref, to: to ? [to] : undefined })
          }}
        >
          <select className={input} aria-label={`Release ${entry.title} to`} value={to} onChange={(event) => setTo(event.target.value)} disabled={release.isPending}>
            <option value="">Everyone it is open to</option>
            {data.audiences.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
          <Button type="submit" kind="solid" disabled={release.isPending}>
            Release
          </Button>
        </form>
      )}
      {release.error && <ErrorNote error={release.error} />}
    </div>
  )
}

/**
 * Which blueprints are held, and the audience that vets each. An admin's to
 * change here, or a git source's under `config.access` while it declares the
 * policy; the hub says which when a save is refused.
 */
export function HeldKinds() {
  const admin = useIsAdmin()
  const held = useHeld()
  const blueprints = useBlueprints()
  const save = useSaveHolds()
  const name = useBlueprintName()
  const [blueprint, setBlueprint] = useState('')
  const [audience, setAudience] = useState('')
  if (!admin) return null
  const holds = (held.data?.blueprints ?? []).map((b) => ({ blueprint: b.blueprint, audience: b.audience }))
  const kinds = (blueprints.data?.blueprints ?? []).filter((b) => !b.id.startsWith(RESERVED_PREFIX) && !holds.some((h) => h.blueprint === b.id))
  const audiences = held.data?.audiences ?? []
  return (
    <Fold title="Held kinds" summary={holds.length ? holds.map((h) => name(h.blueprint)).join(' · ') : 'None: every new entry is open as it arrives'}>
      <div className="space-y-3 px-4 py-3">
        <p className="max-w-3xl text-sm text-ink-400">A new entry of a held kind is seen only by the audience that vets it, admins, and machine tokens, until someone releases it. Entries that existed before a kind is held count as released. A release never opens an entry wider than its kind's own rule.</p>
        <ErrorNote error={held.error ?? save.error} />
        <ul className="max-w-3xl divide-y divide-ink-800/70 border-y border-ink-800/70">
          {holds.map((h) => (
            <li key={h.blueprint} className="flex items-center justify-between gap-3 py-2 text-sm text-ink-200">
              <span>
                {name(h.blueprint)} <span className="text-ink-400">vetted by {audiences.find((a) => a.id === h.audience)?.title ?? h.audience}</span>
              </span>
              <Button disabled={save.isPending} onClick={() => save.mutate({ holds: holds.filter((x) => x.blueprint !== h.blueprint) })}>
                Stop holding
              </Button>
            </li>
          ))}
          {holds.length === 0 && <li className="py-2 text-[13px] text-ink-400">No kind is held.</li>}
        </ul>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (blueprint && audience) save.mutate({ holds: [...holds, { blueprint, audience }] }, { onSuccess: () => setBlueprint('') })
          }}
        >
          <select className={input} aria-label="Kind to hold" value={blueprint} onChange={(event) => setBlueprint(event.target.value)} required>
            <option value="">Pick a kind</option>
            {kinds.map((b) => (
              <option key={b.id} value={b.id}>
                {name(b)}
              </option>
            ))}
          </select>
          <AudiencePicker value={audience} onChange={setAudience} />
          <Button type="submit" disabled={save.isPending || !blueprint || !audience}>
            Hold new entries
          </Button>
        </form>
      </div>
    </Fold>
  )
}

/** The audiences of the access policy, which an admin reads on the Security page; the vetting audience is one of them. */
function AudiencePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const held = useHeld()
  const all = held.data?.audiences ?? []
  return (
    <select className={input} aria-label="Audience that vets it" value={value} onChange={(event) => onChange(event.target.value)} required>
      <option value="">Vetted by</option>
      {all.map((a) => (
        <option key={a.id} value={a.id}>
          {a.title}
        </option>
      ))}
    </select>
  )
}
