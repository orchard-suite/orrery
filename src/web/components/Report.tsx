// One report, read as a document: its head (whose it is, how often it
// publishes, and what may be done with it), its editions on a timeline that
// stays in view, and the edition picked (the newest unless the address names
// one by number or by the period it covers, or the preview a run drew). The
// edition's headline numbers (its stats before its first heading) stand
// first as a ribbon, each with its trend across the editions; opening one
// draws it across them with the query behind it and the rows this edition
// kept (ORY-5005). Then the rest of the edition,
// drawn by the hub's one drawer, with its contents beside it and, on each
// block, its query, its rows, and its workbook. Picking a second edition lays
// the two side by side. Every change to a report is one of its actions; its
// layout is changed on the editor's own page.

import { ChevronDown, ChevronLeft, ChevronRight, Clock, Columns2, Download, Link2, ListFilter, ListTree, MoreHorizontal, Pencil, Printer, Send, Share2, Table2, Users, X } from 'lucide-react'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ReportEditionLine, ReportEditionRead, ReportPage as ReportPageData } from '../../shared/api.ts'
import { REPORT_BLUEPRINT, type ActionView, type Entity } from '../../shared/model.ts'
import { amountOf, parseLayout, type EditionStat } from '../../shared/report.ts'
import { coversOf, drawEdition, periodHead, readOf, textCell, webGrid } from '../../shared/report-draw.ts'
import { useColumnWidth, useReportGrids } from '../report-grid.ts'
import { useActions, useEntity, useReport, useReportEdition, useReportPreview, useSavedQueries } from '../api.ts'
import { inOrder, standing, byPeriod } from '../../shared/editions.ts'
import { blockLine, blockSources, briefOf, headlineBlocks, compareEditions, ribbonRows, editionBefore, editionName, editionOfPeriod, niceTicks, periodName, periodShort, periodSpan, RHYTHMS, rhythmOf, trendsOf, untilWords, type BlockSource, type ComparedData } from '../report.ts'
import { navigate } from '../router.ts'
import { useHere } from '../trail.ts'
import { RunDrawer } from './ActionForm.tsx'
import { Drawer } from './Drawer.tsx'
import { Facts, PhoneTitle } from './PageTop.tsx'
import { MenuItem } from './Popover.tsx'
import { Change, MenuButton, Spark, ToneMark, wayOf } from './ReportParts.tsx'
import { EntityStar } from './Star.tsx'
import { ErrorNote, Fold, Link, useNarrow } from './ui.tsx'

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })

/** The report's own actions that its page offers in its head and its menus, by what each does. */
const PUBLISH = 'orrery_report_publish'
const PREVIEW = 'orrery_report_preview'
const RECIPIENTS = 'orrery_report_recipients'
const READERS = 'orrery_report_readers'
/** Actions the page offers in their own places, or that the editor carries: every other action on the report is under More. */
const PLACED = [PUBLISH, PREVIEW, RECIPIENTS, READERS, 'orrery_report_edit', 'orrery_report_restore', 'orrery_report_new', 'orrery_report_move']

export function ReportPage({ reportKey, edition, compare: compareNumber, period, comparePeriod, preview, number }: { reportKey: string; edition: number | null; compare: number | null; period: string | null; comparePeriod: string | null; preview: string | null; /** The headline number whose drill is open. */ number: string | null }) {
  const page = useReport(reportKey)
  // A named reader may not see the report's record, so it is asked for only once the page says they see it whole.
  const dressed = useEntity({ blueprint: REPORT_BLUEPRINT, key: reportKey }, !!page.data && !page.data.reader)
  const newest = standing(page.data?.editions ?? [])?.number ?? null
  // A period in the address stands for its newest revision.
  const shown = preview ? null : (edition ?? editionOfPeriod(page.data?.editions ?? [], period) ?? newest)
  const compare = compareNumber ?? editionOfPeriod(page.data?.editions ?? [], comparePeriod)
  const one = useReportEdition(reportKey, shown)
  const two = useReportEdition(reportKey, compare)
  const drawn = useReportPreview(reportKey, preview)
  const [running, setRunning] = useState<ActionView | null>(null)
  useHere(page.data?.report.title)
  if (page.error) return <div className="py-6"><ErrorNote error={page.error} /></div>
  if (!page.data) return <p className="py-6 text-sm text-ink-400">Loading…</p>
  const data = page.data
  const { report, editions, reader } = data
  // An edition that covers a period is named by it, so the address reads the same once the period is published again.
  const named = (number: number | null | undefined, as: 'edition' | 'compare') => {
    const line = editions.find((e) => e.number === number)
    if (!line) return {}
    if (line.period && !line.replaced) return as === 'edition' ? { period: line.period } : { comparePeriod: line.period }
    return { [as]: line.number }
  }
  // The drill stays open as the reader steps through editions, and closes when they compare two.
  const go = (to: { edition?: number | null; compare?: number | null; number?: string | null }) => {
    const drill = to.number === undefined ? (to.compare ? null : number) : to.number
    navigate({ page: 'report', key: reportKey, ...named(to.edition === undefined ? shown : to.edition, 'edition'), ...named(to.compare, 'compare'), ...(drill ? { number: drill } : {}) }, { replace: true })
  }
  const reading = preview ? drawn.data : one.data
  const failed = preview ? drawn.error : one.error
  return (
    // Printed, the page is the edition alone at the width the reader's column draws it, scaled to the page (`print.ts`).
    <div className="rr" data-print-fit>
      {reading && <PrintHead data={data} read={reading} preview={preview !== null} />}
      <Head data={data} entity={dressed.data ?? null} run={setRunning} ahead={!preview && !editions.length} />
      {preview && (
        <p className="rr-banner">
          A preview from the newest data, drawn by a run and sent to nobody. <Link to={{ page: 'action-run', id: preview }} className="text-orbit hover:underline">Open the run</Link> ·{' '}
          <button type="button" className="text-orbit hover:underline" onClick={() => navigate({ page: 'report', key: reportKey }, { replace: true })}>Back to the newest edition</button>
        </p>
      )}
      {editions.length > 0 && !preview && <EditionBar editions={editions} shown={shown} compare={compare} reading={one.data ?? null} go={go} />}
      {compare && one.data && two.data ? (
        <Compared a={one.data} b={two.data} onClose={() => go({ edition: shown })} />
      ) : reading ? (
        <Edition read={reading} page={data} reportKey={reportKey} preview={preview} open={number} go={go} />
      ) : failed ? (
        <ErrorNote error={failed} />
      ) : !preview && !editions.length ? (
        reader ? <div className="rr-empty"><p>No edition yet.</p></div> : <Ahead data={data} entity={dressed.data ?? null} run={setRunning} />
      ) : (
        <p className="py-6 text-sm text-ink-400">Loading…</p>
      )}
      {running && <RunDrawer action={running} entity={dressed.data ?? null} onClose={() => setRunning(null)} />}
    </div>
  )
}

