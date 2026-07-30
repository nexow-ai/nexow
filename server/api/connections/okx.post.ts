// OKX REST proxy — SIGNED (account / positions / trading) calls only. Public
// market data is CORS-open and read browser-direct (see the okx adapter), so this
// route exists purely because private endpoints need an HMAC-SHA256 signature
// over timestamp + method + path + body using the secret key — signing in the
// browser would put the raw secret in browser-reachable JS. The client forwards
// signed calls here with its own key + secret + passphrase, which transit this
// route but are never persisted (or logged) server-side.
//
// Demo trading ('practice') is OKX's simulated-trading mode: same host, same
// signature, plus an `x-simulated-trading: 1` header. OKX answers HTTP 200 with
// an envelope { code, msg, data } — a non-'0' code is a venue-level failure, and
// trade endpoints additionally carry per-order sCode/sMsg inside data[0]; both
// are turned into a thrown createError so every caller gets a rejected promise.

import { OKX_BASE_URL, okxAuthMessage, okxSign, okxTimestamp } from '../../utils/okx'
import { proxyErrorResponse } from '../../utils/proxyError'

interface OkxProxyBody {
  apiKey?: string
  secret?: string
  passphrase?: string
  /** 'practice' (demo / simulated trading) or 'live'. */
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  /** JSON body for POST. */
  body?: unknown
  method?: string
}

interface OkxEnvelope {
  code?: string
  msg?: string
  data?: { sCode?: string; sMsg?: string }[]
}

const ALLOWED_METHODS = ['GET', 'POST']
// Everything this proxy serves is a private account/trading read or write; public
// market data never routes here (it's browser-direct).
const ALLOWED_PREFIXES = ['/api/v5/account/', '/api/v5/trade/']

export default defineEventHandler(async (event) => {
  const body = await readBody<OkxProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const passphrase = body?.passphrase?.trim()
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!apiKey || !secret || !passphrase) {
    throw createError({ statusCode: 400, statusMessage: 'Missing OKX API key, secret or passphrase' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid OKX path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const requestPath = qs.toString() ? `${path}?${qs}` : path
  // The signature binds to the EXACT body string sent, so serialize once and use
  // that same string for both the signature and the request.
  const jsonBody = method === 'POST' ? JSON.stringify(body?.body ?? {}) : ''

  const timestamp = okxTimestamp()
  const headers: Record<string, string> = {
    'OK-ACCESS-KEY': apiKey,
    'OK-ACCESS-SIGN': okxSign(okxAuthMessage(timestamp, method, requestPath, jsonBody), secret),
    'OK-ACCESS-TIMESTAMP': timestamp,
    'OK-ACCESS-PASSPHRASE': passphrase,
    'Content-Type': 'application/json'
  }
  if (body?.environment !== 'live') headers['x-simulated-trading'] = '1'

  let res: OkxEnvelope
  try {
    res = await $fetch<OkxEnvelope>(`${OKX_BASE_URL}${requestPath}`, {
      method: method as 'GET' | 'POST',
      headers,
      body: method === 'POST' ? jsonBody : undefined
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'OKX'))
  }

  // OKX reports failures inside a 200 envelope: code !== '0' at the top level, and
  // per-order sCode/sMsg inside data[0] for the trade endpoints.
  if (res?.code && res.code !== '0') {
    const detail = res.data?.find((d) => d.sCode && d.sCode !== '0')?.sMsg
    throw createError({ statusCode: 400, statusMessage: detail || res.msg || `OKX error ${res.code}` })
  }
  return res
})
