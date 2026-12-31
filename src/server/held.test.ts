import { describe, expect, it } from 'vitest'
import { framesOf, stepOf, type Frame } from '../shared/held.ts'
import { answerOf, EndedUnanswered } from './held.ts'
import type { Answer } from './metrics.ts'

/** A body that comes in the pieces given. */
const inPieces = (...pieces: (string | Uint8Array)[]) => new ReadableStream<Uint8Array>({ start: (to) => (pieces.forEach((p) => to.enqueue(typeof p === 'string' ? new TextEncoder().encode(p) : p)), to.close()) })
const all = async (...pieces: (string | Uint8Array)[]): Promise<Frame[]> => {
  const frames: Frame[] = []
  for await (const frame of framesOf(inPieces(...pieces))) frames.push(frame)
  return frames
}
const streamed = (...pieces: string[]): Answer => new Response(inPieces(...pieces), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })

describe('the frames of an event stream', () => {
  it('reads each frame whole however its bytes were cut, and passes comments over', async () => {
    const bytes = new TextEncoder().encode(': keepalive\n\nevent: progress\r\ndata: {"message":"Größe"}\r\n\r\ndata: a\ndata:b\n\n')
    const expected = [{ event: 'progress', data: '{"message":"Größe"}' }, { event: 'message', data: 'a\nb' }]
    expect(await all(bytes)).toEqual(expected)
    expect(await all(...Array.from(bytes, (b) => Uint8Array.of(b)))).toEqual(expected)
  })

  it('drops a frame the stream ended inside of', async () => {
    expect(await all('event: answer\ndata: {"status":200,"bo')).toEqual([])
    expect(await all('event: answer\ndata: {}\n')).toEqual([])
  })

  it('lets go of the connection when its reader stops early', async () => {
    let released = false
    const body = new ReadableStream<Uint8Array>({ start: (to) => to.enqueue(new TextEncoder().encode('data: 1\n\n')), cancel: () => void (released = true) })
    for await (const frame of framesOf(body)) if (frame.data === '1') break
    expect(released).toBe(true)
  })

  it('takes a step only when it says something', () => {
    expect(stepOf('{"message":"Reading","tone":"ok"}')).toEqual({ message: 'Reading', tone: 'ok' })
    for (const nothing of ['{"message":" "}', '{}', 'null', 'not json']) expect(stepOf(nothing)).toBeNull()
  })
})

describe('what a backend that streams answered', () => {
  it('is its answer frame as a plain answer would have been, each number to its last digit', async () => {
    const steps: string[] = []
    const answer = await answerOf(streamed('event: progress\ndata: {"message":"Reading"}\n\n', 'event: answer\ndata: {"status":200,"body":{"id":9007199254740993,"rate":1.0,"name":"a"}}\n\n'), (s) => steps.push(s.message))
    expect(answer).toMatchObject({ ok: true, status: 200 })
    expect(await answer.text()).toBe('{"id":9007199254740993,"rate":1.0,"name":"a"}')
    expect(steps).toEqual(['Reading'])
  })

  it('is refused when the frame says so, though the stream itself opened with 200', async () => {
    const answer = await answerOf(streamed('event: answer\ndata: {"status":403,"body":"not yours"}\n\n'), () => {})
    expect(answer).toMatchObject({ ok: false, status: 403 })
    expect(await answer.text()).toBe('not yours')
  })

  it('is never taken from a stream that ended first, or whose answer cannot be read', async () => {
    for (const cut of ['event: progress\ndata: {"message":"Reading"}\n\n', 'event: answer\ndata: {"body":1}\n\n', 'event: answer\ndata: nonsense\n\n']) await expect(answerOf(streamed(cut), () => {})).rejects.toBeInstanceOf(EndedUnanswered)
  })

  it('is left as it came when it is no stream', async () => {
    const plain = new Response('{"a":1}', { headers: { 'content-type': 'application/json' } })
    expect(await answerOf(plain, () => {})).toBe(plain)
  })
})
