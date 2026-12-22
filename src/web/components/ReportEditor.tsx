// A report's editor, one page: its blocks as an outline on the left, and the
// newest edition on the right as it would read with the changes, drawn by the
// hub's one drawer from the rows that edition kept. A block names a saved
// query and how to show it; the Query page shapes the data (its groups,
// totals, and chart). The outline writes the same Markdown layout an agent
// would (`printLayout`), which the Markdown view shows and takes, so nothing
// the outline can say is out of an agent's reach or the reverse. The report's
// schedule, its people, and its versions sit in tabs beside the layout; each
// change there is one of the report's actions.

import { standing } from '../../shared/editions.ts'
import { ArrowLeft, ChevronDown, Eye, ListFilter, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ReportEditionRead, ReportPage } from '../../shared/api.ts'
import { entityId, REPORT_BLUEPRINT, RESERVED_PREFIX, type ActionView } from '../../shared/model.ts'
import { PERIOD_KINDS, type PeriodKind } from '../../shared/period.ts'
import { buildContent, CHART_TYPES, draftOf, parseLayout, printLayout, STAT_OF, TABLE_ROWS_DEFAULT, TABLE_ROWS_MAX, type ChartType, type DraftBlock, type EditionBlock, type LayoutDraft, type LayoutIssue, type Prose, type StatItem, type StatOf } from '../../shared/report.ts'
import { drawEdition } from '../../shared/report-draw.ts'
import { useColumnWidth, useReportGrids } from '../report-grid.ts'
import { CallError, checkLayout, useActions, useBlueprints, useEntity, useReport, useReportEdition, useReportVersion, useRunAction, useSavedQueries } from '../api.ts'
import { ago } from '../format.ts'
import { editionName, freeName, withoutData } from '../report.ts'
import { navigate, useLeaveGuard } from '../router.ts'
import { useHere } from '../trail.ts'
import { RunDrawer } from './ActionForm.tsx'
import { Grip, useDrag } from './Grip.tsx'
import { HomePicker } from './HomePicker.tsx'
import { PhoneBar } from './PhoneBar.tsx'
import { PAGE_ICON } from '../title.ts'
import { MenuItem, Popover } from './Popover.tsx'
import { MenuButton } from './ReportParts.tsx'
import { ErrorNote, input, Link } from './ui.tsx'
import { readerWords } from '../../shared/readers.ts'

const EMPTY: LayoutDraft = { data: {}, blocks: [] }

/** What each kind of block is called, and the glyph that marks it in the outline. */
const KIND: Record<DraftBlock['kind'], { name: string; glyph: string; data: boolean }> = {
  heading: { name: 'Heading', glyph: 'H', data: false },
  text: { name: 'Text', glyph: '¶', data: false },
  stats: { name: 'Numbers', glyph: '#', data: true },
  chart: { name: 'Chart', glyph: '▮▮', data: true },
  flow: { name: 'Flow', glyph: '⇉', data: true },
  table: { name: 'Table', glyph: '▦', data: true },
  scorecard: { name: 'Scorecard', glyph: '●▲', data: true },
  narrative: { name: 'Written summary', glyph: '✎', data: true },
  rest: { name: 'Summary, continued', glyph: '✎', data: false },
}
/** The blocks a person adds from the outline; a flow and a scorecard are written in the Markdown. */
const ADDED = ['stats', 'chart', 'table', 'narrative', 'heading', 'text'] as const

const OF: Record<StatOf, string> = { count: 'Count of rows', sum: 'Sum', avg: 'Average', min: 'Least', max: 'Most', first: 'First', last: 'Last' }

type Tab = 'layout' | 'schedule' | 'people' | 'versions'
/** What a narrow page shows: the outline, the draft, or the text. */
type View = 'blocks' | 'preview' | 'markdown'

/** The editor's page: a report's, once it is read, or a new one's, from nothing or from a saved query. */
export function ReportEditorPage({ reportKey, from }: { reportKey: string | null; from: string | null }) {
  if (!reportKey) return <Editor page={null} from={from} />
  return <Existing reportKey={reportKey} />
}

function Existing({ reportKey }: { reportKey: string }) {
  const page = useReport(reportKey)
  if (page.error) return <div className="py-6"><ErrorNote error={page.error} /></div>
  if (!page.data) return <p className="py-6 text-sm text-ink-400">Loading…</p>
  if (!page.data.canChange)
    return (
      <div className="py-6 text-[13px] text-ink-300">
        Only its owner, someone who owns its home, or an admin changes this report. <Link to={{ page: 'report', key: reportKey }} className="text-orbit hover:underline">Read it</Link>
      </div>
    )
  return <Editor page={page.data} from={null} />
}

