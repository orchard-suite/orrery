// The reports page, read as a briefing: what the reader's reports said and
// what moved, newest first. At its head, the numbers that moved the wrong way
// since each report's edition before, under the report each came from, each
// opening its report with that number's drill open. Under it, one row a
// report, by the day its newest edition came: its team and period, the
// numbers that moved the wrong way first, and a trend; opened in place, the
// edition as a brief. Shelves narrow it by whose it is, by team, and by how
// often it publishes; beside it, what publishes next. Whoever may make a
// report starts one here.

import { CalendarDays, ChevronDown, ChevronRight, Clock, FileChartColumn, Pencil, Plus, Search, Star, Eye } from 'lucide-react'
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ReportLine } from '../../shared/api.ts'
import { REPORT_BLUEPRINT } from '../../shared/model.ts'
import { amountOf } from '../../shared/report.ts'
import { useReports, useStarredKeys, useWhoAmI } from '../api.ts'
import { ago } from '../format.ts'
import { byWhen, editionName, isProse, movedByReport, newsOf, movedMost, periodName, RHYTHMS, rhythmOf, rowNumbers, type Moved, type Rhythm } from '../report.ts'
import { navigate } from '../router.ts'
import { useVisit } from '../trail.ts'
import { PhoneBar } from './PhoneBar.tsx'
import { spot } from '../spots.ts'
import { MenuItem } from './Popover.tsx'
import { Change, MenuButton, Spark, ToneMark, wayOf } from './ReportParts.tsx'
import { EntityStar } from './Star.tsx'
import { ErrorNote, Link } from './ui.tsx'

/** How many headline numbers an opened row shows. */
const MOVERS = 4
/** How many headline numbers a row shows on its line. */
const ROW = 3
/** How many numbers the band shows before it is opened. */
const BAND = 5
/** How many of today's new editions the day's heading names. */
const NAMED = 3
/** How many firings the column of what publishes next lists. */
const NEXT = 8

/** A shelf the library is narrowed to. */
type Shelf = { by: 'all' } | { by: 'starred' } | { by: 'yours' } | { by: 'shared' } | { by: 'home'; id: string } | { by: 'rhythm'; id: Rhythm }

const same = (a: Shelf, b: Shelf) => a.by === b.by && ('id' in a ? a.id : null) === ('id' in b ? b.id : null)

