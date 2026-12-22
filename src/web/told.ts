// The answers a backend revealed to this person, in this tab, each under its
// run. The hub keeps none, so this is the only copy: it is gone on a reload.

/** What a backend answered, and whether the hub cut it to the most it hands back. */
export type Told = { answer: string; cut: boolean }

const told = new Map<string, Told>()

/** Holds what a run's backend answered, for the page that shows the run. */
export function keepTold(run: string, answer: string, cut = false): void {
  told.set(run, { answer, cut })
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