function Editor({ page, from }: { page: ReportPage | null; from: string | null }) {
  const report = page?.report ?? null
  const saved = report ? String(report.fields.layout ?? '') : ''
  const queries = useSavedQueries()
  // The newest edition names each column it read, so a number's form says "Wait (s)", never its id.
  const newestRead = useReportEdition(report?.key ?? '', report ? (standing(page?.editions ?? [])?.number ?? null) : null)
  const columnTitle = (data: string | undefined, column: string) => (data ? newestRead.data?.data[data]?.columns.find((c) => c.id === column)?.title : undefined) ?? column
  const seed = from ? queries.data?.queries.find((q) => q.id === from) : undefined
  const start = useMemo((): LayoutDraft => {
    if (report) return parseLayout(saved).layout ? draftOf(parseLayout(saved).layout!) : EMPTY
    if (!seed) return EMPTY
    const name = freeName(seed.title, [])
    return { data: { [name]: { query: seed.id } }, blocks: [{ kind: 'stats', data: name, items: [] }, { kind: 'table', data: name, limit: TABLE_ROWS_DEFAULT }] }
  }, [report, saved, seed])
  const [draft, setDraft] = useState<LayoutDraft>(start)
  // Each block keeps one id while it moves, so its handle and its form follow it.
  const made = useRef(0)
  const fresh = () => `b${made.current++}`
  const [ids, setIds] = useState<string[]>(() => start.blocks.map(fresh))
  const [seeded, setSeeded] = useState(!from)
  useEffect(() => {
    // A new report from a query is laid out once the query's title is known.
    if (seeded || !seed) return
    setDraft(start)
    setIds(start.blocks.map(fresh))
    setTitle(seed.title)
    setSeeded(true)
  }, [seed, seeded, start])
  const [title, setTitle] = useState(report?.title ?? '')
  const [home, setHome] = useState<string | null>(null)
  const [note, setNote] = useState('')
  // The Markdown holds its own text while it is open, so a layout that does not read yet is not lost.
  const [source, setSource] = useState<string | null>(report && saved && !parseLayout(saved).layout ? saved : null)
  const [issues, setIssues] = useState<LayoutIssue[]>([])
  const [failed, setFailed] = useState<unknown>(null)
  const [tab, setTab] = useState<Tab>('layout')
  const [view, setView] = useState<View>('blocks')
  const [sel, setSel] = useState<string | null>(null)
  const picked = sel ? draft.blocks[ids.indexOf(sel)] : undefined
  const [running, setRunning] = useState<ActionView | null>(null)
  const actions = useActions()
  const blueprints = useBlueprints()
  const dressed = useEntity({ blueprint: REPORT_BLUEPRINT, key: report?.key ?? '' }, !!report)
  const run = useRunAction()
  const writers = (actions.data?.actions ?? []).filter((a) => a.tool && a.inputs.instruction && a.inputs.data)
  const names = Object.keys(draft.data)
  const text = source ?? printLayout(draft)
  // A saved layout reads back in the editor's own words, so either the words saved or the draft they open as is no change.
  const opened = useMemo(() => printLayout(start), [start])
  const changed = report ? text !== saved && text !== opened : text !== printLayout(EMPTY) || !!title.trim()
  const version = Number(report?.fields.version ?? 0)
  useHere(report ? `Edit ${report.title}` : 'New report')
  useLeaveGuard(() => (changed && !run.isPending ? 'Leave without saving the changes to this layout?' : null))
  const offered = (id: string) => (actions.data?.actions ?? []).find((a) => a.id === id && a.canRun && (dressed.data?.actions ?? []).includes(id))

  const set = (next: LayoutDraft, nextIds = ids) => {
    // A written summary needs a writer; the first the hub offers is taken until the person picks another.
    const writes = next.blocks.some((b) => b.kind === 'narrative')
    setDraft(writes && !next.writer && writers[0] ? { ...next, writer: writers[0].id } : next)
    setIds(nextIds)
    setIssues([])
  }
  const blockAt = (id: string, b: DraftBlock) => set({ ...draft, blocks: draft.blocks.map((x, k) => (ids[k] === id ? b : x)) })
  const remove = (id: string) => {
    const at = ids.indexOf(id)
    set({ ...draft, blocks: draft.blocks.filter((_x, k) => k !== at) }, ids.filter((x) => x !== id))
    if (sel === id) setSel(null)
  }
  const moveTo = (id: string, target: string, after: boolean) => {
    const at = ids.indexOf(id)
    const blocks = draft.blocks.filter((_x, k) => k !== at)
    const rest = ids.filter((x) => x !== id)
    const to = rest.indexOf(target) + (after ? 1 : 0)
    blocks.splice(to, 0, draft.blocks[at]!)
    rest.splice(to, 0, id)
    set({ ...draft, blocks }, rest)
  }
  const add = (kind: (typeof ADDED)[number], at: number) => {
    const first = names[0] ?? ''
    const b: DraftBlock = kind === 'heading' ? { kind, level: 2, text: '' } : kind === 'text' ? { kind, text: '' } : kind === 'stats' ? { kind, data: first, items: [] } : kind === 'chart' ? { kind, data: first, y: [] } : kind === 'table' ? { kind, data: first, limit: TABLE_ROWS_DEFAULT } : { kind, data: first ? [first] : [], instruction: '' }
    const id = fresh()
    const blocks = [...draft.blocks]
    const nextIds = [...ids]
    blocks.splice(at, 0, b)
    nextIds.splice(at, 0, id)
    set({ ...draft, blocks }, nextIds)
    setSel(id)
  }
  const openSource = () => setSource(printLayout(draft))
  const closeSource = () => {
    const read = parseLayout(source ?? '')
    if (!read.layout) return setIssues(read.issues)
    const next = draftOf(read.layout)
    setDraft(next)
    setIds(next.blocks.map(fresh))
    setSource(null)
    setIssues([])
  }
  const show = (v: View) => {
    if (v === 'markdown' && source === null) openSource()
    if (v !== 'markdown' && source !== null) closeSource()
    setView(v)
  }

  const save = async () => {
    setFailed(null)
    try {
      const checked = await checkLayout(text)
      if (checked.issues.length) return setIssues(checked.issues)
      if (report) {
        await run.mutateAsync({ id: 'orrery_report_edit', entity: { blueprint: REPORT_BLUEPRINT, key: report.key }, inputs: { layout: text, ...(note.trim() ? { note: note.trim() } : {}) } })
        navigate({ page: 'report', key: report.key })
        return
      }
      const madeRun = await run.mutateAsync({ id: 'orrery_report_new', inputs: { title: title.trim(), home, layout: text } })
      const key = madeRun.link ? decodeURIComponent(new URL(madeRun.link).pathname.split('/').filter(Boolean).at(-1) ?? '') : ''
      navigate(key ? { page: 'report', key } : { page: 'reports' })
    } catch (error) {
      setFailed(error instanceof CallError && error.input === 'layout' ? new Error(`The layout does not read:\n${error.message}`) : error)
    }
  }
  const ready = !!text.trim() && (report ? changed : !!title.trim() && !!home)
  const saveWord = report ? `Save as version ${version + 1}` : 'Make the report'
  const back = report ? { page: 'report' as const, key: report.key } : { page: 'reports' as const }
  const previewing = report ? offered('orrery_report_preview') : undefined
  const live = page?.schedules.find((s) => s.state === 'active')
  const readers = Array.isArray(report?.fields.readers) ? (report.fields.readers as unknown[]).length : 0
  const drag = useDrag('report-blocks', ids, moveTo, (id) => KIND[draft.blocks[ids.indexOf(id)]?.kind ?? 'text'].name)

  const outline = (
    <section className="re-outline" aria-label="Blocks">
      {!report && (
        <div className="re-new">
          <label className="re-fl">
            <span>Title</span>
            <input className={input} value={title} placeholder="Such as Support call queues weekly" onChange={(e) => setTitle(e.target.value)} required />
          </label>
          <div className="re-fl">
            <span id="report-home">Home</span>
            <div aria-labelledby="report-home"><HomePicker value={home} blueprints={(blueprints.data?.blueprints ?? []).filter((b) => !b.id.startsWith(RESERVED_PREFIX))} onChange={setHome} /></div>
            <small>Whoever owns it may change the report, and whoever sees it reads it.</small>
          </div>
        </div>
      )}
      <div className="re-ohead">
        <label className="re-orow">
          <span>Each edition covers</span>
          <select
            className="re-pick"
            value={String(draft.covers ?? '')}
            onChange={(e) => {
              const { covers: _was, ...rest } = draft
              const v = e.target.value
              set(v === '' ? rest : { ...rest, covers: (PERIOD_KINDS as readonly string[]).includes(v) ? (v as PeriodKind) : Number(v) })
            }}
          >
            <option value="">The day it is published</option>
            {typeof draft.covers === 'number' && <option value={draft.covers}>The {draft.covers} days up to it</option>}
            {PERIOD_KINDS.map((k) => <option key={k} value={k}>{k === 'week' ? 'A week, Monday to Sunday' : `A ${k}`}</option>)}
          </select>
        </label>
        <div className="re-orow">
          <span>Data</span>
          <DataMenu draft={draft} names={names} set={set} />
        </div>
        {draft.blocks.some((b) => b.kind === 'narrative') && writers.length > 1 && (
          <label className="re-orow">
            <span>Written by</span>
            <select className="re-pick" value={draft.writer ?? ''} onChange={(e) => set({ ...draft, writer: e.target.value })}>
              {writers.map((w) => <option key={w.id} value={w.id}>{w.title}</option>)}
            </select>
          </label>
        )}
      </div>
      <ol className="re-blocks">
        <Insert at={0} names={names} writers={writers.length > 0 || !!draft.writer} add={add} only={!draft.blocks.length} />
        {draft.blocks.map((b, i) => {
          const id = ids[i]!
          const open = sel === id
          const mark = drag.mark(id)
          return (
            <li key={id} className="re-li">
              <div className={`re-ob re-k-${b.kind}${open ? ' re-on' : ''}${mark ? ` re-drop-${mark}` : ''}`} {...drag.zone(id)}>
                <Grip drag={drag} id={id} name={KIND[b.kind].name} whom="in this layout" />
                <button type="button" className="re-ob-open" aria-expanded={open} onClick={() => setSel(open ? null : id)}>
                  <span className="re-glyph" aria-hidden>{KIND[b.kind].glyph}</span>
                  <span className="re-ob-body">
                    <span className="re-ob-kind">{KIND[b.kind].name}</span>
                    <span className="re-ob-t">{saysOf(b) || <i>Empty</i>}</span>
                    {readsOf(b).length > 0 && <span className="re-ds"><ListFilter aria-hidden />{readsOf(b).map((n) => titleOf(draft, n, queries.data?.queries ?? [])).join(', ')}</span>}
                  </span>
                </button>
              </div>
              {open && (
                <div className="re-form">
                  <BlockForm block={b} names={names} draft={draft} queries={queries.data?.queries ?? []} columnTitle={columnTitle} onChange={(next) => blockAt(id, next)} />
                  <div className="re-form-foot">
                    <button type="button" className="btn btn-ghost" onClick={() => setSel(null)}>Done</button>
                    <button type="button" className="btn btn-danger" onClick={() => remove(id)}><Trash2 aria-hidden className="size-4" /> Remove this block</button>
                  </div>
                </div>
              )}
              <Insert at={i + 1} names={names} writers={writers.length > 0 || !!draft.writer} add={add} />
            </li>
          )
        })}
      </ol>
      <p className="sr-only" aria-live="polite">{drag.said}</p>
      <div className="re-ofoot">
        <AddMenu label="Add a block" names={names} writers={writers.length > 0 || !!draft.writer} add={(k) => add(k, draft.blocks.length)} wide />
        {report && (
          <label className="re-fl">
            <span>Note for this version</span>
            <input className={input} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed and why" />
          </label>
        )}
      </div>
    </section>
  )
  const markdown = (
    <section className="re-outline" aria-label="The layout as text">
      <label className="re-fl re-md">
        <span>The layout as text, as an agent writes it</span>
        <textarea className={`${input} font-mono text-[12px]`} value={source ?? ''} spellCheck={false} onChange={(e) => { setSource(e.target.value); setIssues([]) }} />
      </label>
    </section>
  )
  const problems = (issues.length > 0 || !!failed) && (
    <div className="re-problems">
      {issues.length > 0 && (
        <div role="alert" className="rounded-md border border-red-dim bg-red/5 px-3 py-2 text-[13px] text-red">
          <p className="font-medium">The layout does not read yet:</p>
          <ul className="mt-1 list-disc pl-5">{issues.map((i, k) => <li key={k}>Line {i.line}: {i.message}</li>)}</ul>
        </div>
      )}
      <ErrorNote error={failed} />
    </div>
  )
  const narrow = view !== 'blocks' ? ` re-show-${view}` : ''
  return (
    <div className={`re${narrow}`}>
      <PhoneBar>
        <Link to={back} className="grid size-9 shrink-0 place-items-center rounded-full text-ink-200" aria-label={report ? `Up to ${report.title}` : 'Up to reports'}><Up aria-hidden className="size-5" /></Link>
        <span className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight">{report ? 'Layout' : 'New report'}</span>
        <button type="button" className="btn btn-solid" disabled={!ready || run.isPending} onClick={() => void save()}>Save</button>
      </PhoneBar>
      <header className="re-bar">
        <Link to={back} className="rq"><ArrowLeft aria-hidden className="size-4" /> {report ? 'Report' : 'Reports'}</Link>
        <div className="re-title">
          <b>{report ? report.title : title.trim() || 'New report'}</b>
          <small>{report ? (tab === 'layout' ? `Changing the layout · version ${version} is live` : `Version ${version} is live`) : 'Not made yet'}</small>
        </div>
        <span className="grow" />
        {tab === 'layout' && (
          <div className="re-seg" role="tablist" aria-label="How to change the layout">
            <button type="button" role="tab" aria-selected={source === null} onClick={() => show('blocks')}>Build</button>
            <button type="button" role="tab" aria-selected={source !== null} onClick={() => show('markdown')}>Markdown</button>
          </div>
        )}
        {previewing && (
          <button type="button" className="btn btn-ghost re-live" disabled={changed} title={changed ? 'Save first: a preview reads the saved layout' : 'Read the newest data and draw an edition sent to nobody'} onClick={() => setRunning(previewing)}>
            <Eye aria-hidden className="size-4" /> Preview with live data
          </button>
        )}
        <button type="button" className="btn btn-solid" disabled={!ready || run.isPending} onClick={() => void save()}>{saveWord}</button>
      </header>
      {tab === 'layout' && (
        <div className="re-pseg re-seg" role="tablist" aria-label="Show">
          <button type="button" role="tab" aria-selected={view === 'blocks'} onClick={() => show('blocks')}>Blocks</button>
          <button type="button" role="tab" aria-selected={view === 'preview'} onClick={() => show('preview')}>Preview</button>
          <button type="button" role="tab" aria-selected={view === 'markdown'} onClick={() => show('markdown')}>Markdown</button>
        </div>
      )}
      {report && (
        <nav className="re-tabs" role="tablist" aria-label="The report's settings">
          <button type="button" role="tab" aria-selected={tab === 'layout'} onClick={() => setTab('layout')}>Layout</button>
          <button type="button" role="tab" aria-selected={tab === 'schedule'} onClick={() => setTab('schedule')}>Schedule <small>{live ? live.when : page?.schedules.length ? 'paused' : 'none'}</small></button>
          <button type="button" role="tab" aria-selected={tab === 'people'} onClick={() => setTab('people')}>People <small>{readers === 1 ? 'one reader' : `${readers} readers`}</small></button>
          <button type="button" role="tab" aria-selected={tab === 'versions'} onClick={() => setTab('versions')}>Versions <small>{page?.versions.length ?? 0}</small></button>
        </nav>
      )}
      {tab === 'layout' ? (
        <>
          {problems}
          <div className="re-grid">
            {source !== null ? markdown : outline}
            <Draft reportKey={report?.key ?? null} page={page} draft={draft} source={source} selected={sel ? ids.indexOf(sel) : null} tab={picked ? [KIND[picked.kind].name, ...readsOf(picked).map((n) => titleOf(draft, n, queries.data?.queries ?? []))].join(' · ') : null} />
          </div>
        </>
      ) : tab === 'schedule' && page ? (
        <ScheduleTab page={page} publish={offered('orrery_report_publish')} run={setRunning} />
      ) : tab === 'people' && page ? (
        <PeopleTab page={page} recipients={offered('orrery_report_recipients')} readers={offered('orrery_report_readers')} hand={offered('orrery_report_hand')} move={offered('orrery_report_move')} run={setRunning} />
      ) : page ? (
        <VersionsTab page={page} />
      ) : null}
      {running && <RunDrawer action={running} entity={dressed.data ?? null} onClose={() => setRunning(null)} />}
    </div>
  )
}