/** The report's own actions the reader may run on it, and one of them by id. */
function useOffered(entity: Entity | null) {
  const actions = useActions()
  const offered = (actions.data?.actions ?? []).filter((a) => a.canRun && (entity?.actions ?? []).includes(a.id))
  // Known once both the actions and the entity have answered: the head draws its controls together, so none jumps.
  return { offered, action: (id: string) => offered.find((a) => a.id === id), known: actions.data !== undefined && entity !== null }
}

/** A report with no edition yet, to someone who sees its layout: what its first edition will hold, block by block, and when it comes. */
function Ahead({ data, entity, run }: { data: ReportPageData; entity: Entity | null; run: (a: ActionView) => void }) {
  const layout = useMemo(() => parseLayout(String(data.report.fields.layout ?? '')).layout, [data])
  const { action } = useOffered(entity)
  const queries = useSavedQueries()
  // A data set is named by its query's title where the reader may see the query.
  const named = (d: string) => {
    const def = layout?.data[d]
    const q = def && 'query' in def ? queries.data?.queries.find((x) => x.id === def.query) : undefined
    return q?.title ?? d
  }
  const live = data.schedules.find((s) => s.state === 'active')
  const publish = action(PUBLISH)
  const previewing = action(PREVIEW)
  return (
    <section className="rr-ahead" aria-labelledby="rr-ahead">
      <h2 id="rr-ahead">No edition yet. This is what its first will hold.</h2>
      {layout && layout.blocks.length > 0 ? (
        <ol className="rr-ahead-l">
          {layout.blocks.map((b) => {
            const line = blockLine(b, named)
            return b.kind === 'heading'
              ? <li key={b.line} className={`rr-ahead-h rr-ahead-h${b.level}`}>{b.text}</li>
              : <li key={b.line}><span>{line.kind}</span>{line.says}</li>
          })}
        </ol>
      ) : (
        <p className="rr-ahead-none">Its layout holds no block yet.{data.canChange ? ' Edit it to add the first.' : ''}</p>
      )}
      <footer className="rr-ahead-f">
        <span><Clock aria-hidden className="size-4" />{live?.nextAt ? `First edition ${new Date(live.nextAt).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })} · ${untilWords(live.nextAt)}` : 'No schedule publishes it'}</span>
        <span className="grow" />
        {(previewing || publish) && (
          <span className="rr-ahead-do">
            {previewing && <button type="button" className="btn btn-ghost" aria-haspopup="dialog" onClick={() => run(previewing)}>Preview</button>}
            {publish && <button type="button" className="btn btn-solid" aria-haspopup="dialog" onClick={() => run(publish)}><Send aria-hidden className="size-4" /> Publish now</button>}
          </span>
        )}
      </footer>
    </section>
  )
}

/** The entity a report's home is, where the reader may see it. */
const homeOf = (report: ReportPageData['report']) => Object.entries(report.relations).find(([name]) => name.startsWith('home_'))?.[1]?.[0]

/** A text as a CSS string, for a page's foot. */
const cssString = (text: string) => `"${text.replace(/[\\"<\n]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`

/**
 * The head a printed edition carries in place of the page's, which prints
 * none of its controls: whose it is, its title, what it covers, and when it
 * was read. It also names the report and its period in each page's foot.
 */
function PrintHead({ data, read, preview }: { data: ReportPageData; read: ReportEditionRead; preview: boolean }) {
  const { report } = data
  const home = homeOf(report)
  const covers = coversOf(read.content)
  const mark = periodHead(read.content, preview)?.mark
  return (
    <header className="rr-print-head">
      <style>{`@page { @bottom-left { content: ${cssString([report.title, covers].filter(Boolean).join(' · '))}; } }`}</style>
      {home && <p className="rr-print-home">{home.title ?? home.key}</p>}
      <h1>{report.title}</h1>
      {covers && <p className="rr-print-covers">{covers}{mark ? ` · ${mark}` : ''}</p>}
      <p className="rr-print-read">{readOf(read.content, preview)}{report.fields.closed === true ? ' · Closed to its home' : ''}</p>
    </header>
  )
}

