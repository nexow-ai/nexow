// Outbound Worker for widget app backends (Workers for Platforms).
//
// Every `fetch()` a user Worker makes — through `ctx.http` or directly — leaves
// its isolate through this Worker instead of the open internet. The dispatcher
// (server/utils/widgetApps/wfpEngine.ts `invoke`) sets two parameters per
// invocation, delivered here as `env`:
//
//   env.allowedHosts  comma-separated hostnames from the manifest's permissions.egress
//   env.deploymentId  the deployment, for the refusal message / logs
//
// Policy, in order: https only; no IP literals (v4 dotted or bracketed v6 — the
// URL parser already normalises 0x7f000001 / 2130706433 to dotted decimal); never
// localhost, single-label names or private-suffix names (.local, .internal, .lan,
// .home.arpa …); never our own surfaces (*.nexow.ai, *.workers.dev) or the
// Supabase project (*.supabase.co / *.supabase.in); and finally the host must be in
// the allow-list (case-insensitive, exact match, no wildcards).
//
// One address is not egress at all: `https://nexow.internal/_wa/*` is the prelude
// calling back into Nexow (`ctx.db`, `ctx.ai`, …). It is handed to the platform
// Worker over this Worker's `HOST` service binding. The callback has to enter the
// platform from HERE rather than from a binding on the user Worker: a Worker called
// through a user Worker's binding runs inside that user Worker's outbound context,
// so the platform's own requests to Supabase came back through this file and were
// refused. Each environment's outbound Worker binds its own platform Worker, so a
// callback reaches the environment that made the invocation and signed its token.
//
// Refused → 403 with a JSON `{ error }` the prelude surfaces verbatim in the run
// log. Allowed → `fetch(request)` as-is: no header rewriting, no credentials, no
// secrets, and no binding but `HOST` — this file must stay pure so it can be
// unit-tested by importing it (test/widgetApps/outboundWorker.test.ts) and reviewed at a glance.
//
// Why both here AND in the prelude's checkEgress (ctx.mjs): the prelude's check
// gives the author a legible error before the request is made, but it only covers
// `ctx.http`; this is the wall a bare `fetch()` hits.

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/

/** Suffixes that never resolve to the public internet. Matched as `host === s` or
 *  `host.endsWith('.' + s)`. */
const PRIVATE_SUFFIXES = Object.freeze([
  'localhost', 'local', 'localdomain', 'internal', 'intranet', 'lan', 'corp', 'home', 'home.arpa',
  'private', 'onion', 'invalid', 'test', 'example'
])

/** Our own and our provider's surfaces. A backend never fetches these directly. */
const OWN_SUFFIXES = Object.freeze(['nexow.ai', 'workers.dev', 'supabase.co', 'supabase.in'])

/** Where the prelude addresses its calls back into Nexow (prelude/index.mjs). */
const HOST_CALLBACK_ORIGIN = 'https://nexow.internal'
const HOST_CALLBACK_PATH = '/_wa/'

/**
 * Whether a request is the prelude calling back into Nexow. Pure, never throws. Only
 * the `_wa/*` routes qualify: they are the ones guarded by the invocation token.
 * @param {string} url
 * @returns {boolean}
 */
export function isHostCallback(url) {
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    return false
  }
  return parsed.origin === HOST_CALLBACK_ORIGIN && parsed.pathname.startsWith(HOST_CALLBACK_PATH)
}

function matchesSuffix(host, suffixes) {
  return suffixes.some((s) => host === s || host.endsWith('.' + s))
}

/**
 * Parse the dispatcher parameter: comma-separated hostnames, lower-cased, trimmed,
 * empties dropped.
 * @param {unknown} raw
 * @returns {Set<string>}
 */
export function parseAllowedHosts(raw) {
  const out = new Set()
  if (typeof raw !== 'string') return out
  for (const part of raw.split(',')) {
    const host = part.trim().toLowerCase()
    if (host) out.add(host)
  }
  return out
}

/**
 * The verdict for one request. Pure: no I/O, never throws.
 * @param {string} url
 * @param {Set<string>} allowed
 * @returns {{ ok: true, host: string } | { ok: false, host: string, reason: string }}
 */
export function checkOutbound(url, allowed) {
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    return { ok: false, host: '', reason: `invalid URL: ${String(url).slice(0, 200)}` }
  }
  const host = parsed.hostname.toLowerCase()
  if (parsed.protocol !== 'https:') {
    return { ok: false, host, reason: `egress to ${host} refused: only https is allowed (got ${parsed.protocol.replace(':', '')}:)` }
  }
  if (!host) return { ok: false, host, reason: 'egress refused: empty host' }
  if (host.startsWith('[') || IPV4_LITERAL.test(host)) {
    return { ok: false, host, reason: `egress to ${host} refused: IP literals are not allowed; declare a hostname in app.json permissions.egress` }
  }
  if (!host.includes('.') || matchesSuffix(host, PRIVATE_SUFFIXES)) {
    return { ok: false, host, reason: `egress to ${host} refused: not a public hostname` }
  }
  if (matchesSuffix(host, OWN_SUFFIXES)) {
    return { ok: false, host, reason: `egress to ${host} refused: Nexow and its providers are reached through ctx, not fetch` }
  }
  if (!allowed.has(host)) {
    return { ok: false, host, reason: `egress to ${host} is not declared in app.json permissions.egress` }
  }
  return { ok: true, host }
}

function refuse(reason, deploymentId) {
  const body = { error: reason }
  if (typeof deploymentId === 'string' && deploymentId) body.deploymentId = deploymentId
  return new Response(JSON.stringify(body), { status: 403, headers: { 'content-type': 'application/json' } })
}

export default {
  /**
   * @param {Request} request
   * @param {{ allowedHosts?: string, deploymentId?: string, HOST?: { fetch: (request: Request) => Promise<Response> } }} env
   */
  async fetch(request, env) {
    if (isHostCallback(request.url)) {
      if (!env?.HOST || typeof env.HOST.fetch !== 'function') {
        return refuse('Nexow is unreachable from this backend: the outbound Worker has no HOST binding', env?.deploymentId)
      }
      return env.HOST.fetch(request)
    }
    const verdict = checkOutbound(request.url, parseAllowedHosts(env?.allowedHosts))
    if (!verdict.ok) return refuse(verdict.reason, env?.deploymentId)
    return fetch(request)
  }
}