const Up = PAGE_ICON.report

/** A block said in a line: its title or its words, or the numbers it shows. */
function saysOf(b: DraftBlock): string {
  const cut = (s: string) => (s.length > 96 ? `${s.slice(0, 96)}…` : s)
  switch (b.kind) {
    case 'heading':
      return b.text
    case 'text':
      return cut(b.text.replace(/\s+/g, ' '))
    case 'stats': {
      const items = b.items.map((i) => i.title ?? i.name)
      return b.title ?? (items.length ? `${items.slice(0, 3).join(', ')}${items.length > 3 ? `, and ${items.length - 3} more` : ''}` : 'The totals its query adds up')
    }
    case 'narrative':
      return b.title ?? cut(b.instruction.replace(/\s+/g, ' '))
    case 'rest':
      return b.title ?? 'The rest of the summary above'
    default:
      return b.title ?? ''
  }
}

/** The data sets a block reads. */
function readsOf(b: DraftBlock): string[] {
  if (b.kind === 'narrative') return b.data
  if (b.kind === 'flow') return [...new Set(b.links.map((l) => l.data))]
  if (b.kind === 'stats') return [...new Set([...(b.data ? [b.data] : []), ...b.items.flatMap((i) => (i.data ? [i.data] : []))])]
  if ('data' in b && typeof b.data === 'string') return [b.data]
  return []
}

