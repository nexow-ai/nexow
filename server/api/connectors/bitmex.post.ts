// BitMEX REST proxy. BitMEX serves no CORS headers for our origin, so EVERY REST
// call is forwarded here — public market data (unsigned) and signed account /
// position / order endpoints alike. SIGNED requests carry an HMAC-SHA256
// `api-signature` over `verb + path + expires + body` using the user's secret;
// the secret transits this route but is never persisted server-side. Routes by
// environment (practice/testnet | live); see server/utils/bitmex.ts for the
// base-URL matrix and signer. Live public market data is read browser-side over
// the WebSocket (no CORS preflight) — that path never touches this proxy.

import { bitmexBaseUrl, signRequest } from '../../utils/bitmex'
import { cachedProxyFetch, PUBLIC_READ_TTL_MS } from '../../utils/proxyCache'

interface BitmexProxyBody {
  apiKey?: string
  secret?: string
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
  /** Sign + send credentials (default). Set false for public endpoints. */
  signed?: boolean
}

const ALLOWED_METHODS = ['GET', 'POST', 'DELETE']

export default defineEventHandler(async (event) => {
  const body = await readBody<BitmexProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const reqPath = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()
  const signed = body?.signed !== false

  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  // All BitMEX REST lives under /api/v1/. Anything else (or a traversal attempt)
  // is rejected before we ever sign or call upstream.
  if (!reqPath.startsWith('/api/v1/') || reqPath.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid BitMEX path' })
  }
  if (signed && (!apiKey || !secret)) {
    throw createError({ statusCode: 400, statusMessage: 'Missing BitMEX API key or secret' })
  }

  // Build the path + query string once: the signature must cover the EXACT path
  // (incl. query) that we request, or BitMEX rejects it as a signature mismatch.
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const pathWithQuery = qs.toString() ? `${reqPath}?${qs}` : reqPath

  // Sign the exact body string we send. BitMEX wants JSON bodies; serialize once
  // so the signature and the wire bytes are guaranteed identical.
  const hasBody = method !== 'GET' && body?.body != null
  const dataStr = hasBody ? JSON.stringify(body?.body) : ''

  const headers: Record<string, string> = { Accept: 'application/json' }
  if (hasBody) headers['Content-Type'] = 'application/json'
  if (signed) {
    // expires: a UNIX timestamp (seconds) a short window ahead, to tolerate clock
    // skew and request latency without leaving a long-lived signed request valid.
    const expires = Math.floor(Date.now() / 1000) + 60
    headers['api-key'] = apiKey!
    headers['api-expires'] = String(expires)
    headers['api-signature'] = signRequest(secret!, method, pathWithQuery, expires, dataStr)
  }

  const url = `${bitmexBaseUrl(environment)}${pathWithQuery}`

  const upstream = () =>
    $fetch(url, {
      method: method as 'GET' | 'POST' | 'DELETE',
      headers,
      // Pass the already-serialized string so the wire body matches what we signed.
      body: hasBody ? dataStr : undefined
    })

  try {
    // Public (unsigned GET) market data is identical for every caller — coalesce +
    // briefly cache to spare the shared egress IP. Signed calls bypass entirely.
    if (!signed && method === 'GET') {
      return await cachedProxyFetch({
        key: `bitmex:${environment}:${pathWithQuery}`,
        ttlMs: PUBLIC_READ_TTL_MS,
        fetch: upstream
      })
    }
    return await upstream()
  } catch (err: unknown) {
    const e = err as {
      statusCode?: number
      status?: number
      data?: { error?: { message?: string; name?: string } }
      message?: string
    }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage = e.data?.error?.message || e.message || 'BitMEX request failed'
    throw createError({ statusCode, statusMessage })
  }
})
