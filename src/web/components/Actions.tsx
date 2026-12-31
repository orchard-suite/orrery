// One action's own page: its form, its runs, and its definition. The
// actions are found and run from the desk's side bar.

import { Ellipsis } from 'lucide-react'
import { useState } from 'react'
import { stringify as toYaml } from 'yaml'
import { actionTargets, type ActionView } from '../../shared/model.ts'
import { homeOf, iconOf, pickedByHand } from '../actions.ts'
import { useActions, useBlueprintName, useCan, useDeleteAction, usePinsError } from '../api.ts'
import { Icon } from '../icons.tsx'
import { navigate, startFromSearch } from '../router.ts'
import { ActionEditor } from './ActionEditor.tsx'
import { ActionForm } from './ActionForm.tsx'
import { RunsPanel } from './ActionRun.tsx'
import { PinStar } from './Star.tsx'
import { MenuItem } from './Popover.tsx'
import { MenuButton } from './ReportParts.tsx'
import { BAR_ICON, Facts, PhoneTitle } from './PageTop.tsx'
import { Button, Empty, ErrorNote, Link, Panel, useNarrow } from './ui.tsx'
import { spot } from '../spots.ts'
import { useHere } from '../trail.ts'

export function Actions({ id }: { id: string }) {
  const list = useActions()
  const current = list.data?.actions.find((a) => a.id === id)
  if (!current) return <div className="py-6">{list.isLoading ? <p className="text-sm text-ink-400">Loading…</p> : <Empty>No action {id}.</Empty>}</div>
  return (
    <div className="space-y-6 py-6 max-md:pt-4">
      <Detail action={current} />
    </div>
  )
}

const BACKEND: Record<ActionView['backend']['type'], string> = { webhook: 'Webhook', github_workflow: 'GitHub workflow', runner: 'Runner', job: 'A container for each run', record: 'Records an entity', caller: 'Done by whoever asks', decide: 'Decides an approval', schedule: 'Changes a schedule', report: 'Keeps a report' }

