// Explain with Sprout on a run that waits with a plan. Vantage owns Sprout:
// it writes the words, keeps them while the facts hold, and says who may have
// them. The hub tells it the change as the reader's own page shows it, asked
// as that person with the delegate named `vantage`, and draws the answer.
// With no such delegate nothing is shown, and a Vantage that is down takes
// nothing from the approval: it is read and decided as before.

import { z } from 'zod'
import type { ExplainResponse } from '../shared/api.ts'
import { askWords } from '../shared/asker.ts'
import { plannedInput } from '../shared/input-kinds.ts'
import { addressKey, type ActionRun, type PersonShown } from '../shared/model.ts'
import { isPlanned, withNames, type Planned, type PlannedThing } from '../shared/planned.ts'
import type { RunWork } from '../shared/run-work.ts'
import { WORK_NAMES_MAX } from '../shared/run-work.ts'
import type { Actions } from './actions.ts'
import { approvalKey } from './approvals.ts'
import { BehalfError, hasOwnSignIn, needsOwnSignIn, type Behalf } from './behalf.ts'
import type { Logger } from './log.ts'
import { fetchTimed } from './metrics.ts'

/** The delegate of `AUTH_DELEGATES` that names the estate's Vantage, and where on it an approval is explained. */
const VANTAGE = 'vantage'
const EXPLAIN = '/api/v1/approvals/explain'

/** Reading the facts takes a moment; the writing itself is asked after, never waited on. */
const WAIT_MS = 20_000

const NOT_ANSWERED = 'Vantage did not answer, so Sprout cannot explain this now. Nothing on the page changed.'

/** Why there are no words. The message is said on the page. */
export class ExplainError extends Error {
  readonly status: 403 | 502
  constructor(message: string, status: 403 | 502) {
    super(message)
    this.status = status
  }
}