/** A data set by the title of the saved query it reads, else its name. */
function titleOf(draft: LayoutDraft, name: string, queries: readonly { id: string; title: string }[]): string {
  const def = draft.data[name]
  if (!def) return name
  return 'query' in def ? (queries.find((q) => q.id === def.query)?.title ?? name) : `Tool ${def.tool}`
}

/** The "+" between two blocks, which adds one there. */
function Insert({ at, names, writers, add, only = false }: { at: number; names: readonly string[]; writers: boolean; add: (kind: (typeof ADDED)[number], at: number) => void; only?: boolean }) {
  if (only) return null
  return (
    <div className="re-ins">
      <AddMenu label={`Add a block at ${at + 1}`} names={names} writers={writers} add={(k) => add(k, at)} />
    </div>
  )
}

/** The kinds of block a person adds, each off until what it needs is there. */
function AddMenu({ label, names, writers, add, wide = false }: { label: string; names: readonly string[]; writers: boolean; add: (kind: (typeof ADDED)[number]) => void; wide?: boolean }) {
  return (
    <MenuButton label={label} className={wide ? 'btn btn-ghost re-add' : 're-ins-btn'} width={240} items={(close) => (
      <>
        {ADDED.map((kind) => {
          const off = (KIND[kind].data && !names.length) || (kind === 'narrative' && !writers)
          return (
            <MenuItem key={kind} disabled={off} title={off ? (kind === 'narrative' && names.length ? 'This hub has no writer tool yet: an admin defines one' : 'Add data first') : undefined} onClick={() => { add(kind); close() }}>
              <span className="re-glyph re-glyph-sm" aria-hidden>{KIND[kind].glyph}</span> {KIND[kind].name}
            </MenuItem>
          )
        })}
      </>
    )}>
      <Plus aria-hidden className="size-4" />{wide ? ' Add a block' : null}
    </MenuButton>
  )
}

