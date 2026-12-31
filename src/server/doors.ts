// The doors a visitor may open: every route the hub answers with nobody signed
// in. Everything else is shut before it runs, whether its route thought of it
// or not, so a new route is refused to a visitor until it is written here with
// why. `abuse.test.ts` walks every route the hub has and holds it to this list.

import type { Context, MiddlewareHandler } from 'hono'
import { matchedRoutes } from 'hono/route'
import type { AppEnv, Surface } from './auth.ts'
import type { Logger } from './log.ts'
import { recordRefusal } from './metrics.ts'

export interface Door {
  method: string
  /** The route's own pattern, as the app declares it. */
  path: string
  /** Why somebody nobody knows may open it. */
  why: string
  /** The one surface it is open on; both when it names none. */
  surface?: Surface
}

/** Every path no other route answers, which the web app's page stands behind. */
const PAGE = '/*'

export const VISITOR_DOORS: readonly Door[] = [
  { method: 'GET', path: '/healthz', why: 'the platform asks whether the process answers' },
  { method: 'GET', path: '/readyz', why: 'the platform asks whether to send it traffic' },
  { method: 'GET', path: '/v1/openapi.json', why: 'the spec says how to call the hub and nothing of what it holds' },
  { method: 'GET', path: '/v1/sign-in', why: 'an app reads where a person signs in before it has a token' },
  { method: 'GET', path: '/.well-known/oauth-protected-resource', why: 'an agent finds where to sign its person in' },
  { method: 'GET', path: '/.well-known/oauth-protected-resource/mcp', why: 'an agent finds where to sign its person in' },
  { method: 'GET', path: '/.well-known/oauth-authorization-server', why: 'an agent finds how the hub signs a person in' },
  { method: 'GET', path: '/.well-known/oauth-authorization-server/*', why: 'an agent finds how the hub signs a person in' },
  { method: 'POST', path: '/oauth/register', why: 'an app names itself before anyone signed in; it gains nothing until a person approves it' },
  { method: 'POST', path: '/oauth/token', why: 'the code or the refresh token it carries is what lets it in' },
  { method: 'GET', path: '/oauth/authorize', surface: 'machine', why: 'answers that there is no approval page on this port' },
  { method: 'POST', path: '/oauth/authorize', surface: 'machine', why: 'answers that there is no approval page on this port' },
  { method: 'GET', path: '/', why: 'the page itself, or on the machine port the way to the spec; what the page shows is read signed in' },
  { method: 'GET', path: PAGE, why: 'the built page and its files, which hold nothing of the estate' },
]

type Matched = { method: string; path: string }

const listed = (surface: Surface, route: Matched): boolean => VISITOR_DOORS.some((d) => d.method === route.method && d.path === route.path && (!d.surface || d.surface === surface))

/**
 * Whether a visitor may open what a request ends at. Every route that would
 * answer it must be on the list: a middleware mounted over many paths answers
 * nothing itself, and the page's own pattern matches every path, so it counts
 * only where nothing else does and the page is what is served there.
 */
export function visitorMayOpen(surface: Surface, path: string, matched: Matched[], servesPage: (surface: Surface, path: string) => boolean): boolean {
  const answers = matched.filter((r) => !(r.method === 'ALL' && r.path.endsWith('*')) && r.path !== PAGE)
  if (answers.length) return answers.every((r) => listed(surface, r))
  // An agent's host asks for papers the hub does not have and must hear that they are not there, not that it must sign in.
  if (path.startsWith('/.well-known/')) return true
  return servesPage(surface, path)
}

/** Asks who is calling before any route runs, unless the route is a visitor's to open. */
export function doorkeeper(auth: MiddlewareHandler<AppEnv>, servesPage: (surface: Surface, path: string) => boolean): MiddlewareHandler<AppEnv> {
  return (c, next) => (visitorMayOpen(c.env.surface, c.req.path, matchedRoutes(c), servesPage) ? next() : auth(c, next))
}

/**
 * Refuses a change another site's page sends in a signed-in browser. The
 * login proxy's cookie goes along with such a request, so who is calling is
 * no proof they meant it. A browser says where a request came from; a caller
 * that says nothing is no browser page. Machines carry a token no page has.
 */
export function ownPageOnly(publicUrl: string, log: Logger): MiddlewareHandler<AppEnv> {
  const own = new URL(publicUrl).origin
  const foreign = (c: Context<AppEnv>): string | null => {
    const site = c.req.header('sec-fetch-site')
    if (site) return site === 'same-origin' || site === 'none' ? null : site
    const origin = c.req.header('origin')
    return origin && origin !== own ? origin : null
  }
  return async (c, next) => {
    if (c.env.surface !== 'session' || c.req.method === 'GET' || c.req.method === 'HEAD') return next()
    const from = foreign(c)
    if (!from) return next()
    recordRefusal('cross_site')
    log.warn('refused: a change sent from another site', { from: from.slice(0, 200), method: c.req.method, path: c.req.path, address: c.get('address') })
    return c.json({ error: 'This change came from another site. Open the hub and make it there' }, 403)
  }
}

/** What every answer tells a browser: who may frame the page, to take a file as what it says it is, and to say nothing of where a person was. */
export function pageHeaders(vantageUrl: string | undefined): MiddlewareHandler<AppEnv> {
  const framedBy = ["'self'", ...(vantageUrl ? [new URL(vantageUrl).origin] : [])].join(' ')
  const headers = { 'content-security-policy': `frame-ancestors ${framedBy}; base-uri 'self'; object-src 'none'`, 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' }
  return async (c, next) => {
    await next()
    // A page that says more of itself, as the approval page does, is taken at its word.
    for (const [name, value] of Object.entries(headers)) if (!c.res.headers.has(name)) c.res.headers.set(name, value)
  }
}
