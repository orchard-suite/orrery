// A revealed answer that takes minutes: read from a backend that streams it,
// and handed to the request that asked for it, which is kept alive meanwhile.
// Nothing here is stored: the answer passes from one open connection to the
// other, and is gone with them.

import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { framesOf, isEventStream, stepOf, type Step } from '../shared/held.ts'
import type { ActionRun } from '../shared/model.ts'
import type { AppEnv } from './auth.ts'
import type { Logger } from './log.ts'
import type { Answer } from './metrics.ts'

/** How often a waiting request is sent something: well inside the minute after which many clients and proxies drop a silent one. */
export const KEEPALIVE_MS = 15_000

/** Whoever holds a request open for a run's revealed answer. */
export interface Listener {
  /** Aborts once their request has closed: nobody is left to be given the answer. */
  signal: AbortSignal
  /** The run is under way and its answer is slow: called once, and never for a quick one. */
  waits(run: ActionRun): void
  /** What the backend says of its work. It may name what the answer holds, so it goes to them alone and into no log. */
  step(step: Step): void
}

/** A backend's stream that ended before its answer: the backend had the request, and may have done the work. */
export class EndedUnanswered extends Error {
  constructor() {
    super('its event stream ended before its answer')
    this.name = 'EndedUnanswered'
  }
}

/** What a backend answered: a plain answer as it is, or the one an event stream ends with, once it has come, each step told on the way. */
export async function answerOf(res: Answer, step: (step: Step) => void): Promise<Answer> {
  if (!res.ok || !res.body || !isEventStream(res.headers.get('content-type'))) return res
  for await (const frame of framesOf(res.body)) {
    if (frame.event === 'progress') {
      const said = stepOf(frame.data)
      if (said) step(said)
    } else if (frame.event === 'answer') {
      const { status, body } = answerFrame(frame.data)
      return { ok: status >= 200 && status < 300, status, headers: res.headers, body: null, text: () => Promise.resolve(body), json: () => Promise.resolve(JSON.parse(body) as unknown) }
    }
  }
  throw new EndedUnanswered()
}

/** Node reads and writes a number by its digits this way, which its types do not name yet. */
const digits = JSON as unknown as { parse(text: string, reviver: (key: string, value: unknown, context: { source?: string }) => unknown): unknown; rawJSON(source: string): unknown }

/** An `answer` frame's status, and its body as the text a plain answer would have been: every number keeps its own digits, so a long id is never rounded. */
function answerFrame(data: string): { status: number; body: string } {
  let answer: unknown
  try {
    answer = digits.parse(data, (_key, value, context) => (typeof value === 'number' && context.source !== undefined && String(value) !== context.source ? digits.rawJSON(context.source) : value))
  } catch {
    throw new EndedUnanswered()
  }
  if (!answer || typeof answer !== 'object' || !('status' in answer) || typeof answer.status !== 'number') throw new EndedUnanswered()
  const body = 'body' in answer ? answer.body : null
  return { status: answer.status, body: body === null || body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) }
}

/** How one door says a held request's wait: each part as the text of its frames. */
export interface Said<T> {
  /** The answer to a request that did not have to wait, or that takes no stream. */
  plain(done: T): Response
  /** The first frames of a stream. */
  opened(run: ActionRun): string
  step(step: Step): string
  /** What keeps the connection from falling silent. */
  idle(): string
  last(done: T): string | Promise<string>
  /** The work threw once the stream was open, so no status can say it. */
  failed(): string
}

/**
 * Answers a request whose work may take minutes. Quick work is answered
 * plainly, a refusal with its own status. Once the work says it waits, and
 * the caller `streams`, the answer becomes an event stream that is never
 * silent for longer than `KEEPALIVE_MS` and ends with the answer.
 */
export async function held<T>(c: Context<AppEnv>, streams: boolean, log: Logger, work: (listener: Listener) => Promise<T>, said: Said<T>): Promise<Response> {
  const gone = new AbortController()
  const leave = () => gone.abort()
  const theirs = c.req.raw.signal
  if (theirs.aborted) leave()
  else theirs.addEventListener('abort', leave, { once: true })
  let waits: (run: ActionRun) => void = () => {}
  const waiting = new Promise<ActionRun>((resolve) => (waits = resolve))
  // What is said before the stream opens is told as it opens.
  const early: Step[] = []
  let tell = (step: Step): void => void early.push(step)
  const done = work({ signal: gone.signal, waits, step: (step) => tell(step) })
  const run = streams ? await Promise.race([done.then(() => null), waiting]) : null
  if (!run) return said.plain(await done)
  log.debug('a request waits for its run on a stream', { run: run.id, route: c.req.path })
  // A proxy that gathers an answer before it passes it on would hold back what keeps the connection alive.
  c.header('x-accel-buffering', 'no')
  return streamSSE(c, async (stream) => {
    stream.onAbort(leave)
    const beat = setInterval(() => void stream.write(said.idle()), KEEPALIVE_MS)
    try {
      void stream.write(said.opened(run))
      for (const step of early) void stream.write(said.step(step))
      tell = (step) => void stream.write(said.step(step))
      await stream.write(await said.last(await done))
    } catch (error) {
      log.error('a run held on a stream could not be answered', { run: run.id, error })
      await stream.write(said.failed())
    } finally {
      clearInterval(beat)
    }
  })
}