/** The report's head: its home and how often it publishes, its title, its schedule and people, and what the reader may do with it. */
function Head({ data, entity, run, ahead }: { data: ReportPageData; entity: Entity | null; run: (a: ActionView) => void; /** Never published, so the page below offers the first edition itself. */ ahead: boolean }) {
  const { report, reader, canChange, schedules } = data
  const home = homeOf(report)
  const { offered, action, known } = useOffered(entity)
  const narrow = useNarrow()
  const rest = offered.filter((a) => !PLACED.includes(a.id))
  const rhythm = RHYTHMS.find((r) => r.id === rhythmOf({ schedules }))!
  const live = schedules.find((s) => s.state === 'active')
  const recipients = Array.isArray(report.fields.recipients) ? report.fields.recipients.length : 0
  const readers = Array.isArray(report.fields.readers) ? report.fields.readers.length : 0
  const link = typeof location === 'undefined' ? '' : location.href
  const share = (close: () => void) => (
    <>
      <MenuItem onClick={() => { void navigator.clipboard?.writeText(link); close() }}><Link2 aria-hidden className="size-4" /> Copy the link</MenuItem>
      {action(RECIPIENTS) && <MenuItem onClick={() => { run(action(RECIPIENTS)!); close() }}><Send aria-hidden className="size-4" /> Change who it is sent to</MenuItem>}
      {action(READERS) && <MenuItem onClick={() => { run(action(READERS)!); close() }}><Users aria-hidden className="size-4" /> Change who may read it</MenuItem>}
    </>
  )
  const more = (close: () => void) => (
    <>
      {canChange && <MenuItem onClick={() => { navigate({ page: 'report-edit', key: report.key }); close() }}>Layout, schedule, people, and versions</MenuItem>}
      <MenuItem onClick={() => { navigate({ page: 'entity', blueprint: REPORT_BLUEPRINT, key: report.key }); close() }}>Its record</MenuItem>
      {/* The menu closes first, so the page prints without it. */}
      <MenuItem onClick={() => { close(); setTimeout(() => window.print(), 0) }}><Printer aria-hidden className="size-4" /> Print or save as PDF</MenuItem>
      {rest.map((a) => <MenuItem key={a.id} danger={a.id === 'orrery_report_remove'} onClick={() => { run(a); close() }}>{a.title}</MenuItem>)}
    </>
  )
  const publish = action(PUBLISH)
  const previewing = action(PREVIEW)
  return (
    <header className="rr-head">
      {narrow && (
        <PhoneTitle title={report.title} up={{ page: 'reports' }}>
          {!reader && <MenuButton label="Share" className="btn btn-ghost rr-icon shrink-0" items={share}><Share2 aria-hidden className="size-4" /></MenuButton>}
          {!reader && <MenuButton label={`More for ${report.title}`} className="btn btn-ghost rr-icon shrink-0" items={more}><MoreHorizontal aria-hidden className="size-4" /></MenuButton>}
        </PhoneTitle>
      )}
      <div className="rr-titles">
        {!narrow && <h1>{report.title}</h1>}
        <Facts className="rr-facts">
          {home ? <Link to={{ page: 'entity', blueprint: home.blueprint, key: home.key }}>{home.title ?? home.key}</Link> : reader ? 'Shared with you' : null}
          {!reader &&
            [
              home ? '' : null,
              rhythm.id === 'demand' ? (data.editions.length ? 'Published on demand' : 'Not published yet') : `${rhythm.name} report`,
              report.fields.closed === true ? 'Closed to its home' : null,
              live ? `${live.when[0]!.toUpperCase()}${live.when.slice(1)}` : schedules.length ? `${schedules[0]!.when}, ${schedules[0]!.state === 'paused' ? 'paused' : 'waiting for approval'}` : 'No schedule',
              live?.nextAt ? `next ${untilWords(live.nextAt)}` : null,
              recipients === 1 ? 'One recipient' : `${recipients} recipients`,
              readers ? (readers === 1 ? 'one reader' : `${readers} readers`) : null,
              `Version ${String(report.fields.version ?? '–')}`,
            ]
              .filter((x) => x !== null)
              .join(' · ')}
        </Facts>
      </div>
      {!reader && known && (
        <div className="rr-actions">
          {entity && <EntityStar e={entity} className="rr-star" />}
          <MenuButton label="Share" className="btn btn-ghost rr-btn" items={share}><Share2 aria-hidden className="size-4" /> Share</MenuButton>
          {canChange && <Link to={{ page: 'report-edit', key: report.key }} className="btn btn-ghost rr-btn"><Pencil aria-hidden className="size-4" /> Edit</Link>}
          {publish && !ahead && (
            <span className="rr-split">
              <button type="button" className="btn btn-solid" aria-haspopup="dialog" onClick={() => run(publish)}><Send aria-hidden className="size-4" /> Publish</button>
              {previewing && (
                <MenuButton label="More ways to publish" className="btn btn-solid rr-split-more" items={(close) => <MenuItem onClick={() => { run(previewing); close() }}>Preview with live data, sent to nobody</MenuItem>}>
                  <ChevronDown aria-hidden className="size-4" />
                </MenuButton>
              )}
            </span>
          )}
          <MenuButton label={`More for ${report.title}`} className="btn btn-ghost rr-btn rr-icon" items={more}><MoreHorizontal aria-hidden className="size-4" /></MenuButton>
        </div>
      )}
    </header>
  )
}

