// The answers a backend revealed to this person, in this tab, each under its
// run. The hub keeps none, so this is the only copy: it is gone on a reload.
// A slow answer comes on the request that asked, which this tab holds open
// while the person reads other pages: `Waiting` is what is known until then.

import type { Step } from '../shared/held.ts'

/** What a backend answered, and whether the hub cut it to the most it hands back. */
export type Told = { answer: string; cut: boolean }

/** A run whose answer this tab still waits for, with the last step its backend told; or one whose connection dropped first, so its answer is lost. */
export type Waiting = { step: Step | null; lost: boolean }

const told = new Map<string, Told>()
const waiting = new Map<string, Waiting>()
const listeners = new Set<() => void>()

/** Hears every change of what this tab holds, until the returned function is called. */
export function onTold(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

const changed = (): void => listeners.forEach((l) => l())

/** The browser asks before the tab closes or reloads while an answer is on its way: it would be lost, and given to nobody. */
const holdTab = (event: Event): void => event.preventDefault()

function setWaiting(run: string, now: Waiting | null): void {
  if (now) waiting.set(run, now)
  else waiting.delete(run)
  if (typeof window !== 'undefined') {
    if ([...waiting.values()].some((w) => !w.lost)) window.addEventListener('beforeunload', holdTab)
    else window.removeEventListener('beforeunload', holdTab)
  }
  changed()
}

/** Says that this tab waits for a run's answer, with the step its backend is on. */
export const awaitTold = (run: string, step: Step | null = null): void => setWaiting(run, { step, lost: false })

/** Says that nothing more comes for a run: it ended with no answer to give, or, `lost`, the connection its answer was to come on dropped. */
export const stopAwaiting = (run: string, lost = false): void => setWaiting(run, lost ? { step: null, lost } : null)

/** What this tab knows of an answer still on its way. */
export const waitingFor = (run: string): Waiting | undefined => waiting.get(run)

/** Holds what a run's backend answered, for the page that shows the run. */
export function keepTold(run: string, answer: string, cut = false): void {
  told.set(run, { answer, cut })
  setWaiting(run, null)
}

/** What a run's backend answered, while this tab still holds it. */
export function toldOf(run: string): Told | undefined {
  return told.get(run)
}

/** An answer as a person reads it: a JSON answer laid out, anything else as it came. */
export function toldText(answer: string): string {
  try {
    const value: unknown = JSON.parse(answer)
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  } catch {
    return answer
  }
}

/** An answer laid out as a table: what a JSON answer with `columns` and `rows` holds, each cell as text. */
export type ToldTable = { columns: string[]; rows: string[][]; rowCount: number | null; hasMore: boolean }

/** A JSON answer with `columns` and `rows` as a table, or null when it is not one. A column is its name, or an object that names it; a row is an object by column name or a list in column order. */
export function toldTable(answer: string): ToldTable | null {
  let value: unknown
  try {
    value = JSON.parse(answer)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { columns, rows, rowCount, hasMore } = value as Record<string, unknown>
  if (!Array.isArray(columns) || !Array.isArray(rows) || columns.length === 0) return null
  const names = columns.map(columnName)
  if (names.some((n) => n === null)) return null
  const cells = rows.map((row): string[] | null => {
    if (Array.isArray(row)) return names.map((_, i) => cellText(row[i]))
    if (row && typeof row === 'object') return names.map((n) => cellText((row as Record<string, unknown>)[n!]))
    return null
  })
  if (cells.some((r) => r === null)) return null
  return { columns: names as string[], rows: cells as string[][], rowCount: typeof rowCount === 'number' ? rowCount : null, hasMore: hasMore === true }
}

function columnName(column: unknown): string | null {
  if (typeof column === 'string') return column
  if (column && typeof column === 'object') {
    const named = (column as Record<string, unknown>).name ?? (column as Record<string, unknown>).id ?? (column as Record<string, unknown>).key
    if (typeof named === 'string') return named
  }
  return null
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}
