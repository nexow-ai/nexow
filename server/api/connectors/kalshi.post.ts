// Kalshi Trade API v2 REST proxy. Kalshi serves no CORS headers for our origin,
// AND every private request must be signed with the user's RSA private key — so
// the client forwards calls here with its key id + private key. Credentials
// transit this route but are never persisted server-side; the RSA-PSS signature is
// computed here (server/utils/kalshi.ts), keeping the raw private key off the wire
// to anyone but Kalshi.
//
// Public market-data endpoints (/series, /events, /markets) are called unsigned
// (signed: false); everything under /portfolio is signed. Every path lives under
// /trade-api/v2, and the signature binds to METHOD + path (never the query string).

import { kalshiAuthMessage, kalshiBaseUrl, kalshiSign, KALSHI_PATH_PREFIX } from '../../utils/kalshi'
import { cachedProxyFetch, PUBLIC_READ_TTL_MS } from '../../utils/proxyCache'

interface KalshiProxyBody {
  apiKey?: string
  /** RSA private key (PEM). Required for signed calls. */
  secret?: string
  /** 'demo' | 'live' (or the normalized 'practice'); selects the host. */
  environment?: string
  path?: string
  query?: Record<string, string | number>
  method?: string
  /** JSON body for POST/DELETE. */
  body?: unknown
  /** Sign + send credentials. Default true; set false for public endpoints. */
  signed?: boolean
}

const ALLOWED_METHODS = ['GET', 'POST', 'DELETE']

export default defineEventHandler(async (event) => {
  const body = await readBody<KalshiProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()
  const signed = body?.signed !== false

  if (!path.startsWith(`${KALSHI_PATH_PREFIX}/`) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Kalshi path' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (signed && (!apiKey || !secret)) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Kalshi API key id or private key' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${kalshiBaseUrl(body?.environment)}${path}${qs.toString() ? `?${qs}` : ''}`

  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
  if (signed) {
    // The signature binds to METHOD + the path WITHOUT the query string.
    const timestamp = String(Date.now())
    let signature: string
    try {
      signature = kalshiSign(secret!, kalshiAuthMessage(timestamp, method, path))
    } catch {
      throw createError({ statusCode: 400, statusMessage: 'Invalid Kalshi private key' })
    }
    headers['KALSHI-ACCESS-KEY'] = apiKey!
    headers['KALSHI-ACCESS-TIMESTAMP'] = timestamp
    headers['KALSHI-ACCESS-SIGNATURE'] = signature
  }

  const upstream = () =>
    $fetch(url, {
      method: method as 'GET' | 'POST' | 'DELETE',
      headers,
      body: method === 'GET' ? undefined : (body?.body ?? {})
    })

  try {
    // Public (unsigned GET) market data is identical for every caller — coalesce +
    // briefly cache to spare the shared egress IP. The URL carries host + path +
    // query only (no credential), so it's a safe, complete cache key. Signed calls
    // (/portfolio) bypass entirely.
    if (!signed && method === 'GET') {
      return await cachedProxyFetch({ key: `kalshi:${url}`, ttlMs: PUBLIC_READ_TTL_MS, fetch: upstream })
    }
    return await upstream()
  } catch (err: unknown) {
    const e = err as {
      statusCode?: number
      status?: number
      data?: { message?: string; error?: { message?: string } }
      message?: string
    }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage = e.data?.error?.message || e.data?.message || e.message || 'Kalshi request failed'
    throw createError({ statusCode, statusMessage })
  }
})
