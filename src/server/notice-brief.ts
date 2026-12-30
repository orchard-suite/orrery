// What a notice says, in the parts the desk takes as an event's `brief`: a
// line above the headline, the headline, where it happens, who asked and by
// when, and blocks of words and changes. The hub fills the parts from what the
// run holds, in the words its page uses; how each looks in a mail, a chat, or
// a phone is the desk's.

import { CHANGE_SENDER, whyAsked, type ChangeRouting, type ChangeStatement } from '../shared/change.ts'
import { behind, nounOf, partWords, plannedAlike, PLANNED_HEADING, plannedGroups, plannedText, counted, readPlanned, type PlannedAct, type PlannedItem, type PlannedThing } from '../shared/planned.ts'
import type { IconImage } from './icons.ts'
import { mailPictures, type MailPicture } from './mail-pictures.ts'

/** How a run of words is meant, never its colour. */
export type NoticeTone = 'strong' | 'quiet' | 'thing' | 'bad' | 'warn' | 'good'

export interface NoticeSpan {
  text: string
  tone?: NoticeTone
  /** The picture a thing wears, and the one it wears where the reader's mail is dark, by id. */
  picture?: string
  dark?: string
}

export interface NoticeRow {
  act: PlannedAct
  line: NoticeSpan[]
  under?: string
  /** How many things it stands for, where they changed alike and it says them as one. */
  count?: number
}

export type NoticeBlock =
  | { kind: 'callout' | 'prose'; title?: string; lines: string[] }
  | { kind: 'changes'; title: string; count: number; rows: NoticeRow[]; more?: number }

/** An event's `brief`, as dispatch's `POST /v1/events` takes it. */
export interface NoticeBrief {
  over?: NoticeSpan[]
  headline?: string
  place?: { name: string; live?: boolean }
  by?: string
  due?: string
  blocks?: NoticeBlock[]
  pictures?: { id: string; type: string; data: string }[]
}

/** What the desk takes in one brief, in UTF-8 bytes and in counts. */
const WORDS_MAX = 500
const LINE_MAX = 1000
const NAME_MAX = 100
const LINES_MAX = 20
const ROWS_MAX = 60
const BLOCKS_MAX = 20

/** What ends a cut text. */
const ELLIPSIS = '…'

/** `text` in at most `max` UTF-8 bytes: whole as it is, or cut between two letters and ended with an ellipsis that counts too. */
export function cutBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text
  const room = max - Buffer.byteLength(ELLIPSIS)
  let kept = ''
  let size = 0
  for (const letter of text) {
    const bytes = Buffer.byteLength(letter)
    if (size + bytes > room) break
    kept += letter
    size += bytes
  }
  return kept + ELLIPSIS
}

const span = (text: string, tone?: NoticeTone): NoticeSpan => ({ text: cutBytes(text, WORDS_MAX), ...(tone ? { tone } : {}) })

// Markdown in plain words -----------------------------------------------------------

/** A line of Markdown with its marks taken off: a link is its words. */
const unmarked = (line: string): string =>
  line
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s?)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)(.+?)\1/g, '$2')
    .trim()

/** The lines of a Markdown text as a person reads them, code blocks left out. */
export function markdownLines(text: string): string[] {
  return outOfFences(text).map(unmarked).filter(Boolean)
}

