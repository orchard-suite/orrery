// The framed page's side of its talk with the page around it. Only the
// Vantage this hub names is spoken to or heard: what a form holds is
// somebody's data, and the hub's frame rule lets no other site hold the page.

import { EMBED, readToEmbed, type FromEmbed, type ToEmbed } from '../../shared/embed.ts'

export interface Bridge {
  say: (message: FromEmbed) => void
  /** Hears what the page around sends, until the returned function is called. */
  hear: (listener: (message: ToEmbed) => void) => () => void
}

export function bridgeTo(vantage: string, here: Window): Bridge {
  const origin = new URL(vantage).origin
  const around = here.parent
  return {
    say: (message) => around.postMessage({ from: EMBED, ...message }, origin),
    hear: (listener) => {
      const heard = (event: MessageEvent) => {
        if (event.origin !== origin || event.source !== around) return
        const message = readToEmbed(event.data)
        if (message) listener(message)
      }
      here.addEventListener('message', heard)
      return () => here.removeEventListener('message', heard)
    },
  }
}

/** The least height a dialog needs to be used. */
const DIALOG = 620
/** Room under an open list, for its shadow. */
const UNDER = 12

/** How tall the page must be to show all it draws: its content, a list open past its end, and a dialog, which stands over it and has no height of its own. */
export function heightOf(doc: Document): number {
  const root = doc.getElementById('root')
  const tops = doc.defaultView?.scrollY ?? 0
  const lists = [...doc.querySelectorAll('[role="listbox"]:not([hidden])')].map((el) => el.getBoundingClientRect().bottom + tops + UNDER)
  const dialog = doc.querySelector('[role="dialog"]') ? DIALOG : 0
  return Math.ceil(Math.max(root ? root.getBoundingClientRect().bottom + tops : 0, dialog, ...lists))
}

/** Calls back with the page's height each time it moves, until the returned function is called. */
export function watchHeight(doc: Document, told: (height: number) => void): () => void {
  let last = 0
  let frame = 0
  const measure = () => {
    frame = 0
    const now = heightOf(doc)
    if (now !== last) told((last = now))
  }
  const soon = () => void (frame ||= requestAnimationFrame(measure))
  const sized = new ResizeObserver(soon)
  const root = doc.getElementById('root')
  if (root) sized.observe(root)
  const moved = new MutationObserver(soon)
  moved.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open', 'role'] })
  soon()
  return () => {
    sized.disconnect()
    moved.disconnect()
    cancelAnimationFrame(frame)
  }
}