/** A link opens only a web page. */
const Words = z.array(z.union([z.string(), z.object({ title: z.string(), url: z.string().regex(/^https?:\/\//i) })]))
const Answer = z.object({
  said: z.object({ lead: Words, pick: Words }).optional(),
  at: z.string().optional(),
  ask: z.string().optional(),
  failed: z.literal(true).optional(),
  more: z.string().regex(/^https?:\/\//i).optional(),
})

export interface ExplainsDeps {
  behalf: Behalf
  actions: Pick<Actions, 'get' | 'roundsOf'>
  publicUrl: string
  log: Logger
}

/** A run as its reader sees it: the run, the work it names, and the people it names. */
export type RunRead = ActionRun & { workFound?: RunWork; people?: Record<string, PersonShown> }

export class Explains {
  private readonly deps: ExplainsDeps
  private readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>

  constructor(deps: ExplainsDeps, fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetchTimed('vantage', url, init)) {
    this.deps = deps
    this.fetchImpl = fetchImpl
  }

  /** Whether `person` may be shown the line on this run. Whether Sprout is open to them is Vantage's to say, once it is asked. */
  offered(run: ActionRun, person: string): boolean {
    return run.state === 'awaiting' && !!this.at() && hasOwnSignIn(person) && !!this.planOf(run)
  }

  /** The words that still hold for this run, or with `press`, words written now when none do. */
  async explain(run: RunRead, person: string, press: boolean): Promise<ExplainResponse> {
    const planned = this.planOf(run)
    if (run.state !== 'awaiting' || !planned) throw new ExplainError('Sprout explains a run that waits for approval and carries a plan', 403)
    const change = changeOf(run, planned, this.deps.actions.get(run.action)?.title ?? run.action)
    const first = (await this.deps.actions.roundsOf(run.id))?.first ?? run.id
    const page = `${this.deps.publicUrl.replace(/\/+$/, '')}/actions/runs/${encodeURIComponent(run.id)}`
    return this.call(person, '', { method: 'POST', body: JSON.stringify({ key: approvalKey('run', first), press, page, change }) }, { run: run.id, press })
  }

  /** How one write stands. */
  async again(run: ActionRun, person: string, ask: string): Promise<ExplainResponse> {
    return this.call(person, `/${encodeURIComponent(ask)}`, { method: 'GET' }, { run: run.id })
  }

  private at(): string | null {
    return this.deps.behalf.place(VANTAGE, EXPLAIN)
  }

  private planOf(run: ActionRun): Planned | null {
    const name = plannedInput(this.deps.actions.get(run.action)?.inputs)
    const value = name ? run.inputs[name] : null
    return isPlanned(value) ? withNames(value, run.plannedNames) : null
  }

  private async call(person: string, path: string, init: RequestInit, about: Record<string, unknown>): Promise<ExplainResponse> {
    const { log, behalf } = this.deps
    const at = this.at()
    if (!at) throw new ExplainError('This hub is not set up to ask Sprout', 403)
    needsOwnSignIn(person, 'Asking Sprout')
    let token: string
    try {
      token = await behalf.tokenFor(VANTAGE, person, at + path)
    } catch (error) {
      if (!(error instanceof BehalfError)) throw error
      log.warn('Sprout was not asked: the hub holds no sign-in to ask it as this person', { user: person, reason: error.message, ...about })
      throw new ExplainError('Sprout is asked as you, and this request carries no sign-in of yours to ask it with', 403)
    }
    let res: Response
    let body: unknown
    try {
      res = await this.fetchImpl(at + path, { ...init, headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) })
      body = await res.json().catch(() => null)
    } catch (error) {
      log.warn('Vantage did not answer for Sprout', { user: person, error: String(error), ...about })
      throw new ExplainError(NOT_ANSWERED, 502)
    }
    if (!res.ok) {
      const said = (body as { error?: unknown } | null)?.error
      log.warn('Vantage refused to explain a run', { user: person, status: res.status, said, ...about })
      // Who may have Sprout is Vantage's to say, so its no is a no here; anything else is Vantage not answering.
      if (res.status === 403 || res.status === 404) throw new ExplainError(typeof said === 'string' ? said : 'Sprout is not open to you', 403)
      throw new ExplainError(res.status === 429 && typeof said === 'string' ? said : NOT_ANSWERED, 502)
    }
    const read = Answer.safeParse(body)
    if (!read.success) {
      log.warn('Vantage answered for Sprout in a shape the hub does not read', { user: person, problems: read.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`), ...about })
      throw new ExplainError(NOT_ANSWERED, 502)
    }
    log.info('Sprout asked to explain a run', { user: person, state: read.data.said ? 'said' : read.data.ask ? 'writing' : read.data.failed ? 'failed' : 'none kept', ...about })
    return read.data as ExplainResponse
  }
}

/** The change as the reader's page tells it: no thing's own text and no id, which the words never need. */
function changeOf(run: RunRead, planned: Planned, title: string) {
  const why = run.why ?? planned.why
  const named = (by: string) => run.people?.[addressKey(by)]?.title ?? by
  // The names whoever asked gave, then what the catalog calls the work, since a name may be an id there.
  const work = [...new Set([...(run.work ?? []), ...(run.workFound?.items ?? []).map((i) => i.title)])].slice(0, WORK_NAMES_MAX)
  const thing = ({ id: _, entity: __, ...t }: PlannedThing): PlannedThing => t
  const on = run.entityTitle ?? run.entity?.key
  return {
    title: `${title}${on ? ` on ${on}` : ''}`,
    ...(why ? { why } : {}),
    asker: askWords(run, named),
    work,
    planned: {
      ...planned,
      items: planned.items.map(({ code: _, access, ...i }) => ({ ...i, ...(access ? { access: { ...access, who: thing(access.who), on: thing(access.on) } } : {}) })),
      ...(planned.edits ? { edits: planned.edits.map(({ code: _, ...e }) => e) } : {}),
    } satisfies Planned,
  }
}
