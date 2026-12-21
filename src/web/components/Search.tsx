// Find anything, in every blueprint at once. Most visits from a phone are a
// look-up, so this page is one tap from anywhere on one. It reads what the
// hub found in the order a person reads it (`/v1/find`): the things the words
// name, closest first with what points at each folded under it, then the
// kinds whose things only mention them, each opened as its grid searched.

import { ChevronRight, Search as SearchIcon } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useBlueprintName, useBlueprints, useFind, useSummary } from '../api.ts'
import { alsoLine } from '../find.ts'
import { areasOf } from '../now.ts'
import { BlueprintIcon, Icon } from '../icons.tsx'
import { ErrorNote, input, Lamp, Link } from './ui.tsx'
import { useVisit } from '../trail.ts'

export function SearchPage() {
  const [query, setQuery] = useVisit('search.query', '')
  const [asked, setAsked] = useVisit('search.asked', '')
  // A pause in typing asks; every key does not.
  useEffect(() => {
    const t = setTimeout(() => setAsked(query.trim()), 200)
    return () => clearTimeout(t)
  }, [query])
  const found = useFind(asked)
  const blueprints = useBlueprints().data?.blueprints ?? []
  const byId = new Map(blueprints.map((b) => [b.id, b]))
  const name = useBlueprintName()
  const kindName = (id: string) => name(byId.get(id) ?? id)
  const summary = useSummary()
  const areas = summary.data ? areasOf(blueprints, summary.data, name).filter((a) => a.count > 0) : []
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => box.current?.focus(), [])
  const named = asked ? (found.data?.named ?? []) : []
  const mentions = asked ? (found.data?.mentions ?? []) : []
  const namedTotal = found.data?.namedTotal ?? 0
  const shown = named.reduce((n, f) => n + 1 + f.also.length, 0)
  return (
    <div className="space-y-4 py-3">
      <h1 className="sr-only">Search</h1>
      <div className="relative">
        <SearchIcon className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-500" aria-hidden />
        <input ref={box} type="search" enterKeyHint="search" className={`${input} w-full py-2.5 pl-9 text-base`} aria-label="Search everything" placeholder="Search every kind" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <ErrorNote error={found.error} />
      {!asked && (
        <>
          <p className="px-1 text-sm text-ink-400">Type a name, a key, or a value. Every kind you can see is searched. Or start from a kind:</p>
          <div className="space-y-4">
            {areas.map((area) => (
              <section key={area.name} aria-label={area.name}>
                <h2 className="mb-1.5 px-1 text-[13px] font-semibold text-ink-300">{area.name}</h2>
                <div className="flex flex-wrap gap-1.5">
                  {area.kinds
                    .filter((k) => k.count > 0)
                    .sort((a, b) => b.count - a.count)
                    .map((k) => (
                      <Link key={k.id} to={{ page: 'inventory', blueprint: k.id }} className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-ink-700 px-3 text-[13px] text-ink-200">
                        {k.level !== 'green' && <Lamp level={k.level} calm />}
                        {k.title}
                        <span className="text-[12px] text-ink-400 tabular-nums">{k.count.toLocaleString('en-US')}</span>
                      </Link>
                    ))}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
      {asked && found.data && !named.length && !mentions.length && <p className="px-1 text-sm text-ink-400">Nothing holds “{asked}”.</p>}
      <div role="status" className="sr-only">
        {asked && found.data ? `${found.data.total} found` : ''}
      </div>
      {named.length > 0 && (
        <section aria-label="Named">
          <h2 className="mb-1.5 px-1 text-[13px] font-semibold text-ink-300">Named “{asked}”</h2>
          <ul className="divide-y divide-ink-800 overflow-hidden rounded-xl border border-ink-700 bg-ink-900/70">
            {named.map(({ entity: e, also }) => (
              <li key={e.id}>
                <Link to={{ page: 'entity', blueprint: e.blueprint, key: e.key }} className="flex items-center gap-3 px-3 py-2.5">
                  <Lamp level={e.status.level} calm />
                  <Icon name={e.icon ?? byId.get(e.blueprint)?.icon} className="size-4 shrink-0 text-ink-300" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium text-ink-100">{e.title}</span>
                    <span className="block truncate text-[12px] text-ink-400">{kindName(e.blueprint)}</span>
                    {also.length > 0 && <span className="block text-[12px] text-ink-400">Also {alsoLine(also, kindName)}</span>}
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-ink-500" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
          {namedTotal > shown && <p className="mt-1.5 px-1 text-[12px] text-ink-400">Showing {shown} of {namedTotal}. Add a word to narrow it.</p>}
        </section>
      )}
      {mentions.length > 0 && (
        <section aria-label="Mentioned in">
          <h2 className="mb-1.5 px-1 text-[13px] font-semibold text-ink-300">Mentioned in</h2>
          <ul className="divide-y divide-ink-800 overflow-hidden rounded-xl border border-ink-700 bg-ink-900/70">
            {mentions.map((m) => {
              const bp = byId.get(m.blueprint)
              return (
                <li key={m.blueprint}>
                  <Link to={{ page: 'inventory', blueprint: m.blueprint, q: asked }} className="flex items-center gap-3 px-3 py-2.5">
                    <BlueprintIcon bp={bp} className="size-4 shrink-0 text-ink-300" />
                    <span className="min-w-0 flex-1 truncate text-[15px] text-ink-100">{kindName(m.blueprint)}</span>
                    <span className="shrink-0 text-[12px] text-ink-400 tabular-nums">{m.count.toLocaleString('en-US')}</span>
                    <ChevronRight className="size-4 shrink-0 text-ink-500" aria-hidden />
                  </Link>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}