/** The data sets the report reads: each with its query, and a saved query to add. */
function DataMenu({ draft, names, set }: { draft: LayoutDraft; names: string[]; set: (d: LayoutDraft) => void }) {
  const queries = useSavedQueries()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const list = queries.data?.queries ?? []
  return (
    <>
      <button type="button" className="re-pick" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        {names.length === 0 ? 'None yet' : names.length === 1 ? 'One saved query' : `${names.length} saved queries`}
        <ChevronDown aria-hidden className="size-4" />
      </button>
      {anchor && (
        <Popover anchor={anchor} width={360} label="Data" onClose={() => setAnchor(null)} className="p-3">
          <ul className="re-data">
            {names.map((name) => {
              const def = draft.data[name]!
              return (
                <li key={name}>
                  <span className="re-data-t">
                    <b>{titleOf(draft, name, list)}</b>
                    <small className="font-mono">{name}</small>
                  </span>
                  {'query' in def && <Link to={{ page: 'query', id: def.query }} className="re-data-a">Open</Link>}
                  <button type="button" className="re-data-x" aria-label={`Remove ${name}, and every block that reads only it`} title="Remove it, and every block that reads only it" onClick={() => set(withoutData(draft, name))}><X aria-hidden className="size-4" /></button>
                </li>
              )
            })}
          </ul>
          <label className="re-fl mt-3">
            <span>Add a saved query</span>
            <select className={input} value="" onChange={(e) => { const q = list.find((x) => x.id === e.target.value); if (q) set({ ...draft, data: { ...draft.data, [freeName(q.title, names)]: { query: q.id } } }) }}>
              <option value="">Pick one…</option>
              {list.map((q) => <option key={q.id} value={q.id}>{q.title}</option>)}
            </select>
          </label>
          <p className="mt-2 text-[12px] text-ink-400">A report reads each query as its owner sees it. <Link to={{ page: 'query', id: null }} className="text-orbit hover:underline">Make a query</Link> when the data you want is not here.</p>
        </Popover>
      )}
    </>
  )
}

/** The data set a block reads, as a card of its query, picked from the ones the report names by its query's title. */
function DataPick({ value, names, draft, queries, onChange }: { value: string; names: readonly string[]; draft: LayoutDraft; queries: readonly { id: string; title: string }[]; onChange: (v: string) => void }) {
  const def = draft.data[value]
  return (
    <div className="re-fl">
      <span>Data</span>
      <MenuButton label="Pick the data it reads" className="re-dcard" width={300} items={(close) => names.map((n) => (
        <MenuItem key={n} check="radio" active={n === value} onClick={() => { onChange(n); close() }}>{titleOf(draft, n, queries)}</MenuItem>
      ))}>
        <ListFilter aria-hidden className="size-4 shrink-0 text-ink-400" />
        <span className="re-dcard-t">
          <b>{names.includes(value) ? titleOf(draft, value, queries) : value || 'Pick one'}</b>
          <small>{!def ? 'Not one the report reads' : 'query' in def ? 'Saved query' : 'Tool'}</small>
        </span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-ink-400" />
      </MenuButton>
    </div>
  )
}

function Titled({ value, onChange }: { value: string | undefined; onChange: (v: string | undefined) => void }) {
  return (
    <label className="re-fl">
      <span>Title</span>
      <input className={input} value={value ?? ''} placeholder="None" onChange={(e) => onChange(e.target.value.trim() ? e.target.value : undefined)} />
    </label>
  )
}

/** A block without its title when the title is empty: a layout never keeps an empty one. */
function retitled<B extends { title?: string }>(b: B, title: string | undefined): B {
  const { title: _old, ...rest } = b
  return (title === undefined ? rest : { ...rest, title }) as B
}