function Detail({ action }: { action: ActionView }) {
  useHere(action.title)
  const canManage = useCan('actions.manage')
  // The blueprint a person input's bare key is of, in a link that fills the form in.
  const people = useActions().data?.person
  const remove = useDeleteAction()
  const pinsError = usePinsError()
  const [editing, setEditing] = useState(false)
  // What the hub says beside the definition is no part of what the editor holds.
  const { origin, updatedAt: _u, canRun: _c, lastRun: _l, iconShown: _i, stats: _s, pinned: _p, homeShown: _h, ...spec } = action
  const name = useBlueprintName()
  const home = homeOf(action)
  // An action a source put is its own until it puts it again: a person may still change or remove it.
  const editable = canManage && origin.kind !== 'git'
  const narrow = useNarrow()
  const removeIt = () => confirm(`Remove action ${action.title}? Its runs stay.`) && remove.mutate(action.id, { onSuccess: () => navigate({ page: 'desk' }) })
  // An action with no tile on the start page has nowhere a pin to it would show.
  const star = (className: string) => pickedByHand(action) && <PinStar pin={{ kind: 'action', id: action.id }} name={action.title} className={className} />
  const about = (
    <ul className="flex items-center gap-2 text-[12px] whitespace-nowrap text-ink-300 *:shrink-0 max-md:overflow-x-auto max-md:[scrollbar-width:none] md:flex-wrap" aria-label="About this action">
      <li className="rounded-sm border border-ink-700 px-2 py-0.5">
        {actionTargets(action).length ? (
          <>
            On{' '}
            {actionTargets(action).map((b, i) => (
              <span key={b}>
                {i > 0 && ', '}
                <Link to={{ page: 'inventory', blueprint: b }} className="text-ink-100 hover:underline">
                  {name(b)}
                </Link>
              </span>
            ))}
          </>
        ) : (
          'Runs anywhere'
        )}
      </li>
      {home && (
        <li className="flex items-center gap-1.5 rounded-sm border border-ink-700 px-2 py-0.5">
          Home:
          <Link to={{ page: 'entity', ...home.entity }} className="flex items-center gap-1 text-ink-100 hover:underline">
            <Icon name={home.icon} className="size-3.5" />
            {home.title}
          </Link>
        </li>
      )}
      {!!action.access?.home && <li className="rounded-sm border border-ink-700 px-2 py-0.5">Open to the people who own its home</li>}
      {!!action.access?.rules?.length && <li className="rounded-sm border border-ink-700 px-2 py-0.5">Who runs it depends on what they are to each one</li>}
      <li className="rounded-sm border border-ink-700 px-2 py-0.5">{BACKEND[action.backend.type]}</li>
      <li className="rounded-sm border border-ink-700 px-2 py-0.5" title={origin.kind === 'git' ? 'Change it in the catalog file' : undefined}>
        {origin.kind === 'git' ? <>Defined in git: <span className="font-mono">{origin.file}</span></> : origin.kind === 'source' ? <>Put by source <span className="font-mono">{origin.source}</span></> : origin.kind === 'hub' ? 'One of the hub\'s own' : 'Made in the web app'}
      </li>
      {action.approval && <li className="rounded-sm border border-amber/50 px-2 py-0.5 text-amber">Needs approval</li>}
      {action.confirm && <li className="rounded-sm border border-ink-700 px-2 py-0.5">Asks for a check before it runs</li>}
      {action.agents && <li className="rounded-sm border border-ink-700 px-2 py-0.5">Run by agents</li>}
    </ul>
  )
  return (
    <div {...spot('action.page')} className="space-y-6">
      {narrow ? (
        <div className="space-y-2">
          <PhoneTitle title={action.title} up={{ page: 'desk' }}>
            {star('size-9 rounded-full')}
            {editable && (
              <MenuButton
                label={`More for ${action.title}`}
                className={BAR_ICON}
                items={(close) => (
                  <>
                    <MenuItem onClick={() => (setEditing(!editing), close())}>{editing ? 'Close editor' : 'Edit'}</MenuItem>
                    <MenuItem danger onClick={() => (close(), removeIt())}>
                      Remove
                    </MenuItem>
                  </>
                )}
              >
                <Ellipsis className="size-5" aria-hidden />
              </MenuButton>
            )}
          </PhoneTitle>
          {action.description && <Facts>{action.description}</Facts>}
          {about}
        </div>
      ) : (
        <div>
          <div className="flex items-start gap-4">
            <Icon name={iconOf(action)} className="mt-1 size-8" />
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <h1 className="page-title min-w-0">{action.title}</h1>
              {star('')}
            </div>
            {editable && (
              <div className="flex shrink-0 gap-2">
                <Button onClick={() => setEditing(!editing)}>{editing ? 'Close editor' : 'Edit'}</Button>
                <Button kind="danger" onClick={removeIt}>
                  Remove
                </Button>
              </div>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-1 pl-12">
            <p className="max-w-3xl text-sm text-ink-300">
              <Link to={{ page: 'desk' }} className="hover:text-ink-100 hover:underline">
                Self-service
              </Link>
              {!home && action.group ? ` / ${action.group}` : ''}
              {action.description && ` · ${action.description}`}
            </p>
            {about}
          </div>
        </div>
      )}
      <ErrorNote error={remove.error} />
      <ErrorNote error={pinsError} />
      {editing ? (
        <ActionEditor initial={toYaml(spec)} id={action.id} onDone={() => setEditing(false)} />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Panel className="self-start px-5 py-4">
            <h2 className="mb-4 text-base font-semibold text-ink-100">Run it</h2>
            {action.agents ? <ByAgents /> : action.canRun ? <ActionForm key={`${action.id}${window.location.search}`} action={action} start={startFromSearch(window.location.search, action.inputs, action.blueprint, people)} /> : <WhoMay action={action} />}
          </Panel>
          <RunsPanel action={action.id} />
        </div>
      )}
    </div>
  )
}

/** An action only an agent runs: nobody fills its form by hand, here or anywhere. */
function ByAgents() {
  return (
    <div className="space-y-2 text-sm text-ink-300">
      <p>This action is run by agents. Ask your agent for what you want, and it runs this for you.</p>
      <p>Its runs show below and on the runs page.</p>
    </div>
  )
}

/** For a manager who may edit an action but not run it: who may. */
function WhoMay({ action }: { action: ActionView }) {
  if (action.form === false) return <p className="text-sm text-ink-300">This action has no form: only its tool starts it. Its runs and approvals show below and on the runs page.</p>
  const a = action.access
  if (!a || (!a.everyone && !a.grants?.length && !a.audiences?.length && !a.home)) return <p className="text-sm text-ink-300">Only an admin runs this action. An admin opens it to others with an access block.</p>
  return (
    <div className="space-y-1 text-sm text-ink-300">
      <p>You may edit this action, not run it. It is open to:</p>
      <ul className="list-disc pl-5 font-mono text-[12px]">
        {a.everyone && <li>everyone signed in</li>}
        {a.home && <li>{`the people who own its home${Array.isArray(a.home) ? ` as ${a.home.join(' or ')}` : ''}`}</li>}
        {(a.audiences ?? []).map((id) => (
          <li key={id}>the {id} audience</li>
        ))}
        {(a.grants ?? []).map((g, i) => (
          <li key={i}>
            {g.path ? `${g.path}${g.field ? `.${g.field}` : ''} is one of ` : ''}
            {g.values.join(', ')}
          </li>
        ))}
      </ul>
    </div>
  )
}
