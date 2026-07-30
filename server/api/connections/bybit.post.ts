// Bybit V5 REST proxy — SIGNED (account / positions / trading) calls only.
// Public market data is CORS-open for GET and read browser-direct (see the bybit
// adapter), so this route exists purely because private endpoints need an
// HMAC-SHA256 signature over timestamp + apiKey + recvWindow + payload using the
// secret key — signing in the browser would put the raw secret in
// browser-reachable JS. The client forwards signed calls here with its own key +
// secret, which transit this route but are never persisted (or logged)
// server-side. The demo trading service is a separate host (api-demo.bybit.com)
// with its own keys; `environment` selects it.
//
// Bybit answers HTTP 200 with an envelope { retCode, retMsg, result } — a
// non-zero retCode is a failure and is turned into a thrown createError so every
// caller gets a rejected promise, like the other connector proxies.

import { bybitAuthPayload, bybitBaseUrl, bybitSign } from '../../utils/bybit'
import { proxyErrorResponse } from '../../utils/proxyError'

interface BybitProxyBody {
  apiKey?: string
  secret?: string
  /** 'practice' (demo trading) or 'live'. */
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  /** JSON body for POST. */
  body?: unknown
  method?: string
}

interface BybitEnvelope {
  retCode?: number
  retMsg?: string
  result?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST']
// Private account/position/order surface only; public market data never routes
// here (it's browser-direct).
const ALLOWED_PREFIXES = ['/v5/account/', '/v5/position/', '/v5/order/', '/v5/execution/']
const RECV_WINDOW = '5000'

export default defineEventHandler(async (event) => {
  const body = await readBody<BybitProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!apiKey || !secret) throw createError({ statusCode: 400, statusMessage: 'Missing Bybit API key or secret' })
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Bybit path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  // The signature binds to the exact payload sent: the query string for GET, the
  // raw JSON body string for POST — so serialize once and send that same string.
  const queryString = qs.toString()
  const jsonBody = method === 'POST' ? JSON.stringify(body?.body ?? {}) : ''
  const payload = method === 'POST' ? jsonBody : queryString

  const timestamp = String(Date.now())
  const headers: Record<string, string> = {
    'X-BAPI-API-KEY': apiKey,
    'X-BAPI-TIMESTAMP': timestamp,
    'X-BAPI-RECV-WINDOW': RECV_WINDOW,
    'X-BAPI-SIGN': bybitSign(bybitAuthPayload(timestamp, apiKey, RECV_WINDOW, payload), secret),
    'Content-Type': 'application/json'
  }

  const url = `${bybitBaseUrl(body?.environment)}${path}${queryString ? `?${queryString}` : ''}`
  let res: BybitEnvelope
  try {
    res = await $fetch<BybitEnvelope>(url, {
      method: method as 'GET' | 'POST',
      headers,
      body: method === 'POST' ? jsonBody : undefined
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Bybit'))
  }

  // Bybit reports failures inside a 200 envelope: retCode 0 is success.
  if (res?.retCode !== 0) {
    throw createError({ statusCode: 400, statusMessage: res?.retMsg || `Bybit error ${res?.retCode ?? 'unknown'}` })
  }
  return res
})
