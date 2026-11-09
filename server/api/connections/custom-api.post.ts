// The proxy behind ctx.data.customApi(): GETs a path against a USER-CONFIGURED base
// URL (a 'custom_api' connection's own meta.baseUrl), with whatever header/bearer/
// query auth that connection was set up with attached here, server-side.
//
// This is the first connector proxy in this codebase where the UPSTREAM HOST is
// caller-influenced rather than fixed in code (contrast massive.post.ts /
// trading-economics.post.ts, whose BASE_URL is a hardcoded constant and whose only
// caller-controlled input is `path`, checked against a path allow-list — a
// fixed-host allow-list makes no sense here). So the security boundary shifts
// entirely to SSRF-style host validation: parseOpenHttpUrl, the SAME checks
// ctx.data.http() already enforces (https-only, no private/loopback/metadata
// hosts, no embedded credentials), applied to the FULLY RESOLVED url on every
// request — a connect-time-only check would be bypassable through `path`, which
// this route receives fresh on every call.
//
// Auth is human-configured (the connect form), never widget-code-supplied: the
// body carries authType/authHeaderName/authQueryParam/apiKey from the CONNECTION,
// and `path`/`params` from the widget. Generated code never sets a header or picks
// an auth mechanism — that is what keeps this from being "attacker-authored code
// injects arbitrary headers" despite the header VALUE flowing through here.
//
// GET-only in v1 — see app/connections/providers/custom-api.ts for why.
// DNS-rebinding note: parseOpenHttpUrl validates the hostname/IP literal but does
// not pin DNS resolution, same residual risk ctx.data.http() already carries
// (its own comment: "the platform's egress rules are the backstop for that").
// Consistent with the app's existing posture elsewhere, not newly introduced here.

import type { H3Event } from 'h3'
import { OpenHttpError, parseOpenHttpUrl } from '../../utils/openHttp'
import { firstPartyHostnames } from '~/widgets/pwa/origin'

const MAX_BODY_BYTES = 512 * 1024
const TIMEOUT_MS = 10_000
const ALLOWED_AUTH_TYPES = new Set(['none', 'header', 'bearer', 'query'])

const REQUEST_HEADERS = {
  accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
  'user-agent': 'nexow-widget-proxy/1.0 (+https://nexow.ai)'
}

interface CustomApiProxyBody {
  baseUrl?: string
  authType?: string
  authHeaderName?: string
  authQueryParam?: string
  apiKey?: string
  path?: string
  params?: Record<string, string>
}

/** Concatenate (never WHATWG-resolve) the base + path: `new URL(path, base)`
 *  treats a leading-`//` or absolute path specially and can walk to a different
 *  origin (`new URL('//evil.com/x', 'https://good.com')` → `https://evil.com/x`).
 *  Plain string concatenation of an already-validated `/`-rooted, `..`-free path
 *  onto a trimmed base cannot leave the base's own origin. */
function buildUpstreamUrl(baseUrl: string, path: string, params: Record<string, string>): URL {
  const trimmedBase = baseUrl.replace(/\/+$/, '')
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) qs.set(k, v)
  const query = qs.toString()
  return parseOpenHttpUrl(trimmedBase + path + (query ? `?${query}` : ''))
}

/** Hosts a custom API connection must never be able to point at — this is a
 *  connector proxy, not a way for sandboxed widget code to pivot into our own
 *  privileged first-party endpoints (the app's own origin, the Supabase project). */
function firstPartyHosts(event: H3Event): Set<string> {
  const hosts = new Set<string>()
  try {
    // Both names of this deployment: a widget app runs on the sibling host, and the main
    // host must stay out of reach from there too.
    for (const host of firstPartyHostnames(getRequestURL(event).hostname)) hosts.add(host)
  } catch {
    // No request URL in this context (unit tests) — nothing to add.
  }
  try {
    const supabaseUrl = (useRuntimeConfig(event).public as { supabase?: { url?: string } } | undefined)?.supabase?.url
    if (supabaseUrl) hosts.add(new URL(supabaseUrl).hostname.toLowerCase())
  } catch {
    // Supabase config absent/malformed outside a real Nuxt app context.
  }
  return hosts
}

async function readCappedBody(res: Response): Promise<{ status: number; data: unknown; text: string }> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY_BYTES) {
    throw new OpenHttpError('That response is too large for a widget to load', 413)
  }
  const raw = await res.text()
  const text = raw.length > MAX_BODY_BYTES ? raw.slice(0, MAX_BODY_BYTES) : raw
  let data: unknown = null
  try {
    data = JSON.parse(text)
  } catch {
    data = null
  }
  return { status: res.status, data, text }
}

export default defineEventHandler(async (event) => {
  const body = await readBody<CustomApiProxyBody>(event)
  const baseUrl = (body?.baseUrl ?? '').trim()
  const path = (body?.path ?? '').trim()
  const authType = ALLOWED_AUTH_TYPES.has(body?.authType ?? '') ? (body!.authType as string) : 'none'
  const authHeaderName = (body?.authHeaderName ?? '').trim()
  const authQueryParam = (body?.authQueryParam ?? '').trim()
  const apiKey = (body?.apiKey ?? '').trim()

  if (!baseUrl) throw createError({ statusCode: 400, statusMessage: 'Missing base URL' })
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('..') || path.includes('://')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid path' })
  }

  const params: Record<string, string> = {}
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    // The auth query param, if any, is set below FROM THE CONNECTION, not from
    // widget-supplied params — drop a same-named param so it can't be spoofed.
    if (typeof v === 'string' && !(authType === 'query' && k === authQueryParam)) params[k] = v
  }
  if (authType === 'query' && authQueryParam) params[authQueryParam] = apiKey

  let url: URL
  try {
    url = buildUpstreamUrl(baseUrl, path, params)
  } catch (err) {
    if (err instanceof OpenHttpError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw createError({ statusCode: 400, statusMessage: 'Invalid base URL' })
  }
  const blocked = firstPartyHosts(event)
  if (blocked.has(url.hostname.toLowerCase())) {
    throw createError({ statusCode: 400, statusMessage: 'That host is not reachable from a custom API connection' })
  }

  const headers: Record<string, string> = { ...REQUEST_HEADERS }
  if (authType === 'header' && authHeaderName && apiKey) headers[authHeaderName] = apiKey
  if (authType === 'bearer' && apiKey) headers.authorization = `Bearer ${apiKey}`

  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
  try {
    let res = await fetch(url, { method: 'GET', headers, signal: ac.signal, redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) throw new OpenHttpError('The upstream redirected without a destination', 502)
      const next = parseOpenHttpUrl(new URL(location, url).toString())
      if (blocked.has(next.hostname.toLowerCase())) {
        throw new OpenHttpError('That host is not reachable from a custom API connection', 400)
      }
      // Redirect hop: deliberately DROP the auth header/credential — never forward
      // this connection's key to a host the user did not configure it for.
      res = await fetch(next, { method: 'GET', headers: REQUEST_HEADERS, signal: ac.signal, redirect: 'error' })
    }
    const result = await readCappedBody(res)
    return result
  } catch (err) {
    if (err instanceof OpenHttpError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    if (ac.signal.aborted) throw createError({ statusCode: 504, statusMessage: 'The upstream API did not respond in time' })
    throw createError({ statusCode: 502, statusMessage: err instanceof Error ? err.message : 'The request failed' })
  } finally {
    clearTimeout(timer)
  }
})