/** The editions on a timeline that stays in view as the edition scrolls: each named by the period it covers, the one shown picked, and a second to compare. */
function EditionBar({ editions, shown, compare, reading, go }: { editions: ReportEditionLine[]; shown: number | null; compare: number | null; reading: ReportEditionRead | null; go: (to: { edition?: number | null; compare?: number | null }) => void }) {
  // Oldest first by where each lies, a period by its newest revision; the one shown stays on the line though a later revision replaced it.
  const line = inOrder(editions.filter((e) => !e.replaced || e.number === shown)).reverse()
  const at = line.findIndex((e) => e.number === shown)
  const bar = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  // The line keeps the editions nearest the one shown that fit beside the rest of the bar, a newer before an older at the same distance.
  useLayoutEffect(() => {
    const root = bar.current
    const tl = strip.current
    if (!root || !tl) return
    const fit = () => {
      const items = [...tl.children] as HTMLElement[]
      items.forEach((el) => { el.hidden = false })
      const widths = items.map((el) => el.offsetWidth)
      const others = [...root.children].filter((el) => el !== tl && !el.classList.contains('grow') && (el as HTMLElement).offsetParent !== null).reduce((sum, el) => {
        const own = getComputedStyle(el)
        return sum + (el as HTMLElement).offsetWidth + parseFloat(own.marginLeft) + parseFloat(own.marginRight) + parseFloat(getComputedStyle(root).columnGap || '8')
      }, 0)
      const pad = getComputedStyle(root)
      let room = root.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight) - others - 2
      const order = items.map((_e, i) => i).sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || b - a)
      const keep = new Set<number>()
      for (const i of order) {
        if (widths[i]! + 2 > room && keep.size > 0) break
        keep.add(i)
        room -= widths[i]! + 2
      }
      items.forEach((el, i) => { el.hidden = !keep.has(i) })
    }
    fit()
    const seen = new ResizeObserver(fit)
    seen.observe(root)
    return () => seen.disconnect()
  }, [line.length, at, reading])
  const current = editions.find((e) => e.number === shown)
  const head = reading ? periodHead(reading.content) : null
  // Where a phone has no room for the contents beside the edition, the bar offers them; the headline numbers are the first stop.
  const contents = reading ? [...(hasNumbers(reading.content.blocks) ? [{ at: -1, text: 'Headline numbers', level: 1 }] : []), ...contentsOf(reading.content.blocks)] : []
  return (
    <div className="rr-edbar" ref={bar}>
      <button type="button" className="rr-sq" aria-label="Older edition" disabled={at <= 0} onClick={() => go({ edition: line[at - 1]!.number })}><ChevronLeft aria-hidden className="size-4" /></button>
      <div className="rr-tl" role="tablist" aria-label="Editions" ref={strip}>
        {line.map((e) => (
          <button key={e.number} type="button" role="tab" aria-selected={e.number === shown} className={`rr-tl-e${e.number === compare ? ' rr-against' : ''}`} title={`${editionName(e)} · published ${when(e.publishedAt)}`} onClick={() => go({ edition: e.number, compare: compare === e.number ? null : compare })}>
            <span className="rr-tl-dot" aria-hidden />
            <b>{e.period ? periodShort(e.period) : `#${e.number}`}</b>
            <small>{e.period ? periodSpan(e.period) || new Date(e.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : new Date(e.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</small>
          </button>
        ))}
      </div>
      <button type="button" className="rr-sq" aria-label="Newer edition" disabled={at < 0 || at >= line.length - 1} onClick={() => go({ edition: line[at + 1]!.number })}><ChevronRight aria-hidden className="size-4" /></button>
      {current && (
        <MenuButton label={`Every edition, ${editions.length} in all`} className="rr-now" width={280} items={(close) => (
          <EveryEdition editions={editions} shown={shown} compare={compare} go={go} close={close} />
        )}>
          <b><span className="rr-now-long">{head ? head.covers : editionName(current)}</span><span className="rr-now-short">{current.period ? periodName(current.period) : editionName(current)}</span>{head?.mark ? <span className="rr-sofar">{head.mark}</span> : null}<ChevronDown aria-hidden className="rr-now-v" /></b>
          <small>{head ? `${head.read}${head.mark ? ` · ${head.reach}` : ''}` : `Published ${when(current.publishedAt)}`}{current.replaced ? ' · replaced by a later revision' : ''}</small>
        </MenuButton>
      )}
      <span className="grow" />
      {contents.length > 0 && (
        <MenuButton label="Contents" className="btn btn-ghost rr-contents" width={260} items={(close) => contents.map((c) => (
          <MenuItem key={c.at} onClick={() => { document.getElementById(c.at < 0 ? 'rr-numbers' : `rp-b${c.at}`)?.scrollIntoView({ block: 'start' }); close() }}>
            <span className={c.level > 1 ? 'pl-3' : ''}>{c.text}</span>
          </MenuItem>
        ))}>
          <ListTree aria-hidden className="size-4" /> Contents
        </MenuButton>
      )}
      {line.length > 1 && (
        <MenuButton label="Compare with another edition" className="btn btn-ghost rr-compare" width={280} items={(close) => (
          <>
            {compare && <MenuItem onClick={() => { go({ edition: shown }); close() }}>Stop comparing</MenuItem>}
            {line.filter((e) => e.number !== shown).slice().reverse().map((e) => (
              <MenuItem key={e.number} check="radio" active={e.number === compare} onClick={() => { go({ edition: shown, compare: e.number }); close() }}>{editionName(e)}</MenuItem>
            ))}
          </>
        )}>
          <Columns2 aria-hidden className="size-4" /> {compare ? 'Comparing' : 'Compare'}
        </MenuButton>
      )}
    </div>
  )
}

/** Every edition to pick from: each period in its place, the newest first, with its older revisions under it; at its foot a way to lay another beside the one shown, and picked, the list is the editions to compare with. */
function EveryEdition({ editions, shown, compare, go, close }: { editions: ReportEditionLine[]; shown: number | null; compare: number | null; go: (to: { edition?: number | null; compare?: number | null }) => void; close: () => void }) {
  const [against, setAgainst] = useState(false)
  const groups = byPeriod(editions)
  // Newest first, oldest last, as the reader picks: the newest period on top.
  const line = groups.map((g) => g.stands)
  const day = (e: ReportEditionLine) => (e.period ? periodSpan(e.period) : '') || new Date(e.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  if (against) {
    return (
      <>
        <p className="px-3 py-1 text-[12px] text-ink-400">Compare with</p>
        {line.filter((e) => e.number !== shown).map((e) => (
          <MenuItem key={e.number} check="radio" active={e.number === compare} onClick={() => { go({ edition: shown, compare: e.number }); close() }}>{editionName(e)}<span className="ml-auto text-ink-400">{day(e)}</span></MenuItem>
        ))}
      </>
    )
  }
  const item = (e: ReportEditionLine, older: boolean) => (
    <MenuItem key={e.number} check="radio" active={e.number === shown} onClick={() => { go({ edition: e.number, compare }); close() }}>
      <span className={older ? 'pl-3 text-ink-400' : ''}>{older ? `Revision ${e.revision ?? 1}` : editionName(e)}</span>{e.number === shown && <span className="rl-fresh">Shown</span>}<span className="ml-auto text-ink-400">{older ? when(e.publishedAt) : day(e)}</span>
    </MenuItem>
  )
  return (
    <>
      {groups.flatMap((g) => [item(g.stands, false), ...g.older.map((e) => item(e, true))])}
      {line.length > 1 && (
        <div className="rr-every-foot">
          {compare
            ? <MenuItem onClick={() => { go({ edition: shown }); close() }}>Stop comparing</MenuItem>
            : <MenuItem onClick={() => setAgainst(true)}><Columns2 aria-hidden className="size-4" /> Compare two editions</MenuItem>}
        </div>
      )}
    </>
  )
}

/** One headline number of the edition shown, with its trend across the editions and how it moved since the one before. */
interface Headline {
  stat: EditionStat
  block: number
  points: { label: string; /** The edition in a word or two, for the drill's title. */ name: string; value: number; number: number }[]
}

/** An edition as the hub draws it, its headline numbers lifted into a ribbon, its contents beside it, and each block's query and rows a hover away. */
function Edition({ read, page, reportKey, preview, open, go }: { read: ReportEditionRead; page: ReportPageData; reportKey: string; preview: string | null; open: string | null; go: (to: { edition?: number | null; number?: string | null }) => void }) {
  const base = `/v1/reports/${encodeURIComponent(reportKey)}/editions/${read.content.number}`
  // Each table downloads the rows this edition, or this preview, kept of it.
  const kept = preview ? `/v1/reports/${encodeURIComponent(reportKey)}/previews/${encodeURIComponent(preview)}` : base
  const layout = useMemo(() => (page.reader ? null : parseLayout(String(page.report.fields.layout ?? '')).layout), [page])
  const sources = useMemo(() => blockSources(read.content, layout), [read, layout])
  const headlines = useMemo((): Headline[] => {
    const trends = new Map(trendsOf(page.stats, page.editions).map((t) => [t.stat.name, t.trend]))
    const byPlace = inOrder(page.editions.filter((e) => !e.replaced)).reverse()
    const head = headlineBlocks(read.content.blocks)
    return read.content.blocks.flatMap((b, block) =>
      b.kind === 'stats' && head.has(block)
        ? b.items.map((stat) => ({
            stat,
            block,
            points: (trends.get(stat.name)?.points ?? []).map((p, i) => {
              const e = byPlace.filter((x) => typeof x.headline[stat.name] === 'number')[i]
              return { label: e?.period ? periodShort(e.period) : `#${e?.number ?? i + 1}`, name: e?.period ? periodName(e.period) : `Edition ${e?.number ?? i + 1}`, value: p.value, number: e?.number ?? 0 }
            }),
          }))
        : [],
    )
  }, [read, page])
  // The headline numbers stand in the ribbon, so the drawn edition leaves their blocks empty, each block keeping its place, and a heading over nothing but them goes with them. A stats block under a later heading is drawn in its section.
  const lifted = useMemo(() => liftedOf(read.content.blocks), [read])
  const drawn = useRef<HTMLDivElement>(null)
  // Charts are drawn as wide as the reading column, so their words stand at their own size at every width.
  const width = useColumnWidth(drawn)
  const html = useMemo(() => {
    const content = { ...read.content, blocks: read.content.blocks.map((b, i) => (lifted.has(i) ? { kind: 'text' as const, text: '' } : b)) }
    return drawEdition(content, 'web', undefined, (block, data) => `${kept}/data/${encodeURIComponent(data)}/export?table=${block}`, preview !== null, width)
  }, [read, kept, preview, lifted, width])
  useReportGrids(drawn, html)
  const setOpen = (name: string | null) => go({ number: name })
  const [rows, setRows] = useState<string | null>(null)
  const [hover, setHover] = useState<{ block: number; top: number } | null>(null)
  const contents = useMemo(() => contentsOf(read.content.blocks), [read])
  const [here, setHere] = useState<number | null>(null)
  // The contents light the last heading that passed under the sticky bar, or the headline numbers while nothing has.
  useEffect(() => {
    const root = drawn.current
    if (!root) return
    let frame = 0
    const look = () => {
      frame = 0
      // At the page's foot a last short section never reaches the bar, so any heading in view counts.
      const foot = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2
      const line = foot ? window.innerHeight : 120
      const passed = [...root.querySelectorAll<HTMLElement>('h2[data-block], h3[data-block]')].filter((h) => h.getBoundingClientRect().top <= line)
      setHere(passed.length ? Number(passed.at(-1)!.dataset.block) : null)
    }
    const scrolled = () => { if (!frame) frame = requestAnimationFrame(look) }
    look()
    document.addEventListener('scroll', scrolled, { capture: true, passive: true })
    return () => {
      document.removeEventListener('scroll', scrolled, { capture: true })
      if (frame) cancelAnimationFrame(frame)
    }
  }, [html])
  const point = (target: EventTarget | null) => {
    const section = target instanceof Element ? target.closest<HTMLElement>('section[data-block]') : null
    const at = section ? Number(section.dataset.block) : null
    if (at === null || !sources.has(at) || !drawn.current) return
    if (hover?.block !== at) setHover({ block: at, top: section!.offsetTop })
  }
  const toolsOf = (source: BlockSource): ReactNode => (
    <>
      {source.query && <Link to={{ page: 'query', id: source.query, ...(read.content.period ? { period: read.content.period } : {}) }} className="rr-bt"><ListFilter aria-hidden />Open query</Link>}
      {read.data[source.data] && <button type="button" className="rr-bt" onClick={() => setRows(source.data)}><Table2 aria-hidden />Rows</button>}
      {read.data[source.data] && <a className="rr-bt" href={`${kept}/data/${encodeURIComponent(source.data)}/export`}><Download aria-hidden />Excel</a>}
    </>
  )
  const opened = headlines.find((h) => h.stat.name === open)
  const n = headlines.length
  // The numbers' changes are since the edition before the one shown, which the sentence over them names.
  const before = editionBefore(page.editions, read.content)
  const since = before ? (before.period ? periodName(before.period) : `Edition ${before.number}`) : null
  const brief = n && since ? briefOf(headlines.map((h) => h.stat), since) : null
  return (
    <div className="rr-grid">
      <nav className="rr-toc" aria-label="Contents">
        <p className="rr-toc-h">Contents</p>
        {n > 0 && <a href="#rr-numbers" className={here === null ? 'rr-on' : ''}>Headline numbers</a>}
        {contents.map((c) => <a key={c.at} href={`#rp-b${c.at}`} className={`rr-l${c.level}${here === c.at ? ' rr-on' : ''}`}>{c.text}</a>)}
        {!preview && (
          <div className="rr-toc-foot">
            <a href={`${base}/data`}><Download aria-hidden />Download its data</a>
            <a href={`${base}/body`} target="_blank" rel="noreferrer"><Link2 aria-hidden />Open as a page to forward</a>
          </div>
        )}
      </nav>
      <div className="rr-doc" data-print-column>
        {brief && (
          <p className="rr-say">
            {brief.map((p, i) =>
              typeof p === 'string' ? (
                <Fragment key={i}>{p.split(/(the wrong way|the right way)/).map((w, k) => (w === 'the wrong way' ? <span key={k} className="rr-say-bad">{w}</span> : w === 'the right way' ? <span key={k} className="rr-say-good">{w}</span> : w))}</Fragment>
              ) : (
                <button key={i} type="button" className="rr-say-n" aria-expanded={open === p.name} onClick={() => setOpen(open === p.name ? null : p.name)}>{p.title}</button>
              ),
            )}
          </p>
        )}
        {n > 0 && (
          <section id="rr-numbers" className="rr-ribbon" aria-label="Headline numbers">
            {/* Each stats block the ribbon lifts is a row of its own, as its layout drew it. */}
            {ribbonRows(headlines).map((row) => (
              <div key={row[0]!.block} className="rr-ribbon-row" data-n={row.length <= 6 ? row.length : Math.ceil(row.length / 2)} style={{ '--h': Math.ceil(row.length / 2) } as React.CSSProperties}>
            {row.map((h) => (
              <button key={h.stat.name} type="button" className={`rr-hl${h.stat.lead ? ' rr-hl-lead' : ''}`} aria-expanded={open === h.stat.name} onClick={() => setOpen(open === h.stat.name ? null : h.stat.name)}>
                <span className="rr-hl-top">
                  <span className="rr-hl-name">{h.stat.tone && <ToneMark tone={h.stat.tone} />} {h.stat.title}</span>
                  <span className="rr-hl-go" aria-hidden>Trend <ChevronRight className="size-3.5" /></span>
                </span>
                <span className="rr-hl-val"><span className="rr-hl-amt">{amountOf(h.stat.value, h.stat)}</span>{h.stat.also && <span className="rr-hl-also">/ {amountOf(h.stat.also.value, h.stat.also)}</span>}</span>
                {h.stat.note && <span className="rr-hl-note">{h.stat.note}</span>}
                {/* A spark the layout names is the item's own rows; else the number across the editions. */}
                <span className="rr-hl-foot"><Change stat={h.stat} /><Spark values={h.stat.spark ? h.stat.spark.filter((v): v is number => v !== null) : h.points.map((p) => p.value)} way={wayOf(h.stat)} width={64} height={20} /></span>
              </button>
            ))}
              </div>
            ))}
          </section>
        )}
        {n > 0 && since && <p className="rr-since">Changes are since {since}.</p>}
        {opened && <Drill headline={opened} shown={read.content.number} period={read.content.period} source={sources.get(opened.block) ?? null} hasRows={!!read.data[sources.get(opened.block)?.data ?? '']} onRows={setRows} onClose={() => setOpen(null)} go={(edition) => go({ edition })} />}
        <div className="rr-drawn" onMouseOver={(e) => point(e.target)} onFocus={(e) => point(e.target)} onMouseLeave={() => setHover(null)}>
          {hover && sources.get(hover.block) && <div className="rr-tools" style={{ top: hover.top - 6 }}>{toolsOf(sources.get(hover.block)!)}</div>}
          <div ref={drawn} dangerouslySetInnerHTML={{ __html: html }} />
        </div>
      </div>
      {rows && read.data[rows] && (
        <Drawer title={`Rows of ${rows}`} subtitle={<p>As {preview ? 'the preview' : editionName({ number: read.content.number, ...(read.content.period ? { period: read.content.period, revision: read.content.revision ?? 1 } : {}) })} kept them when it was drawn, never read again.</p>} onClose={() => setRows(null)} width={880}>
          <div className="space-y-2 p-4">
            <DrawnGrid columns={read.data[rows].columns.map((c) => c.title)} rows={read.data[rows].rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))))} label={rows} />
            {read.data[rows].total > read.data[rows].rows.length && <p className="text-[12px] text-ink-400">{read.data[rows].rows.length} of {read.data[rows].total.toLocaleString('en-US')} rows</p>}
            <a className="btn btn-ghost" href={`${kept}/data/${encodeURIComponent(rows)}/export`}><Download aria-hidden className="size-4" /> Download as Excel</a>
          </div>
        </Drawer>
      )}
    </div>
  )
}

