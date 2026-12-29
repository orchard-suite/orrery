// A unified diff, read line by line, so a page can draw it as one: what goes,
// what comes, the line each stands on in its file, and the words that moved
// inside a line. In a hunk only a line's first character is its sign: what
// follows is the file's own text, and a list in a YAML file starts its lines
// with a dash too. A hunk says how many lines it holds, so a file's header
// after it is never read as a removal.

import { plain } from './runlog.ts'

/** `hunk` starts a stretch of the file; `note` is a line that is no part of a file, such as a file's header. */
export type DiffKind = 'add' | 'remove' | 'same' | 'hunk' | 'note'

export interface DiffRow {
  kind: DiffKind
  /** The line it stands on before the change, and after it, where the diff says. */
  was: number | null
  now: number | null
  /** The line without its sign. */
  text: string
  /** The stretches of the text that moved, where most of the line did not: start and end. */
  marks: [number, number][]
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** Whether a text of no declared kind holds a unified diff. */
export const holdsDiff = (text: string): boolean => plain(text).split('\n').some((l) => HUNK.test(l))

/** Every line of a diff. One with no hunk at all is read by its signs alone, with no line numbers. */
export function diffRows(source: string): DiffRow[] {
  const lines = plain(source).replace(/\n$/, '').split('\n')
  const hunks = lines.some((l) => HUNK.test(l))
  const rows: DiffRow[] = []
  let [was, now, wasLeft, nowLeft] = [0, 0, 0, 0]
  for (const line of lines) {
    const row = (kind: DiffKind, text = line.slice(1)) => rows.push({ kind, was: hunks && (kind === 'same' || kind === 'remove') ? was++ : null, now: hunks && (kind === 'same' || kind === 'add') ? now++ : null, text, marks: [] })
    const sign = line[0] ?? ' '
    if (!hunks) {
      row(sign === '+' ? 'add' : sign === '-' ? 'remove' : 'same', sign === '+' || sign === '-' || sign === ' ' ? line.slice(1) : line)
      continue
    }
    if (sign === '+' && nowLeft > 0) {
      nowLeft--
      row('add')
    } else if (sign === '-' && wasLeft > 0) {
      wasLeft--
      row('remove')
    } else if (sign === ' ' && wasLeft > 0 && nowLeft > 0) {
      wasLeft--
      nowLeft--
      row('same')
    } else {
      const hunk = HUNK.exec(line)
      if (hunk) {
        ;[was, wasLeft, now, nowLeft] = [Number(hunk[1]), Number(hunk[2] ?? 1), Number(hunk[3]), Number(hunk[4] ?? 1)]
      }
      row(hunk ? 'hunk' : 'note', line)
    }
  }
  markMoved(rows)
  return rows
}

interface Word {
  row: DiffRow
  start: number
  end: number
  text: string
}

const wordsOf = (rows: DiffRow[]): Word[] => rows.flatMap((row) => [...row.text.matchAll(/[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu)].map((m) => ({ row, start: m.index, end: m.index + m[0].length, text: m[0] })))

/** The most comparisons of words one change is worth. */
const COMPARE_MAX = 250_000

/** Marks what moved in each stretch of removals followed by additions, read as one text, so a sentence that wraps anew marks only its new words. */
function markMoved(rows: DiffRow[]) {
  for (let i = 0; i < rows.length; ) {
    const from = i
    while (rows[i]?.kind === 'remove') i++
    const middle = i
    if (middle > from) while (rows[i]?.kind === 'add') i++
    if (i > middle) markPair(wordsOf(rows.slice(from, middle)), wordsOf(rows.slice(middle, i)))
    else if (i === from) i++
  }
}

function markPair(was: Word[], now: Word[]) {
  if (!was.length || !now.length || was.length * now.length > COMPARE_MAX) return
  // The longest run of words both hold, in order: `common[a][b]` is its length from word a and word b on.
  const common = Array.from({ length: was.length + 1 }, () => new Uint32Array(now.length + 1))
  for (let a = was.length - 1; a >= 0; a--) for (let b = now.length - 1; b >= 0; b--) common[a]![b] = was[a]!.text === now[b]!.text ? common[a + 1]![b + 1]! + 1 : Math.max(common[a + 1]![b]!, common[a]![b + 1]!)
  // Where little is shared the lines are new ones, and marking every word would say nothing.
  if (common[0]![0]! * 2 < Math.min(was.length, now.length)) return
  let [a, b] = [0, 0]
  while (a < was.length || b < now.length) {
    if (a < was.length && b < now.length && was[a]!.text === now[b]!.text) [a, b] = [a + 1, b + 1]
    else if (b === now.length || (a < was.length && common[a + 1]![b]! >= common[a]![b + 1]!)) mark(was[a++]!)
    else mark(now[b++]!)
  }
}

/** Marks a word, as one stretch with the word before it where only space parts them. */
function mark({ row, start, end }: Word) {
  const last = row.marks.at(-1)
  if (last && row.text.slice(last[1], start).trim() === '') last[1] = end
  else row.marks.push([start, end])
}