function outOfFences(text: string): string[] {
  let fenced = false
  return text.split(/\r?\n/).filter((l) => {
    if (/^\s*(```|~~~)/.test(l)) {
      fenced = !fenced
      return false
    }
    return !fenced
  })
}

const TITLE = /^(#{1,6}\s+(.+?)|\*\*(.+?)\*\*:?|([^\s\-*+>#].{0,98}):)$/
const BULLET = /^\s*([-*+]|\d+\.)\s+/

/**
 * What an asker wrote, as blocks: each part under its own title, and the words
 * after a titled list as a block of their own. The words before the first
 * title say again what the plan's own groups say, so they are left out; a text
 * with no title at all is kept whole.
 */
export function proseOf(markdown: string): NoticeBlock[] {
  const blocks: { title?: string; lines: string[] }[] = []
  let at: { title?: string; lines: string[] } | null = null
  let gap = false
  let listed = false
  let titled = false
  for (const raw of outOfFences(markdown)) {
    const line = raw.trimEnd()
    if (!line.trim()) {
      gap = true
      continue
    }
    const title = TITLE.exec(line)
    if (title) {
      titled = true
      at = { title: cutBytes(unmarked((title[2] ?? title[3] ?? title[4])!.replace(/:$/, '')), NAME_MAX), lines: [] }
      blocks.push(at)
      listed = false
    } else {
      const bullet = BULLET.test(line)
      if (!at || (gap && listed && !bullet)) {
        at = { lines: [] }
        blocks.push(at)
      }
      const words = unmarked(line)
      if (words) at.lines.push(cutBytes(words, LINE_MAX))
      listed = bullet
    }
    gap = false
  }
  const first = titled ? blocks.findIndex((b) => b.title !== undefined) : 0
  return blocks.slice(Math.max(first, 0)).filter((b) => b.lines.length).map((b) => ({ kind: 'prose' as const, ...b, lines: b.lines.slice(0, LINES_MAX) }))
}

// A plan ------------------------------------------------------------------------------

/** The size a thing's picture is drawn at beside its name. */
const PICTURE = 15
/** A thing with no picture of its own wears a box: in ink on a light mail, in white on a dark one. */
const box = (ink: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${ink}" stroke-width="1.8" stroke-linejoin="round"><path d="M12 2.5l8.5 4.8v9.4L12 21.5l-8.5-4.8V7.3z"/><path d="M3.7 7.4L12 12l8.3-4.6M12 12v9.4"/></svg>`
const BOX = { light: box('#070912'), dark: box('#ffffff') }

/** An image kept in a square, whatever shape and type it is. */
const squared = (i: IconImage) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><image width="24" height="24" href="data:${i.type};base64,${Buffer.from(i.data).toString('base64')}"/></svg>`

type Icon = (name: string, theme: 'dark' | 'light') => Promise<IconImage | null>

/** Names a thing as a chip that wears its picture, and gathers the pictures it used. */
async function chips(icon: Icon | undefined): Promise<{ thing: (t: PlannedThing) => Promise<NoticeSpan>; pictures: MailPicture[] }> {
  const { add, pictures } = await mailPictures('cid')
  const idOf = (svg: string) => add(svg, PICTURE, PICTURE)?.slice('cid:'.length)
  const thing = async (t: PlannedThing): Promise<NoticeSpan> => {
    const [light, dark] = t.icon && icon ? await Promise.all([icon(t.icon, 'light'), icon(t.icon, 'dark')]) : [null, null]
    const day = idOf(light ? squared(light) : BOX.light)
    const night = idOf(dark ? squared(dark) : BOX.dark)
    return { ...span(t.title, 'thing'), ...(day ? { picture: day } : {}), ...(day && night && night !== day ? { dark: night } : {}) }
  }
  return { thing, pictures }
}

/** What happened to one thing, after its name. */
const DOES: Record<PlannedAct, string> = { remove: 'is removed', replace: 'is destroyed and made again', change: 'is changed', add: 'is made', import: 'is taken in' }

/** The parts worth a word: what moves by choice, never what is only known once it runs. */
const moved = (i: PlannedItem): string => {
  const parts = (i.parts ?? []).filter((p) => (i.act === 'replace' ? p.how === 'replaces' : p.how !== 'later'))
  return [...new Set(parts.map(partWords))].join(', ')
}

async function rowOf(alike: PlannedItem[], thing: (t: PlannedThing) => Promise<NoticeSpan>): Promise<NoticeRow> {
  const i = alike[0]!
  const title = i.title ?? i.name
  const parts = moved(i)
  const under = i.detail ? { under: cutBytes(i.detail, WORDS_MAX) } : {}
  if (i.access) {
    const a = i.access
    const gone = i.act === 'remove'
    return { act: i.act, line: [await thing(a.who), span(`${gone ? 'can no longer' : 'can'} ${a.can}`, gone ? 'bad' : undefined), await thing(a.on), ...(a.in ? [span(`in ${a.in}`)] : []), ...(a.wide ? [span(`⚠ ${a.wide}`, 'warn')] : [])], ...under }
  }
  if (alike.length > 1) return { act: i.act, line: [span(counted(alike.length, nounOf(alike)), 'strong'), span(DOES[i.act].replace(/^is/, 'are')), ...(parts ? [span(parts, 'quiet')] : [])], under: cutBytes(`${title}, and ${(alike.length - 1).toLocaleString('en-US')} more like it`, WORDS_MAX), count: alike.length }
  const quiet = i.act === 'change' ? parts : i.act === 'replace' ? parts && `because of ${parts}` : i.about
  return { act: i.act, line: [await thing({ title, icon: i.icon }), span(DOES[i.act]), ...(quiet ? [span(quiet, 'quiet')] : [])], ...under }
}

/** The plan's changes in its page's groups, riskiest first, things changed alike as one row. Past what one brief holds, a group says how many it leaves out. */
async function changesOf(groups: ReturnType<typeof plannedGroups>, thing: (t: PlannedThing) => Promise<NoticeSpan>): Promise<NoticeBlock[]> {
  const blocks: NoticeBlock[] = []
  let room = ROWS_MAX
  for (const [n, [group, items]] of groups.entries()) {
    const alike = plannedAlike(items)
    // Every group after this one keeps a row, so no kind of change goes unsaid.
    const shown = alike.slice(0, Math.max(1, room - (groups.length - n - 1)))
    room -= shown.length
    const more = items.length - shown.reduce((sum, a) => sum + a.length, 0)
    blocks.push({ kind: 'changes', title: PLANNED_HEADING[group], count: items.length, rows: await Promise.all(shown.map((a) => rowOf(a, thing))), ...(more ? { more } : {}) })
  }
  return blocks
}

// A run ---------------------------------------------------------------------------------

export interface RunAsked {
  /** What the run does, and the thing it does it to. */
  doing: string
  on: string | null
  by: string
  /** The value of the run's plan, where it carries one. */
  planned: unknown
  statement: ChangeStatement | null
  routed: ChangeRouting | null
  /** The Markdown its asker wrote. */
  markdown: string[]
  /** What the estate calls a kind of thing, inside a sentence. */
  noun: (blueprint: string) => string
  icon?: Icon
}

/**
 * The brief of a run that waits for someone. One that carries a plan is laid
 * out whole, and says the same in plain text; one that does not keeps its
 * title, text, and facts, and says only by when it must be decided.
 */
export async function runBrief(r: RunAsked): Promise<{ brief: NoticeBrief; text?: string } | null> {
  const due = r.routed?.route.to === 'people' ? r.routed.route.by : undefined
  const read = r.planned ? readPlanned(r.planned) : null
  if (!read?.ok) return due ? { brief: { due } } : null
  const planned = read.planned
  // The hub's own route says nothing the run's deciders do not.
  const why = r.routed?.reasons && r.routed.judge?.name !== CHANGE_SENDER ? whyAsked(r.routed.reasons, r.statement ?? {}, r.noun, planned.asks).map((g) => g.says) : []
  const { thing, pictures } = await chips(r.icon)
  const changes = await changesOf(plannedGroups(planned), thing)
  const headline = plannedText(planned)
  const edits = (planned.edits ?? []).map((e) => (e.says ? `${e.title}: ${e.says}` : e.title))
  const blocks: NoticeBlock[] = [...(planned.why ? [{ kind: 'prose' as const, title: 'Why', lines: [cutBytes(planned.why, LINE_MAX)] }] : []), ...(why.length ? [{ kind: 'callout' as const, title: 'Why you are asked', lines: why.slice(0, LINES_MAX).map((l) => cutBytes(l, LINE_MAX)) }] : []), ...changes, ...(edits.length ? [{ kind: 'prose' as const, title: behind(edits.length), lines: edits.slice(0, LINES_MAX).map((l) => cutBytes(l, LINE_MAX)) }] : []), ...r.markdown.flatMap(proseOf)]
  return {
    brief: {
      over: r.on ? [span(`${r.doing} on`), span(r.on, 'strong')] : [span(r.doing)],
      headline: cutBytes(headline, WORDS_MAX),
      ...(planned.where ? { place: { name: cutBytes(planned.where.name, NAME_MAX), ...(planned.where.live ? { live: true } : {}) } } : {}),
      by: cutBytes(r.by, WORDS_MAX),
      ...(due ? { due } : {}),
      ...(blocks.length ? { blocks: blocks.slice(0, BLOCKS_MAX) } : {}),
      ...(pictures.length ? { pictures: pictures.map((p) => ({ id: p.id, type: p.type, data: p.data.toString('base64') })) } : {}),
    },
    text: [headline, ...(planned.why ? [`Why: ${planned.why}`] : []), ...why].join('\n'),
  }
}

/** How something that ended went, as the line above its headline, or nothing for a kind that is not an end. */
export function endedBrief(kind: string): NoticeBrief | undefined {
  if (/[._]failed$/.test(kind)) return { over: [span('Failed', 'bad')] }
  if (/[._]unknown$/.test(kind)) return { over: [span('Not known', 'warn')] }
  if (/[._]succeeded$/.test(kind)) return { over: [span('Worked', 'good')] }
  return undefined
}