/** The edition's contents: its headings that stand over something the ribbon did not take. */
function contentsOf(blocks: ReportEditionRead['content']['blocks']): { at: number; text: string; level: number }[] {
  const lifted = liftedOf(blocks)
  return blocks.flatMap((b, i) => (b.kind === 'heading' && b.level < 3 && !lifted.has(i) ? [{ at: i, text: b.text, level: b.level }] : []))
}

/** Whether the edition's ribbon draws any headline number. */
const hasNumbers = (blocks: ReportEditionRead['content']['blocks']) => headlineBlocks(blocks).size > 0

/** The blocks the ribbon takes from the drawn edition: its headline numbers, and a heading whose part holds nothing else. */
function liftedOf(blocks: ReportEditionRead['content']['blocks']): Set<number> {
  const out = headlineBlocks(blocks)
  blocks.forEach((b, i) => {
    if (b.kind !== 'heading') return
    let j = i + 1
    while (j < blocks.length && !(blocks[j]!.kind === 'heading' && (blocks[j] as { level: number }).level <= b.level)) j++
    if (j > i + 1 && blocks.slice(i + 1, j).every((x, k) => out.has(i + 1 + k) || (x.kind === 'heading'))) out.add(i)
  })
  return out
}

/** One headline number opened: its line across the editions, each edition's value with how it moved, and what lies behind it. */
function Drill({ headline: h, shown, period, source, hasRows, onRows, onClose, go }: { headline: Headline; shown: number; period: string | undefined; source: BlockSource | null; hasRows: boolean; onRows: (data: string) => void; onClose: () => void; go: (edition: number) => void }) {
  const { stat, points } = h
  const at = points.find((p) => p.number === shown)
  const [every, setEvery] = useState(false)
  // Folded, the table keeps the editions around the one shown; the chart above holds them all.
  const i = points.findIndex((p) => p.number === shown)
  const from = Math.max(0, Math.min(points.length - FOLDED, (i < 0 ? points.length : i) - Math.floor(FOLDED / 2)))
  const rows = every ? points.map((p, k) => [p, k] as const) : points.slice(from, from + FOLDED).map((p, k) => [p, from + k] as const)
  return (
    <div className="rr-drill" role="region" aria-label={`${stat.title}, across editions`}>
      <header>
        <b>{stat.title}{at ? ` · ${at.name}` : ''}</b>
        <span>{points.length === 1 ? 'in one edition' : `across ${points.length} editions`}</span>
        {source && (
          <span className="rr-drill-go">
            {hasRows && <button type="button" className="btn btn-ghost" onClick={() => onRows(source.data)}><Table2 aria-hidden className="size-4" /> Rows this edition kept</button>}
            {source.query && <Link to={{ page: 'query', id: source.query, ...(period ? { period } : {}) }} className="rq"><ListFilter aria-hidden className="size-4" /> Open its query</Link>}
          </span>
        )}
        <button type="button" className="rr-sq" aria-label="Close" onClick={onClose}><X aria-hidden className="size-4" /></button>
      </header>
      {points.length > 1 && <BigChart points={points} stat={stat} shown={shown} />}
      <div className="rr-drill-table">
        <table>
          <thead><tr><th scope="col">Edition</th><th scope="col" className="rp-num">{stat.title}</th><th scope="col" className="rp-num">Change</th></tr></thead>
          <tbody>
            {rows.map(([p, k]) => {
              const before = points[k - 1]
              return (
                <tr key={p.number} className={p.number === shown ? 'rr-cur' : ''}>
                  <td><button type="button" onClick={() => go(p.number)}>{p.label}</button></td>
                  <td className="rp-num">{amountOf(p.value, stat)}</td>
                  <td className="rp-num">{before ? <Change stat={{ ...stat, value: p.value, was: before.value }} /> : '–'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {points.length > FOLDED && (
          <button type="button" className="rq rr-drill-more" aria-expanded={every} onClick={() => setEvery(!every)}>
            {every ? 'Fewer editions' : `Every edition (${points.length})`}
            <ChevronDown aria-hidden className={`size-4 ${every ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
    </div>
  )
}

/** How many editions the drill's line names at most, and its table shows folded. */
const LABELLED = 12
const FOLDED = 6

/** A number's line across editions, large: each point its value, the edition shown filled. */
function BigChart({ points, stat, shown }: { points: Headline['points']; stat: EditionStat; shown: number }) {
  // Drawn at the width it is shown, so its words stay the page's size at any width.
  const box = useRef<SVGSVGElement>(null)
  const [w, setW] = useState(560)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const seen = new ResizeObserver(() => setW(Math.max(320, Math.round(el.clientWidth))))
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  const ht = 160
  const values = points.map((p) => p.value)
  const ticks = niceTicks(Math.min(0, ...values), Math.max(...values) || 1)
  const lo = ticks[0]!
  const hi = ticks.at(-1)!
  const x = (i: number) => 76 + (i / Math.max(1, points.length - 1)) * (w - 100)
  const y = (v: number) => ht - 26 - ((v - lo) / (hi - lo || 1)) * (ht - 44)
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)} ${y(p.value)}`).join(' ')
  // Past a dozen editions the line names every few, counted back from the newest, and always the one shown.
  const every = Math.ceil(points.length / LABELLED)
  const said = (i: number) => points[i]!.number === shown || (points.length - 1 - i) % every === 0
  return (
    <svg ref={box} className="rr-big" viewBox={`0 0 ${w} ${ht}`} role="img" aria-label={`${stat.title} across editions: ${points.map((p) => `${p.label} ${amountOf(p.value, stat)}`).join(', ')}`}>
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={46} x2={w - 12} y1={y(t)} y2={y(t)} className="rr-big-g" />
          <text x={40} y={y(t) + 4} className="rr-big-ax" textAnchor="end">{amountOf(t, { unit: stat.unit, format: stat.format })}</text>
        </g>
      ))}
      <path d={d} className="rr-big-ln" />
      {points.map((p, i) => (
        <g key={p.number}>
          <circle cx={x(i)} cy={y(p.value)} r={p.number === shown ? 4.5 : 3} className={`rr-big-pt${p.number === shown ? ' rr-cur' : ''}`} />
          {said(i) && <text x={x(i)} y={ht - 6} className="rr-big-ax" textAnchor="middle">{p.label}</text>}
          {said(i) && <text x={x(i)} y={y(p.value) - 9} className="rr-big-vl" textAnchor="middle">{amountOf(p.value, stat)}</text>}
        </g>
      ))}
    </svg>
  )
}

/** Two editions side by side: the headline numbers, then each data set's rows as each edition kept them. */
function Compared({ a, b, onClose }: { a: ReportEditionRead; b: ReportEditionRead; onClose: () => void }) {
  const c = compareEditions(a, b)
  return (
    <div className="rr-compared">
      <header>
        <h2>{c.older} beside {c.newer}</h2>
        <button type="button" className="btn btn-ghost" onClick={onClose}><X aria-hidden className="size-4" /> Stop comparing</button>
      </header>
      {c.stats.length ? (
        <div className="rr-drill-table">
          <table>
            <thead>
              <tr>
                <th scope="col">Number</th>
                <th scope="col" className="rr-num">{c.older}</th>
                <th scope="col" className="rr-num">{c.newer}</th>
                <th scope="col" className="rr-num">Change</th>
              </tr>
            </thead>
            <tbody>
              {c.stats.map((s) => (
                <tr key={s.name}>
                  <td>{s.title}</td>
                  <td className="rr-num">{amountOf(s.older, s.stat)}</td>
                  <td className="rr-num">{amountOf(s.newer, s.stat)}</td>
                  <td className={`rr-num rs-chip rs-${s.change?.tone ?? 'none'}`}>{s.change?.text ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-[13px] text-ink-400">Neither edition has headline numbers.</p>
      )}
      {c.data.map((d) => (
        <Fold key={d.name} title={d.name} summary={<span className="text-ink-300">{d.older?.total ?? 0} rows, then {d.newer?.total ?? 0}</span>}>
          <div className="grid gap-3 md:grid-cols-2">
            <DataSide label={c.older} d={d} side={d.older} />
            <DataSide label={c.newer} d={d} side={d.newer} />
          </div>
        </Fold>
      ))}
    </div>
  )
}

function DataSide({ label, d, side }: { label: string; d: ComparedData; side: ComparedData['older'] }) {
  return (
    <div className="min-w-0">
      <p className="mb-1 text-[12px] text-ink-300">{label}</p>
      {!side ? (
        <p className="text-[12px] text-ink-400">Not read in this edition.</p>
      ) : side.error ? (
        <p className="text-[12px] text-ink-400">{side.error}</p>
      ) : (
        <div>
          <DrawnGrid columns={d.columns} rows={side.rows} label={`${d.name}, ${label}`} />
          {side.total > side.rows.length && <p className="mt-1 text-[12px] text-ink-400">{side.rows.length} of {side.total.toLocaleString('en-US')} rows</p>}
        </div>
      )}
    </div>
  )
}

/** A data set's rows as the report page draws every table of rows: the drawer's own markup, every value in it escaped there. */
function DrawnGrid({ columns, rows, label }: { columns: readonly string[]; rows: readonly (readonly string[])[]; label: string }) {
  const html = useMemo(() => webGrid(columns, rows.map((r) => r.map((v) => textCell(v))), label), [columns, rows, label])
  const drawn = useRef<HTMLDivElement>(null)
  useReportGrids(drawn, html)
  return <div ref={drawn} className="rp text-[12px]" dangerouslySetInnerHTML={{ __html: html }} />
}
