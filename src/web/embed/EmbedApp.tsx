// An action's form, and then the run it asks for, as the whole page: what
// another product shows in a card of its own. The form and its run are one
// page, because an answer shown once lives in this page's memory alone.

import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EmbedRoute, Filling } from '../../shared/embed.ts'
import { actionTargets } from '../../shared/model.ts'
import { useActions, useLiveUpdates, useWhoAmI } from '../api.ts'
import { ActionForm } from '../components/ActionForm.tsx'
import { ErrorNote } from '../components/ui.tsx'
import { startFrom } from '../router.ts'
import { signInApart } from '../session.ts'
import { startTelemetry } from '../telemetry.ts'
import { bridgeTo, watchHeight, type Bridge } from './bridge.ts'
import { EmbedRun } from './EmbedRun.tsx'

export function EmbedApp({ route }: { route: EmbedRoute }) {
  const me = useWhoAmI()
  const vantage = me.data?.vantage
  const bridge = useMemo(() => (vantage && window.parent !== window ? bridgeTo(vantage, window) : null), [vantage])
  const telemetry = me.data?.telemetry === true
  useEffect(() => {
    if (telemetry) startTelemetry()
  }, [telemetry])
  // Opened on its own, outside a card, it is the app's own page.
  const alone = window.parent === window && route.page !== 'signed-in'
  useEffect(() => {
    if (alone) location.replace(route.page === 'form' ? `/actions/${encodeURIComponent(route.action)}` : route.page === 'run' ? `/actions/runs/${encodeURIComponent(route.run)}` : '/')
  }, [alone, route])
  useEffect(() => {
    if (!bridge) return
    signInApart((href) => bridge.say({ type: 'signin', href: new URL(href, location.origin).href }))
    const quiet = bridge.hear((m) => m.type === 'look' && void (document.documentElement.dataset.theme = m.look))
    const still = watchHeight(document, (height) => bridge.say({ type: 'height', height }))
    return () => (quiet(), still(), signInApart(null))
  }, [bridge])
  if (route.page === 'signed-in') return <SignedIn />
  if (me.error) return <ErrorNote error={me.error} />
  if (!bridge || alone) return null
  return <Shown route={route} bridge={bridge} />
}

/** Where a sign-in that began in a card ends, in the tab it was opened in. */
function SignedIn() {
  const me = useWhoAmI()
  if (!me.data) return null
  return (
    <main className="mx-auto max-w-[40ch] px-5 py-16 text-center">
      <h1 className="page-title">You are signed in</h1>
      <p className="mt-2 text-sm text-ink-300">Close this tab and go back to your chat. The form is still there.</p>
    </main>
  )
}

function Shown({ route, bridge }: { route: Exclude<EmbedRoute, { page: 'signed-in' }>; bridge: Bridge }) {
  useLiveUpdates(useQueryClient())
  const [run, setRun] = useState(route.page === 'run' ? route.run : null)
  // A link leads to a page of the whole app, which has no place inside a card.
  const links = (event: React.MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!(link instanceof HTMLAnchorElement) || link.getAttribute('href')!.startsWith('#')) return
    event.preventDefault()
    event.stopPropagation()
    window.open(link.href, '_blank', 'noreferrer')
  }
  return (
    <main onClickCapture={links} className="p-0.5">
      {run ? <EmbedRun id={run} bridge={bridge} /> : route.page === 'form' && <EmbedForm id={route.action} bridge={bridge} onRun={setRun} />}
    </main>
  )
}

function EmbedForm({ id, bridge, onRun }: { id: string; bridge: Bridge; onRun: (run: string) => void }) {
  const actions = useActions()
  const action = actions.data?.actions.find((a) => a.id === id)
  const person = actions.data?.person ?? null
  // The first values the page around sends are what the form starts from, so a default built from an input reads what was given; the rest are put in.
  const [start, setStart] = useState<Filling | null>(null)
  const [fill, setFill] = useState<Filling | null>(null)
  const started = useRef(false)
  const usable = !!action?.canRun && action.form !== false
  const title = action?.title
  useEffect(() => {
    if (!actions.data) return
    if (!usable || !action) return bridge.say({ type: 'missing', why: action ? 'You may not ask for this.' : 'This form is gone from Orrery.' })
    const quiet = bridge.hear((m) => {
      if (m.type !== 'fill') return
      const on = actionTargets(action)
      const read = startFrom(m, action.inputs, on, person)
      // An input sent as null is emptied; one the action does not have is left out with the rest.
      const emptied = Object.fromEntries(Object.entries(m.inputs).flatMap(([k, v]) => (v === null && action.inputs[k] ? [[k, null]] : [])))
      const next: Filling = { ...(m.entity === null ? { entity: null } : read.entity ? { entity: read.entity } : {}), inputs: { ...emptied, ...read.inputs } }
      if (started.current) return setFill(next)
      started.current = true
      setStart(next)
    })
    bridge.say({ type: 'ready', title: action.title })
    return quiet
    // The action is read again as its runs move; only what it is asks for a new start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!actions.data, usable, title, person, bridge])
  const holds = useCallback((holding: Parameters<NonNullable<Parameters<typeof ActionForm>[0]['onHolds']>>[0]) => bridge.say({ type: 'holds', ...holding }), [bridge])
  if (actions.error) return <ErrorNote error={actions.error} />
  if (!action || !usable || !start) return null
  return (
    <ActionForm
      action={action}
      start={start}
      fill={fill}
      layout="chat"
      onHolds={holds}
      onDone={(run) => onRun(run.id)}
      onScheduled={(s) => bridge.say({ type: 'scheduled', title: s.title, href: `${location.origin}/actions/schedules/${encodeURIComponent(s.id)}` })}
      onCancel={() => bridge.say({ type: 'discard' })}
    />
  )
}
