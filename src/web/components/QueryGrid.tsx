// The answer's grid: the suite's query grid (ORC-5013), handed the answer as
// the page shapes it. What is Orrery's own is here: where a row's page is, how
// a title is followed, what a row shows opened in place, and the status lamp
// zen mode hides. Everything the grid does with a view is the package's.

import { QueryGrid as Grid, type QueryAnswer, type QueryAnswerGroup, type QueryRow as GridRow } from '@orchard-suite/ui'
import type { ReactNode } from 'react'
import { RUNS_SOURCE, type QueryColumn, type QueryResult, type QueryRow, type QueryView } from '../../shared/api.ts'
import { cells, groupId, keyOf, type AnswerGroup, type ColumnKind, type Shaped } from '../../shared/answer.ts'
import { STATUS_LEVELS, datasetOf, type FieldFormat, type StatusLevel } from '../../shared/model.ts'
import { href, type Route } from '../../shared/routes.ts'
import { useBlueprints, useEntity } from '../api.ts'
import { when } from '../format.ts'
import { cellText } from '../query.ts'
import { onLinkClick } from '../router.ts'
import { Lamp, Link } from './ui.tsx'

const LEVELS: ReadonlySet<string> = new Set(STATUS_LEVELS)

export interface GridProps {
  /** What it draws: the page's own shaped answer (`answerOf`), or the hub's. */
  answer: QueryAnswer
  view: QueryView | undefined
  hues: ReadonlyMap<string, string>
  /** What each blueprint fills a column with, in words, when the query reads several. */
  fromWords: (column: QueryColumn) => string | undefined
  onView: (view: QueryView | undefined) => void
  /** Opens the fields beside the grid at one column, to narrow by it, where the page has them. */
  onNarrow?: (column: string) => void
  /** Column changes, when the reader may change the query. */
  onRemove?: (column: string) => void
  onMove?: (column: string, by: -1 | 1) => void
  onEditColumn?: (column: string) => void
}

/** The page's shaped answer as the grid reads one from the hub: each column with what it holds, and each innermost group naming its rows by where they stand. */
export function answerOf(result: QueryResult, shaped: Shaped, kinds: readonly ColumnKind[], formats: readonly (FieldFormat | undefined)[]): QueryAnswer {
  const at = new Map(shaped.rows.map((r, i) => [r, i]))
  const group = (g: AnswerGroup): QueryAnswerGroup => ({ column: g.column, value: g.value, count: g.count, totals: g.totals, ...(g.groups ? { groups: g.groups.map(group) } : { rows: g.rows.flatMap((r) => at.get(r) ?? []) }) })
  return {
    counts: result.counts,
    columns: result.columns.map((c, i) => ({ ...c, ...(kinds[i] ? { kind: kinds[i] } : {}), ...(formats[i] ? { format: formats[i] } : {}) })),
    kept: shaped.rows.length,
    rows: shaped.rows,
    ...(shaped.groups ? { groups: shaped.groups.map(group) } : {}),
    totals: shaped.totals,
  }
}

/**
 * The hub's answer with the page's own rows under it: the hub's groups and
 * totals, which count every match, each innermost group naming the rows the
 * page read of it, which are more than the hub sends beside its groups.
 */
export function withRows(whole: QueryAnswer, own: QueryAnswer): QueryAnswer {
  const at = new Map<string, number[]>()
  const note = (list: readonly QueryAnswerGroup[], path: readonly (string | null)[]): void => {
    for (const g of list) {
      const here = [...path, keyOf(g.value)]
      if (g.groups) note(g.groups, here)
      else at.set(groupId(here), g.rows ?? [])
    }
  }
  note(own.groups ?? [], [])
  const under = (g: QueryAnswerGroup, path: readonly (string | null)[]): QueryAnswerGroup => {
    const here = [...path, keyOf(g.value)]
    return g.groups ? { ...g, groups: g.groups.map((inner) => under(inner, here)) } : { ...g, rows: at.get(groupId(here)) ?? [] }
  }
  return { ...whole, rows: own.rows, ...(whole.groups ? { groups: whole.groups.map((g) => under(g, [])) } : {}) }
}

/** A row's page: a run's, or an entity's. A dataset's row has none. */
function routeOf(row: Pick<QueryRow, 'blueprint' | 'key'>): Route | null {
  if (datasetOf(row.blueprint) !== null) return null
  return row.blueprint === RUNS_SOURCE ? { page: 'action-run', id: row.key } : { page: 'entity', blueprint: row.blueprint, key: row.key }
}