export function ReportsPage() {
  const list = useReports()
  const me = useWhoAmI()
  const starred = useStarredKeys(REPORT_BLUEPRINT)
  const [shelf, setShelf] = useVisit<Shelf>('shelf', { by: 'all' })
  const [q, setQ] = useVisit('search', '')
  const [all, setAll] = useVisit('moved', false)
  const find = useRef<HTMLInputElement>(null)
  const person = me.data?.identity.kind === 'user'
  const reports = list.data?.reports ?? []
  const stars = starred.data ?? new Set<string>()
  const homes = useMemo(() => [...new Map(reports.flatMap((r) => (r.home ? [[r.home.id, r.home] as const] : []))).values()].sort((a, b) => a.title.localeCompare(b.title)), [reports])
  if (list.error) return <div className="py-6"><ErrorNote error={list.error} /></div>
  if (!list.data) return <p className="py-6 text-sm text-ink-400">Loading…</p>

  const on = (r: ReportLine, s: Shelf): boolean => {
    switch (s.by) {
      case 'all': return true
      case 'starred': return stars.has(r.key)
      case 'yours': return r.yours
      case 'shared': return !!r.reader
      case 'home': return r.home?.id === s.id
      case 'rhythm': return !r.reader && rhythmOf(r) === s.id
    }
  }
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const found = (r: ReportLine) => !words.length || words.every((w) => [r.title, r.home?.title ?? '', ...(r.latest?.stats.map((s) => s.title) ?? [])].some((t) => t.toLowerCase().includes(w)))
  const shown = reports.filter((r) => on(r, shelf) && found(r))
  const groups = byWhen(shown, new Date())
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const never = shown.filter((r) => !r.latest)
  const fresh = byWhen(reports, new Date()).find((g) => g.name === 'Today')?.reports ?? []
  const count = (s: Shelf) => reports.filter((r) => on(r, s)).length
  const upcoming = reports
    .flatMap((r) => r.schedules.filter((s) => s.state === 'active' && s.nextAt).map((s) => ({ r, at: s.nextAt! })))
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, NEXT)
  const shelves: { shelf: Shelf; name: string; icon: ReactNode; n: number }[] = [
    { shelf: { by: 'all' }, name: 'Everything', icon: <FileChartColumn aria-hidden />, n: reports.length },
    { shelf: { by: 'starred' }, name: 'Starred', icon: <Star aria-hidden />, n: count({ by: 'starred' }) },
    { shelf: { by: 'yours' }, name: 'Yours to change', icon: <Pencil aria-hidden />, n: count({ by: 'yours' }) },
    { shelf: { by: 'shared' }, name: 'Shared with you', icon: <Eye aria-hidden />, n: count({ by: 'shared' }) },
  ]
  const teams = homes.map((h) => ({ shelf: { by: 'home', id: h.id } as Shelf, name: h.title, n: count({ by: 'home', id: h.id }) }))
  const rhythms = RHYTHMS.map((k) => ({ shelf: { by: 'rhythm', id: k.id } as Shelf, name: k.name, n: count({ by: 'rhythm', id: k.id }) })).filter((k) => k.n)
  const make = () => navigate({ page: 'report-edit', key: null })

  return (
    <div className="rl">
      <PhoneBar>
        <span className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight">Reports</span>
        <button type="button" className="btn btn-ghost rr-icon shrink-0" aria-label="Search reports" onClick={() => find.current?.focus()}>
          <Search aria-hidden className="size-4" />
        </button>
        {person && (
          <button type="button" className="btn btn-solid rr-icon shrink-0" aria-label="New report" onClick={make}>
            <Plus aria-hidden className="size-4" />
          </button>
        )}
      </PhoneBar>
      <header className="rl-head" {...spot('reports.list')}>
        <div>
          <h1>Reports</h1>
          <p>
            {reports.length === 1 ? 'One report' : `${reports.length} reports`}
            {homes.length ? ` from ${homes.length === 1 ? 'one team' : `${homes.length} teams`}` : ''}. {fresh.length ? <>New today: <Named reports={fresh} />.</> : 'Nothing new today.'}
          </p>
        </div>
        <div className="rl-tools">
          <label className="rl-search">
            <Search aria-hidden className="size-4" />
            <span className="sr-only">Search reports</span>
            <input ref={find} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search reports, teams, numbers" />
          </label>
          {person && (
            <button type="button" className="btn btn-solid rl-new" onClick={make}>
              <Plus aria-hidden className="size-4" /> New report
            </button>
          )}
        </div>
      </header>
      <nav className="rl-chips" aria-label="Shelves">
        {(() => {
          // A phone shows the first shelves and the one picked; every shelf is in the menu after them.
          const all = [...shelves.filter((s) => s.n || s.shelf.by === 'all'), ...rhythms, ...teams]
          const first = all.filter((s) => s.shelf.by === 'all' || s.shelf.by === 'yours' || s.shelf.by === 'starred')
          const picked = all.find((s) => same(s.shelf, shelf))
          const shown = picked && !first.includes(picked) ? [...first, picked] : first
          const word = (s: (typeof all)[number]) => (s.shelf.by === 'yours' ? 'Yours' : s.name)
          return (
            <>
              {shown.map((s) => <button key={JSON.stringify(s.shelf)} type="button" aria-pressed={same(s.shelf, shelf)} onClick={() => setShelf(s.shelf)}>{word(s)}</button>)}
              {all.length > shown.length && (
                <MenuButton label="Every shelf" className="rl-chip-more" width={240} items={(close) => all.map((s) => (
                  <MenuItem key={JSON.stringify(s.shelf)} check="radio" active={same(s.shelf, shelf)} onClick={() => { setShelf(s.shelf); close() }}>{word(s)}<span className="ml-auto text-ink-400">{s.n}</span></MenuItem>
                ))}>
                  More <ChevronDown aria-hidden className="size-3.5" />
                </MenuButton>
              )}
            </>
          )
        })()}
      </nav>
      {!reports.length ? (
        <div className="rl-empty">
          <p>No report yet. A report puts saved queries in order, says what changed, and arrives on a schedule.</p>
          {person && <button type="button" className="btn btn-solid" onClick={make}><Plus aria-hidden className="size-4" /> New report</button>}
        </div>
      ) : (
        <div className="rl-body">
          <nav className="rl-shelf" aria-label="Shelves">
            {shelves.map((s) => <ShelfRow key={s.name} on={same(s.shelf, shelf)} icon={s.icon} name={s.name} n={s.n} pick={() => setShelf(s.shelf)} />)}
            {teams.length > 0 && <p className="rl-shelf-h">Teams</p>}
            {teams.map((s) => <ShelfRow key={JSON.stringify(s.shelf)} on={same(s.shelf, shelf)} icon={<span className="rl-dot" aria-hidden />} name={s.name} n={s.n} pick={() => setShelf(s.shelf)} />)}
            {rhythms.length > 0 && <p className="rl-shelf-h">Cadence</p>}
            {rhythms.map((s) => <ShelfRow key={s.name} on={same(s.shelf, shelf)} icon={s.shelf.by === 'rhythm' && s.shelf.id === 'demand' ? <Clock aria-hidden /> : <CalendarDays aria-hidden />} name={s.name} n={s.n} pick={() => setShelf(s.shelf)} />)}
          </nav>
          <div className="rl-feed">
            <Band moved={movedMost(shown, midnight)} all={all} setAll={setAll} today={midnight} />
            {groups.map((g) => (
              <section key={g.name} aria-labelledby={`rl-${g.name}`}>
                <h2 className="rl-day" id={`rl-${g.name}`}>
                  {g.name}<span>{g.reports.length}</span>
                </h2>
                <div className="rl-rows">{g.reports.map((r) => <Row key={r.key} report={r} starred={stars.has(r.key)} today={midnight} />)}</div>
              </section>
            ))}
            {never.length > 0 && (
              <section aria-labelledby="rl-never">
                <h2 className="rl-day" id="rl-never">Not published yet<span>{never.length}</span></h2>
                <div className="rl-rows">{never.map((r) => <Row key={r.key} report={r} starred={stars.has(r.key)} today={midnight} />)}</div>
              </section>
            )}
            {!shown.length && <p className="rl-none">No report here{words.length ? ` matches “${q.trim()}”` : ''}.</p>}
          </div>
          <aside className="rl-next" aria-labelledby="rl-next">
            <h2 id="rl-next">Coming up</h2>
            {upcoming.length ? (
              <ol>
                {upcoming.map(({ r, at }) => (
                  <li key={`${r.key}-${at}`}>
                    <span className="rl-when">{new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', ...(Date.parse(at) - Date.now() > 6 * 86_400_000 ? { month: 'short', day: 'numeric', weekday: undefined } : {}) })}</span>
                    <Link to={{ page: 'report', key: r.key }} className="rl-what">{r.title}</Link>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="rl-quiet">No schedule publishes one.</p>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}

/** Reports by name, the first few as links, and how many more, which opens the Today group. */
function Named({ reports }: { reports: ReportLine[] }) {
  const named = reports.slice(0, NAMED)
  return (
    <>
      {named.map((r, i) => (
        <Fragment key={r.key}>{i ? (i === named.length - 1 && reports.length === named.length ? (named.length > 2 ? ', and ' : ' and ') : ', ') : ''}<Link to={{ page: 'report', key: r.key }}>{r.title}</Link>{newsOf(r.latest) ? ` (${newsOf(r.latest)})` : ''}</Fragment>
      ))}
      {reports.length > named.length ? <>, and <a href="#rl-Today">{reports.length - named.length} more</a></> : ''}
    </>
  )
}

function ShelfRow({ on, icon, name, n, pick }: { on: boolean; icon: ReactNode; name: string; n: number; pick: () => void }) {
  return (
    <button type="button" className="rl-sh" aria-pressed={on} onClick={pick}>
      {icon}
      <span className="rl-sh-name">{name}</span>
      <span className="rl-sh-n">{n}</span>
    </button>
  )
}

/** The numbers that moved the wrong way since each report's edition before, under the report each came from, the furthest first; opened, every number that moved. Each opens its report with its drill open. */
function Band({ moved, all, setAll, today }: { moved: Moved[]; all: boolean; setAll: (all: boolean) => void; /** Since when an edition is new. */ today: Date }) {
  const worse = moved.filter((m) => m.change.tone === 'bad')
  if (!moved.length) return null
  const rows = all ? moved : (worse.length ? worse : moved).slice(0, BAND)
  const groups = movedByReport(rows)
  const reports = new Set(worse.map((m) => m.report.key)).size
  return (
    <section className="rl-band" aria-labelledby="rl-band">
      <header>
        <h2 id="rl-band">{all ? 'Moved since the edition before' : worse.length ? 'Moved the wrong way' : 'Moved the right way'}</h2>
        <span>
          {all || rows.length >= worse.length ? (worse.length === 1 ? 'One number' : `${worse.length} numbers`) : `${rows.length} of ${worse.length} numbers`}{worse.length ? ` in ${reports === 1 ? 'one report' : `${reports} reports`}` : ''} since each edition before · {moved.length - worse.length} moved the right way
        </span>
        <span className="grow" />
        {moved.length > rows.length || all ? (
          <button type="button" className="rq" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Only the wrong way' : `See all ${moved.length} changes`}
            <ChevronRight aria-hidden className={`size-4 ${all ? '-rotate-90' : ''}`} />
          </button>
        ) : null}
      </header>
      <div className="rl-bd-groups">
        {groups.map((g) => (
          <section key={g.report.key} className="rl-bd-g" aria-label={g.report.title}>
            <p className="rl-bd-h">
              <Link to={{ page: 'report', key: g.report.key }}>{g.report.title}</Link>
              {g.report.latest && new Date(g.report.latest.publishedAt) >= today && <span className="rl-fresh">New</span>}
              <span>{[g.report.home?.title, g.report.latest ? (g.report.latest.period ? periodName(g.report.latest.period) : editionName(g.report.latest)) : null].filter(Boolean).join(' · ')}</span>
            </p>
            <ol>
              {g.moved.map((m) => (
                <li key={m.stat.name}>
                  <Link to={{ page: 'report', key: m.report.key, number: m.stat.name }} title={`Open ${m.stat.title} across the editions of ${m.report.title}`}>
                    <span className="rl-bd-mark">{m.stat.tone && <ToneMark tone={m.stat.tone} />}</span>
                    <b className="rl-bd-t">{m.stat.title}</b>
                    <b className="rl-bd-v">{amountOf(m.stat.value, m.stat)}</b>
                    <Change stat={m.stat} />
                    <Spark values={m.report.latest?.trends?.[m.stat.name] ?? []} way={m.change.tone} width={84} />
                    <span className="rl-bd-go" aria-hidden>Trend <ChevronRight className="size-3.5" /></span>
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
    </section>
  )
}

/** A report on one line: its title, its team and period, the numbers that moved the wrong way first, and the trend of the first; opened, its newest edition as a brief. */
function Row({ report: r, starred, today }: { report: ReportLine; starred: boolean; today: Date }) {
  const [open, setOpen] = useState(false)
  const body = useId()
  const l = r.latest
  const first = l ? rowNumbers(l.stats, ROW) : []
  const lead = first[0]
  const fresh = !!l && new Date(l.publishedAt) >= today
  const next = r.schedules.filter((s) => s.state === 'active' && s.nextAt).map((s) => s.nextAt!).sort()[0]
  // The line keeps as many numbers as fit on it whole, in their order; the row opened shows them all.
  const nums = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const box = nums.current
    if (!box) return
    const fit = () => {
      const items = [...box.querySelectorAll<HTMLElement>('.rl-num')]
      // One at a time, in order: a number that would wrap is left out, and a shorter one after it may still fit.
      items.forEach((el, i) => { el.hidden = i > 0 })
      const top = items[0]?.offsetTop ?? 0
      items.slice(1).forEach((el) => {
        el.hidden = false
        if (el.offsetTop > top + 4) el.hidden = true
      })
    }
    fit()
    const seen = new ResizeObserver(fit)
    seen.observe(box)
    return () => seen.disconnect()
  }, [l])
  const toggle = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('a, button, input')) return
    setOpen(!open)
  }
  return (
    <article className={`rl-row${open ? ' rl-open' : ''}`}>
      <div className="rl-line" onClick={toggle}>
        <span className="rl-star">{!r.reader && <EntityStar e={{ blueprint: REPORT_BLUEPRINT, key: r.key, title: r.title, ...(starred ? { starred: true } : {}) }} className="size-7 justify-center" />}</span>
        <span className="rl-who">
          <span className="rl-name">
            <Link to={{ page: 'report', key: r.key }} className="rl-title">{r.title}</Link>
            {fresh && <span className="rl-fresh">New</span>}
          </span>
          <span className="rl-meta">
            {r.home?.title ?? (r.reader ? 'Shared with you' : 'No team')}
            {' · '}
            {l ? <span title={`${editionName(l)}, published ${new Date(l.publishedAt).toLocaleString()}`}>{l.period ? periodName(l.period) : editionName(l)} · {ago(l.publishedAt)}</span> : 'Never published'}
          </span>
        </span>
        <span className="rl-nums" ref={nums}>
          {first.length ? first.map((s) => (
            <span key={s.name} className="rl-num">
              {s.tone && <ToneMark tone={s.tone} />}
              <span className="rl-num-t">{s.title}</span> <b>{amountOf(s.value, s)}</b> <Change stat={s} />
              {s === lead && <span className="rl-trend"><Spark values={l?.trends?.[s.name] ?? []} way={wayOf(s)} width={56} /></span>}
            </span>
          )) : l && isProse(l) ? <span className="rl-said">{l.summary}</span> : !l ? <span className="rl-said">{next ? `First edition ${new Date(next).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}` : 'No schedule publishes it'}</span> : null}
        </span>
        <button type="button" className="rl-open-b" aria-expanded={open} aria-controls={body} aria-label={open ? `Fold ${r.title}` : `Open ${r.title} here`} onClick={() => setOpen(!open)}>
          <ChevronDown aria-hidden className="size-4" />
        </button>
      </div>
      <div id={body} className="rl-brief" hidden={!open}>
        {open && (
          <>
            {l && isProse(l) && <p className="rl-lead">{l.summary}</p>}
            {l && l.stats.length > 0 && (
              <div className="rl-movers">
                {l.stats.slice(0, MOVERS).map((s) => (
                  <Link key={s.name} to={{ page: 'report', key: r.key, number: s.name }} className="rl-mv">
                    <span className="rl-mv-name">{s.tone && <ToneMark tone={s.tone} />} {s.title}</span>
                    <span className="rl-mv-row">
                      <b>{amountOf(s.value, s)}</b>
                      <Change stat={s} />
                    </span>
                    <Spark values={l.trends?.[s.name] ?? []} way={wayOf(s)} />
                  </Link>
                ))}
              </div>
            )}
            {!l && <p className="rl-lead">No edition yet.</p>}
            <Link to={{ page: 'report', key: r.key }} className="btn btn-ghost">Open the report</Link>
          </>
        )}
      </div>
    </article>
  )
}