function BlockForm({ block: b, names, draft, queries, columnTitle, onChange }: { block: DraftBlock; names: readonly string[]; draft: LayoutDraft; queries: readonly { id: string; title: string }[]; /** A column of a data set by the title the newest edition read it with, else its id. */ columnTitle: (data: string | undefined, column: string) => string; onChange: (b: DraftBlock) => void }) {
  const pick = (value: string, change: (v: string) => void) => <DataPick value={value} names={names} draft={draft} queries={queries} onChange={change} />
  if (b.kind === 'heading')
    return (
      <div className="re-two">
        <label className="re-fl">
          <span>Size</span>
          <select className={input} value={b.level} onChange={(e) => onChange({ ...b, level: Number(e.target.value) as 1 | 2 | 3 })}>
            <option value={1}>Large</option>
            <option value={2}>Medium</option>
            <option value={3}>Small</option>
          </select>
        </label>
        <label className="re-fl">
          <span>Heading</span>
          <input className={input} value={b.text} onChange={(e) => onChange({ ...b, text: e.target.value })} />
        </label>
      </div>
    )
  if (b.kind === 'text')
    return (
      <label className="re-fl">
        <span>Text</span>
        <textarea className={`${input} min-h-24`} value={b.text} onChange={(e) => onChange({ ...b, text: e.target.value })} />
      </label>
    )
  if (b.kind === 'narrative')
    return (
      <>
        <fieldset className="re-fl">
          <legend>Written from</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {names.map((n) => (
              <label key={n} className="flex items-center gap-1.5 text-ink-100">
                <input type="checkbox" checked={b.data.includes(n)} onChange={(e) => onChange({ ...b, data: e.target.checked ? [...b.data, n] : b.data.filter((d) => d !== n) })} />
                {titleOf(draft, n, queries)}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="re-fl">
          <span>What it should say</span>
          <textarea className={`${input} min-h-24`} value={b.instruction} placeholder="In three sentences, say how the week went. Name what got worse." onChange={(e) => onChange({ ...b, instruction: e.target.value })} />
          <small>It may ask for headings, bullets, a table, or links. Numbers in the blocks around it come from the data, never from the writer.</small>
        </label>
        <Titled value={b.title} onChange={(t) => onChange(retitled(b, t))} />
      </>
    )
  if (b.kind === 'rest')
    return (
      <>
        <p className="re-hint">The written summary above stands as its first paragraph alone. The rest of it is drawn here.</p>
        <Titled value={b.title} onChange={(t) => onChange(retitled(b, t))} />
      </>
    )
  if (b.kind === 'stats') return <StatsForm block={b} pick={pick} columnTitle={columnTitle} onChange={onChange} />
  if (b.kind === 'flow') {
    const sets = [...new Set(b.links.map((l) => l.data))]
    return (
      <>
        <Titled value={b.title} onChange={(t) => onChange(retitled(b, t))} />
        <p className="re-hint">Draws {b.links.length === 1 ? 'one list of links' : `${b.links.length} lists of links`} from {sets.map((s) => titleOf(draft, s, queries)).join(', ')}. Its links are set in the Markdown.</p>
      </>
    )
  }
  if (b.kind === 'chart') {
    const typed = (type: string): DraftBlock => {
      const { type: _old, ...rest } = b
      return type ? { ...rest, type: type as ChartType } : rest
    }
    return (
      <>
        {pick(b.data, (data) => onChange({ ...b, data }))}
        <div className="re-two">
          <label className="re-fl">
            <span>Drawn as</span>
            <select className={input} value={b.type ?? ''} onChange={(e) => onChange(typed(e.target.value))}>
              <option value="">As its query shows it</option>
              {CHART_TYPES.map((t) => <option key={t} value={t}>{t === 'trend' ? 'A line over the rows' : t === 'bars' ? 'Bars, one a row' : 'Bars beside the last edition'}</option>)}
            </select>
          </label>
          <Titled value={b.title} onChange={(t) => onChange(retitled(b, t))} />
        </div>
        <p className="re-hint">{b.x || b.y.length ? `Draws ${b.y.join(', ') || 'its first number'} by ${b.x ?? 'its first column'}, set in the Markdown.` : 'Draws what its query groups and adds up. Shape it on the Query page.'}</p>
      </>
    )
  }
  const judged = Object.keys(b.health ?? {})
  return (
    <>
      {pick(b.data, (data) => onChange({ ...b, data }))}
      <div className="re-two">
        <Titled value={b.title} onChange={(t) => onChange(retitled(b, t))} />
        <label className="re-fl">
          <span>Rows shown</span>
          <input type="number" min={1} max={TABLE_ROWS_MAX} className={input} value={b.limit} onChange={(e) => onChange({ ...b, limit: Math.min(TABLE_ROWS_MAX, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} />
        </label>
      </div>
      <p className="re-hint">{b.kind === 'scorecard' ? `One row a thing, named by ${b.label ?? 'its first column'}${b.trend ? `, with ${b.trend.columns.length} trend bars` : ''}. ` : ''}{judged.length ? `Marks ${judged.join(', ')} as on track, to watch, or off track.` : 'Marks no column yet: set good and bad for a column under health, in the Markdown.'}</p>
    </>
  )
}

const BETTER: Record<'' | 'up' | 'down', string> = { '': 'No direction', up: '↑ Higher is better', down: '↓ Lower is better' }

/** A numbers block: its data, and each number it shows, opened one at a time to change. */
function StatsForm({ block: b, pick, columnTitle, onChange }: { block: Extract<DraftBlock, { kind: 'stats' }>; pick: (value: string, change: (v: string) => void) => ReactNode; columnTitle: (data: string | undefined, column: string) => string; onChange: (b: DraftBlock) => void }) {
  const [open, setOpen] = useState<number | null>(null)
  const item = (k: number, next: StatItem) => onChange({ ...b, items: b.items.map((x, j) => (j === k ? next : x)) })
  const without = <K extends keyof StatItem>(i: StatItem, key: K, value: StatItem[K] | undefined): StatItem => {
    const { [key]: _old, ...rest } = i
    return (value === undefined || value === '' ? rest : { ...rest, [key]: value }) as StatItem
  }
  return (
    <>
      {b.data !== undefined && pick(b.data, (data) => onChange({ ...b, data }))}
      <div className="re-fl">
        <span>Numbers</span>
        {b.items.length ? (
          <ol className="re-items">
            {b.items.map((i, k) => (
              <li key={i.name}>
                <button type="button" className="re-item" aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>
                  <span className="re-ix">{k + 1}</span>
                  <span className="re-it-t">{i.title ?? i.name}</span>
                  <span className="re-it-of">{OF[i.of]}{i.of !== 'count' && i.column ? <> of <b>{columnTitle(b.data, i.column)}</b></> : null}</span>
                  <span className="re-bet">{BETTER[i.better ?? '']}</span>
                </button>
                {open === k && (
                  <div className="re-item-form">
                    <label className="re-fl"><span>Title</span><input className={input} value={i.title ?? ''} placeholder={i.name} onChange={(e) => item(k, without(i, 'title', e.target.value || undefined))} /></label>
                    <div className="re-two">
                      <label className="re-fl">
                        <span>How</span>
                        <select className={input} value={i.of} onChange={(e) => item(k, { ...i, of: e.target.value as StatOf })}>
                          {STAT_OF.map((o) => <option key={o} value={o}>{OF[o]}</option>)}
                        </select>
                      </label>
                      <label className="re-fl"><span>Of the column</span><input className={input} value={i.column ?? ''} disabled={i.of === 'count'} placeholder={i.of === 'count' ? 'Every row' : 'Its id'} onChange={(e) => item(k, without(i, 'column', e.target.value.trim() || undefined))} /></label>
                    </div>
                    <div className="re-two">
                      <label className="re-fl">
                        <span>Better when</span>
                        <select className={input} value={i.better ?? ''} onChange={(e) => item(k, without(i, 'better', (e.target.value || undefined) as StatItem['better']))}>
                          <option value="">No direction</option>
                          <option value="up">Higher</option>
                          <option value="down">Lower</option>
                        </select>
                      </label>
                      <label className="re-fl"><span>Unit</span><input className={input} value={i.unit ?? ''} placeholder="None" onChange={(e) => item(k, without(i, 'unit', e.target.value || undefined))} /></label>
                    </div>
                    <button type="button" className="btn btn-danger justify-self-start" onClick={() => { onChange({ ...b, items: b.items.filter((_x, j) => j !== k) }); setOpen(null) }}><Trash2 aria-hidden className="size-4" /> Remove this number</button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <small>Shows the totals its query adds up, or how many rows it holds, until you add a number.</small>
        )}
        <button type="button" className="re-add-item" onClick={() => { onChange({ ...b, items: [...b.items, { name: freeName(`number ${b.items.length + 1}`, b.items.map((x) => x.name)), title: `Number ${b.items.length + 1}`, of: 'count' }] }); setOpen(b.items.length) }}>
          <Plus aria-hidden className="size-4" /> Add a number
        </button>
      </div>
    </>
  )
}

/**
 * The newest edition as it would read with the changes: the draft built over
 * the rows that edition kept, its written summaries as they were written then.
 * A data set it did not read stands empty until the report is previewed live.
 */
function Draft({ reportKey, page, draft, source, selected, tab }: { reportKey: string | null; page: ReportPage | null; draft: LayoutDraft; source: string | null; selected: number | null; /** The picked block in a few words, worn as its tab. */ tab: string | null }) {
  const newest = page?.editions.find((e) => !e.replaced)?.number ?? page?.editions[0]?.number ?? null
  const read = useReportEdition(reportKey ?? '', reportKey ? newest : null)
  const layout = useMemo(() => parseLayout(source ?? printLayout(draft)).layout, [draft, source])
  const kept = useRef<string>('')
  const drawn = useRef<HTMLDivElement>(null)
  const width = useColumnWidth(drawn)
  const html = useMemo(() => {
    if (!layout) return kept.current
    const content = drafted(layout, read.data ?? null, page?.report.title ?? 'New report')
    kept.current = drawEdition(content, 'web', undefined, undefined, false, width)
    return kept.current
  }, [layout, read.data, page, width])
  useReportGrids(drawn, html)
  useEffect(() => {
    const root = drawn.current
    if (!root) return
    root.querySelectorAll('.re-sel').forEach((n) => n.classList.remove('re-sel'))
    if (selected === null || selected < 0) return
    const at = root.querySelector<HTMLElement>(`section[data-block="${selected}"], [data-block="${selected}"]`)
    if (!at) return
    at.classList.add('re-sel')
    if (tab) at.dataset.tab = tab
    at.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selected, html, tab])
  const name = read.data ? editionName({ number: read.data.content.number, ...(read.data.content.period ? { period: read.data.content.period, revision: read.data.content.revision ?? 1 } : {}) }) : null
  return (
    <section className="re-pv" aria-label="The edition with your changes">
      <div className="re-pv-head">
        <span><Eye aria-hidden className="size-4" />{name ? `${name} as it would read with your changes` : 'How it will read, before its first edition'}</span>
        <span className="grow" />
        {!layout && html && <span className="re-pv-stale">Shows the last layout that read</span>}
        <span className="re-pv-tag">Draft</span>
      </div>
      <div className="re-pv-doc">
        {!draft.blocks.length && !source ? <p className="text-[13px] text-ink-400">Add a block to see it here.</p> : <div ref={drawn} dangerouslySetInnerHTML={{ __html: html }} />}
      </div>
    </section>
  )
}

/** The draft's blocks over what an edition kept: its rows, its numbers before, and its written summaries in order. */
function drafted(layout: NonNullable<ReturnType<typeof parseLayout>['layout']>, read: ReportEditionRead | null, title: string) {
  const content = read?.content
  const written = proseOf(content?.blocks ?? [])
  const prose: Prose = new Map()
  let n = 0
  layout.blocks.forEach((b, i) => {
    if (b.kind !== 'narrative') return
    const text = written[n++]
    prose.set(i, text ? { text } : { gap: 'written as it is published' })
  })
  const before = content ? { headline: Object.fromEntries(content.blocks.flatMap((b) => (b.kind === 'stats' ? b.items.map((s) => [s.name, s.was ?? null]) : []))), data: {} } : null
  const data = Object.fromEntries(Object.keys(layout.data).map((name) => [name, read?.data[name] ?? { columns: [], rows: [], total: 0, truncated: false, error: 'read when it is published or previewed live' }]))
  return buildContent(layout, data, prose, before, {
    title,
    number: content?.number ?? 0,
    publishedAt: content?.publishedAt ?? new Date().toISOString(),
    ...(content?.home ? { home: content.home } : {}),
    ...(content?.zone ? { zone: content.zone } : {}),
    ...(content?.period ? { period: content.period, revision: content.revision ?? 1 } : {}),
  })
}

/** Each written summary an edition holds, whole: a lead and the rest that goes on from it are one. */
function proseOf(blocks: readonly EditionBlock[]): string[] {
  const out: string[] = []
  let lead = false
  for (const b of blocks) {
    if (b.kind !== 'narrative') continue
    if (lead) {
      out[out.length - 1] = `${out.at(-1)}\n\n${b.text ?? ''}`.trim()
      lead = false
      continue
    }
    out.push(b.text ?? '')
    lead = !!b.lead
  }
  return out
}

/** When the report publishes, each schedule with what comes next, and a way to publish on a schedule. */
function ScheduleTab({ page, publish, run }: { page: ReportPage; publish: ActionView | undefined; run: (a: ActionView) => void }) {
  return (
    <section className="re-panel" aria-label="Schedule">
      <h2>When it publishes</h2>
      {page.schedules.length ? (
        <ul className="re-rows">
          {page.schedules.map((s) => (
            <li key={s.id}>
              <span className="re-row-t"><b>{s.when}</b><small>{s.state === 'active' ? (s.nextAt ? `Next ${ago(s.nextAt)}` : 'Active') : s.state === 'paused' ? 'Paused' : 'Waiting for approval'} · kept by {s.owner}</small></span>
              <Link to={{ page: 'action-schedules', id: s.id }} className="btn btn-ghost">Open the schedule</Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="re-hint">Nothing publishes it on a schedule yet: it publishes when someone runs Publish.</p>
      )}
      {publish && (
        <div>
          <button type="button" className="btn btn-ghost" onClick={() => run(publish)}>Publish on a schedule…</button>
          <p className="re-hint mt-2">Opens Publish: pick <b>Run later…</b> there to set when it repeats.</p>
        </div>
      )}
    </section>
  )
}

/** Who owns it, who it is sent to, and who may read it without seeing its home. */
function PeopleTab({ page, recipients, readers, hand, move, run }: { page: ReportPage; recipients: ActionView | undefined; readers: ActionView | undefined; hand: ActionView | undefined; move: ActionView | undefined; run: (a: ActionView) => void }) {
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
  const sent = list(page.report.fields.recipients)
  const named = list(page.report.fields.readers)
  const home = Object.entries(page.report.relations).find(([name]) => name.startsWith('home_'))?.[1]?.[0]
  const blueprints = useBlueprints()
  const moving = useRunAction()
  const moveTo = (to: string | null) => {
    if (to && to !== (home ? entityId(home) : null)) moving.mutate({ id: 'orrery_report_move', entity: { blueprint: REPORT_BLUEPRINT, key: page.report.key }, inputs: { home: to } })
  }
  return (
    <section className="re-panel" aria-label="People">
      <h2>Owner and home</h2>
      <ul className="re-rows">
        <li>
          <span className="re-row-t"><b>{String(page.report.fields.owner ?? 'Nobody')}</b><small>Owns it: changes and publishes it, with whoever owns its home</small></span>
          {hand && <button type="button" className="btn btn-ghost" onClick={() => run(hand)}>Hand it over…</button>}
        </li>
        {home && (
          <li>
            <span className="re-row-t"><b><Link to={{ page: 'entity', blueprint: home.blueprint, key: home.key }} className="hover:underline">{home.title ?? home.key}</Link></b><small>Its home: whoever sees it reads the report</small></span>
            {move && <HomePicker value={entityId(home)} kept blueprints={(blueprints.data?.blueprints ?? []).filter((b) => !b.id.startsWith(RESERVED_PREFIX))} onChange={moveTo} />}
          </li>
        )}
      </ul>
      {moving.error ? <ErrorNote error={moving.error} /> : null}
      <h2>Sent to <small>{sent.length}</small></h2>
      {sent.length ? <ul className="re-chips">{sent.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="re-hint">Nobody: each edition waits on its page.</p>}
      {recipients && <button type="button" className="btn btn-ghost" onClick={() => run(recipients)}>Change who it is sent to…</button>}
      <h2>Readers <small>{named.length}</small></h2>
      <p className="re-hint">Who reads its editions without seeing its home: people, everyone who signs in, an audience, or someone its home names, such as its lead.</p>
      {named.length ? <ul className="re-chips">{named.map((p) => <li key={p}>{readerWords(p)}</li>)}</ul> : null}
      {readers && <button type="button" className="btn btn-ghost" onClick={() => run(readers)}>Change who may read it…</button>}
    </section>
  )
}

/** Every version of the layout, newest first: each one's note, and a way to put an older one back. */
function VersionsTab({ page }: { page: ReportPage }) {
  const key = page.report.key
  const current = Number(page.report.fields.version ?? 0)
  const [open, setOpen] = useState<number | null>(null)
  const layout = useReportVersion(key, open)
  const run = useRunAction()
  return (
    <section className="re-panel" aria-label="Versions">
      <h2>Versions of the layout</h2>
      <ol className="re-rows">
        {page.versions.map((v) => (
          <li key={v.version} className="re-ver">
            <button type="button" className="re-row-t text-left" aria-expanded={open === v.version} onClick={() => setOpen(open === v.version ? null : v.version)}>
              <b>Version {v.version}{v.version === current ? ' · live' : ''}</b>
              <small>{v.note ?? (v.restoredFrom ? `Put back version ${v.restoredFrom}` : 'No note')} · {v.by} · {ago(v.at)}</small>
            </button>
            {page.canChange && v.version !== current && (
              <button type="button" className="btn btn-ghost" disabled={run.isPending} onClick={() => run.mutate({ id: 'orrery_report_restore', entity: { blueprint: REPORT_BLUEPRINT, key }, inputs: { version: v.version } })}>Put it back</button>
            )}
            {open === v.version && (layout.data ? <pre className="re-ver-text">{layout.data.layout}</pre> : <p className="text-[12px] text-ink-400">Loading…</p>)}
          </li>
        ))}
      </ol>
      {run.error ? <ErrorNote error={run.error} /> : null}
    </section>
  )
}