export function QueryGrid({ answer, view, hues, fromWords, onView, onNarrow, onRemove, onMove, onEditColumn }: GridProps) {
  return (
    <Grid
      answer={answer}
      view={view}
      onView={onView}
      className="max-md:h-[70dvh] max-md:flex-none"
      hues={Object.fromEntries(hues)}
      fromWords={fromWords}
      rowHref={(row) => {
        const route = routeOf(row)
        return route ? href(route) : undefined
      }}
      onOpenRow={(_row, event) => onLinkClick(event)}
      renderDetail={(row, room) => <Detail row={row} room={room} columns={answer.columns} />}
      renderCell={(value, _row, column, fallback) => (column.id === '$status' && typeof value === 'string' && LEVELS.has(value) ? <StatusCell level={value as StatusLevel} /> : fallback())}
      {...(onNarrow ? { onNarrow } : {})}
      {...(onRemove ? { onRemove } : {})}
      {...(onMove ? { onMove } : {})}
      {...(onEditColumn ? { onEditColumn } : {})}
    />
  )
}

/** A status with its lamp, which zen mode leaves out. */
function StatusCell({ level }: { level: StatusLevel }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Lamp level={level} calm /> {level}
    </span>
  )
}

/** A row opened in place: everything its entity holds that the reader may see, and where to go from it. */
function Detail({ row, room, columns }: { row: GridRow; room: number; columns: QueryAnswer['columns'] }) {
  if (row.blueprint === RUNS_SOURCE)
    return (
      <p className="text-[13px] text-ink-300">
        A run of an action. <Link to={{ page: 'action-run', id: row.key }}>Open its page</Link> for its log, its steps, and what it ended with.
      </p>
    )
  // A dataset's row has no page: opened, it says each of its values whole, which its cells may cut short.
  if (datasetOf(row.blueprint) !== null) return <Values rows={columns.map((c, i) => ({ name: c.title, text: c.kind === 'datetime' && typeof row.values[i] === 'string' ? when(row.values[i] as string) : cellText(row.values[i]) }))} room={room} />
  return <EntityDetail blueprint={row.blueprint} entityKey={row.key} room={room} />
}

function EntityDetail({ blueprint, entityKey, room }: { blueprint: string; entityKey: string; room: number }) {
  const entity = useEntity({ blueprint, key: entityKey })
  const bp = useBlueprints().data?.blueprints.find((b) => b.id === blueprint)
  if (entity.isError) return <p className="text-[13px] text-ink-400">It could not be read.</p>
  if (!entity.data) return <p className="text-[13px] text-ink-400">Reading it…</p>
  const e = entity.data
  const fields = Object.entries(e.fields).filter(([name, v]) => name !== 'title' && name !== 'icon' && cells(v).length > 0)
  const relations = Object.entries(e.relations).filter(([, list]) => list.length > 0)
  const rows: { name: string; text: ReactNode }[] = [
    { name: 'Key', text: <span className="font-mono text-[12px] break-all">{e.key}</span> },
    ...relations.map(([name, list]) => ({ name: bp?.relations[name]?.title ?? name, text: list.map((r) => r.title ?? r.key).join(', ') })),
    ...fields.map(([name, v]) => ({ name: bp?.fields[name]?.title ?? name, text: <span className="break-words">{bp?.fields[name]?.type === 'datetime' && typeof v === 'string' ? when(v) : cellText(v)}</span> })),
  ]
  return (
    <div className="space-y-3">
      <Values rows={rows} room={room} />
      <div className="flex flex-wrap gap-2">
        <Link to={{ page: 'entity', blueprint, key: entityKey }} className="btn btn-ghost">
          Open its page
        </Link>
        <button type="button" className="btn btn-ghost" onClick={() => void navigator.clipboard?.writeText(JSON.stringify(e, null, 2))}>
          Copy as JSON
        </button>
      </div>
    </div>
  )
}

/** A row's values, each name beside its whole value: as many columns as hold them side by side, each at least 340 wide. */
function Values({ rows, room }: { rows: readonly { name: string; text: ReactNode }[]; room: number }) {
  return (
    <dl className="grid gap-x-8 gap-y-1 text-[13px]" style={{ gridTemplateColumns: `repeat(${Math.max(1, Math.min(3, Math.floor(room / 380)))}, minmax(0, 1fr))` }}>
      {rows.map((r) => (
        <div key={r.name} className="flex min-w-0 gap-3 border-b border-dashed border-ink-800 py-1">
          <dt className="w-36 shrink-0 break-words text-ink-400">{r.name}</dt>
          <dd className="min-w-0 break-words text-ink-100">{r.text}</dd>
        </div>
      ))}
    </dl>
  )
}
