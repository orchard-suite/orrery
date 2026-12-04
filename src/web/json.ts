// A value a run was given that holds JSON, such as a change statement a
// backend sent as text: read once, so the run page can draw it as a tree.

/** An object or an array in JSON. */
export type JsonTree = Record<string, unknown> | unknown[]

/** Whether a value is a tree worth drawing as one: an object, or a list that holds one. A list of plain values reads as words. */
const isTree = (value: unknown): value is JsonTree =>
  !!value && typeof value === 'object' && (!Array.isArray(value) || value.some((v) => v !== null && typeof v === 'object'))

/** The object or array a value holds: itself, or the JSON a text holds. Null for anything else, which reads as words. */
export function jsonOf(value: unknown): JsonTree | null {
  if (typeof value !== 'string') return isTree(value) ? value : null
  const text = value.trim()
  if (!(text.startsWith('{') && text.endsWith('}')) && !(text.startsWith('[') && text.endsWith(']'))) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return isTree(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** How much an object or an array holds, in words: `6 keys`, `1 item`. */
export function sizeOf(tree: JsonTree): string {
  const n = Array.isArray(tree) ? tree.length : Object.keys(tree).length
  const one = Array.isArray(tree) ? 'item' : 'key'
  return `${n} ${one}${n === 1 ? '' : 's'}`
}
