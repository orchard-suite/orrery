// A text a tool wrote about a change, split where its lines are a diff's, so a
// page can draw what goes and what comes. In a diff only a line's first
// character is its sign: what follows is the file's own text, and a list in a
// YAML file starts its lines with a dash too.

export type DiffTone = 'add' | 'remove' | 'hunk' | null

export interface DiffPart {
  tone: DiffTone
  /** Whole lines, each with the line break it had. */
  text: string
}

const HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/

const toneOf = (line: string): DiffTone => (HUNK.test(line) ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : null)

/**
 * The parts of a text that holds a diff, neighbours of one tone together, or
 * null when it holds none. Markdown's ```diff fences are diffs and nothing
 * outside them is; a text with no fence is a diff from its first hunk on.
 */
export function diffParts(text: string): DiffPart[] | null {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const fenced = lines.some((l) => l.trimEnd() === '```diff')
  if (!fenced && !lines.some((l) => HUNK.test(l))) return null
  const parts: DiffPart[] = []
  let inside = false
  for (const line of lines) {
    let tone: DiffTone = null
    if (fenced && !inside) inside = line.trimEnd() === '```diff'
    else if (fenced && line.trimEnd() === '```') inside = false
    else {
      inside ||= HUNK.test(line)
      if (inside) tone = toneOf(line)
    }
    const last = parts.at(-1)
    if (last && last.tone === tone) last.text += line
    else parts.push({ tone, text: line })
  }
  return parts
}
