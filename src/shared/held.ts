// A long wait told as an event stream, the one form every hop of it speaks:
// a backend answers the hub so, and the hub answers whoever asked so. While
// the work goes on the stream carries comments, which only keep the
// connection from falling silent, and `progress` frames, each a `Step`. It
// ends with one `answer` frame whose data is `{status, body}`: what a plain
// answer would have been.

export const EVENT_STREAM = 'text/event-stream'

/** One step of the work, as its `progress` frame says it. All but the message may be left out, and a step may carry more than is named here. */
export interface Step {
  /** One line of words. */
  message: string
  tone?: 'ok' | 'warn' | 'fail'
  [more: string]: unknown
}

/** One frame of an event stream: its name (`message` when it gives none) and its data. */
export interface Frame {
  event: string
  data: string
}

/** A body as it comes, the part of a stream that Node's, undici's, and a browser's all have. */
export interface ByteStream {
  getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> }
}

/** Whether an answer's `content-type` says it is an event stream. */
export const isEventStream = (type: string | null): boolean => type !== null && type.split(';')[0]!.trim().toLowerCase() === EVENT_STREAM

/** A frame as it is written. The data is JSON, which holds no line break of its own. */
export const frameOf = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/** The frames of an event stream, each as it comes. One the stream ends inside of is dropped, and a comment is passed over. Leaving the loop early lets go of the connection. */
export async function* framesOf(body: ByteStream): AsyncGenerator<Frame> {
  const reader = body.getReader()
  const text = new TextDecoder()
  // The parts of a line not ended yet: a whole answer is one line, and comes in many pieces.
  let part: string[] = []
  let event = ''
  let data: string[] = []
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      const lines = text.decode(value, { stream: true }).split('\n')
      for (const ended of lines.slice(0, -1)) {
        const whole = part.join('') + ended
        part = []
        const line = whole.endsWith('\r') ? whole.slice(0, -1) : whole
        if (line === '') {
          if (data.length) yield { event: event || 'message', data: data.join('\n') }
          event = ''
          data = []
        } else if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5))
      }
      part.push(lines.at(-1)!)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** A `progress` frame's step, or null when it says nothing to show. */
export function stepOf(data: string): Step | null {
  try {
    const step: unknown = JSON.parse(data)
    return step && typeof step === 'object' && 'message' in step && typeof step.message === 'string' && step.message.trim() ? (step as Step) : null
  } catch {
    return null
  }
}
