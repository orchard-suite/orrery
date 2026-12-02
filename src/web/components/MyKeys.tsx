import { Bot, RefreshCw, Unplug } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { TokenIssued } from '../../shared/api.ts'
import { useMyAgents, useMyTokenActions } from '../api.ts'
import { useEscape } from '../layers.ts'
import { ago, when } from '../format.ts'
import { Button, Empty, ErrorNote, input, Kicker, Panel } from './ui.tsx'

/**
 * A person's own agents (ORY-2003): each acts for them and is named on what it
 * does, beside them. One signs in with a key made here, for it and the machine
 * it runs on, or through the sign-in its app asks for. It sees what they see,
 * may do what they may do, never decides a run, and never runs what only a
 * person runs. A key is shown once, when it is made or rotated. Disconnecting
 * an agent ends it at once.
 *
 * A modal dialog: the page behind is inert, Escape closes it, and focus goes
 * back to what opened it.
 */
export function MyKeys({ onClose }: { onClose: () => void }) {
  const agents = useMyAgents(true)
  const { issue, rotate, disconnect } = useMyTokenActions()
  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [shown, setShown] = useState<TokenIssued | null>(null)
  const list = agents.data?.agents ?? []
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEscape(onClose, name.trim() !== '' || host.trim() !== '')
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.current?.showModal()
    return () => opener?.focus()
  }, [])
  return (
    // A press on the backdrop lands on the dialog itself, outside its panel.
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={(e) => e.preventDefault()} onClick={(e) => e.target === e.currentTarget && onClose()} className="mx-auto mt-[10vh] w-full max-w-xl bg-transparent p-0 text-ink-100 backdrop:bg-ink-950/70">
      <Panel className="bg-ink-900">
        <div>
          <div className="flex items-center gap-2 border-b border-ink-800 px-4 py-3">
            <Bot className="size-4 text-ink-300" aria-hidden />
            <h2 id={titleId} className="font-semibold">Your agents</h2>
            <span className="ml-auto" />
            <Button onClick={onClose}>Close</Button>
          </div>
          <p className="px-4 pt-3 text-sm text-ink-400">Each agent acts for you, and what it does is recorded as the agent, for you. It sees only what you see, it never approves anything, and it never runs what only a person may. Make a key for an agent here, or let its app sign in as you.</p>
          {shown && (
            <div className="mx-4 mt-3 rounded-sm border border-amber/50 bg-ink-850 p-3">
              <Kicker>Copy it now: it is shown once</Kicker>
              <div className="mt-1 flex items-center gap-2">
                <code className="flex-1 font-mono text-[12px] break-all text-ink-100">{shown.token}</code>
                <Button onClick={() => void navigator.clipboard.writeText(shown.token)}>Copy</Button>
              </div>
              <div className="mt-1 font-mono text-[10px] text-ink-500">Send it as Authorization: Bearer &lt;key&gt; to the API address.</div>
            </div>
          )}
          <form
            className="flex gap-2 px-4 py-3"
            onSubmit={(e) => {
              e.preventDefault()
              issue.mutate({ name: name.trim(), ...(host.trim() ? { host: host.trim() } : {}) }, { onSuccess: (made) => (setShown(made), setName(''), setHost('')) })
            }}
          >
            <input className={`${input} min-w-0 flex-1`} aria-label="The agent the key is for" placeholder="The agent, such as claude-code" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
            <input className={`${input} w-36`} aria-label="The machine it runs on" placeholder="On, such as laptop-1" value={host} onChange={(e) => setHost(e.target.value)} maxLength={120} />
            <Button type="submit" kind="solid" disabled={issue.isPending || !name.trim()}>
              Create key
            </Button>
          </form>
          <ErrorNote error={agents.error ?? issue.error ?? rotate.error ?? disconnect.error} />
          <div className="border-t border-ink-800">
            {list.length === 0 && !agents.isLoading && <Empty>No agent acts for you yet.</Empty>}
            {list.map((a) => (
              <div key={a.id} className="flex items-center gap-3 border-b border-ink-800 px-4 py-2 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">{a.label}</div>
                  <div className="font-mono text-[10px] text-ink-500" title={when(a.createdAt)}>
                    {a.via === 'key' ? 'with a key' : a.via === 'oauth' ? 'signed in through the browser' : `signed in through ${a.client}`} · made {ago(a.createdAt)} · {a.lastUsedAt ? `last heard from ${ago(a.lastUsedAt)}` : 'never heard from'}
                  </div>
                </div>
                {a.keys.map((k) => (
                  <button key={k.id} type="button" className="rounded-sm p-1 text-ink-400 hover:bg-ink-700 hover:text-ink-100" title="Rotate its key: make a new key and stop the old one at once" aria-label={`Rotate the key of ${a.label}`} disabled={rotate.isPending} onClick={() => confirm(`Rotate the key of "${a.label}"? The old key stops working now.`) && rotate.mutate(k.id, { onSuccess: setShown })}>
                    <RefreshCw className="size-3.5" />
                  </button>
                ))}
                <button type="button" className="rounded-sm p-1 text-ink-400 hover:bg-ink-700 hover:text-red" title="Disconnect: it stops acting for you now" aria-label={`Disconnect ${a.label}`} disabled={disconnect.isPending} onClick={() => confirm(`Disconnect "${a.label}"? It stops acting for you now.`) && disconnect.mutate(a.id, { onSuccess: () => shown?.agent === a.id && setShown(null) })}>
                  <Unplug className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </Panel>
    </dialog>
  )
}
