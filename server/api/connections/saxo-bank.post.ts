// Saxo Bank OpenAPI proxy. Saxo's gateway serves no CORS headers for our origin
// (verified by probe: even the 401s come back bare), so the client forwards
// requests here with the user's own bearer token — in v1 that is the 24-hour
// token the Saxo developer portal hands out for the SIM environment (a full
// OAuth code flow is a later step). The token transits this route but is never
// persisted server-side.
//
// Hosts: SIM gateway.saxobank.com/sim/openapi, live gateway.saxobank.com/openapi.
// Saxo throttles per app/session and answers 429 + X-RateLimit-* headers; the
// client's poll loop treats 429 as transient and backs off, so this route just
// forwards the status untouched.

import { proxyErrorResponse } from '../../utils/proxyError'

interface SaxoProxyBody {
  /** Saxo bearer token (24h SIM token from the developer portal). */
  apiKey?: string
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST']
// Portfolio reads, instrument lookup, charts and order placement only.
const ALLOWED_PREFIXES = ['/port/v1/', '/ref/v1/', '/chart/v3/', '/trade/v2/']

const BASE: Record<'practice' | 'live', string> = {
  practice: 'https://gateway.saxobank.com/sim/openapi',
  live: 'https://gateway.saxobank.com/openapi'
}

export default defineEventHandler(async (event) => {
  const body = await readBody<SaxoProxyBody>(event)
  const token = body?.apiKey?.trim()
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!token) throw createError({ statusCode: 400, statusMessage: 'Missing Saxo access token' })
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Saxo path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${BASE[environment]}${path}${qs.toString() ? `?${qs}` : ''}`

  try {
    return await $fetch<unknown>(url, {
      method: method as 'GET' | 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: method === 'GET' ? undefined : (body?.body ?? {})
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Saxo'))
  }
})
