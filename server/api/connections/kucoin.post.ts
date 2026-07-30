// KuCoin REST proxy — public market data AND signed account/trading calls.
// KuCoin serves no `Access-Control-Allow-Origin` for our origin on ANY endpoint
// (verified — even the public candles and the bullet-public WebSocket-token POST
// are CORS-blocked), so like Kraken even keyless market data can't be read
// browser-direct: it routes here unsigned. SIGNED endpoints add the v2/v3
// signature headers (HMAC-SHA256 base64 over timestamp + method + endpoint +
// body, plus the secret-signed passphrase) computed in server/utils/kucoin.ts;
// the client forwards those with its own key + secret + passphrase, which
// transit this route but are never persisted (or logged) server-side.
//
// KuCoin answers with an envelope { code, msg, data } where '200000' is success
// (failures often still arrive as HTTP 200); a non-success code is turned into a
// thrown createError and the caller receives `data` unwrapped, like the Kraken
// proxy returns `result`.

import { KUCOIN_BASE_URL, kucoinAuthMessage, kucoinPassphrase, kucoinSign } from '../../utils/kucoin'
import { cachedProxyFetch, PUBLIC_READ_TTL_MS } from '../../utils/proxyCache'
import { proxyErrorResponse } from '../../utils/proxyError'

interface KucoinProxyBody {
  apiKey?: string
  secret?: string
  passphrase?: string
  path?: string
  query?: Record<string, string | number>
  /** JSON body for POST. */
  body?: unknown
  method?: string
  /** Sign + send credentials (default). Set false for public endpoints. */
  signed?: boolean
}

interface KucoinEnvelope {
  code?: string
  msg?: string
  data?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST']
// Public market data lives under /api/v1/market/; the signed surface is the
// account + order endpoints the adapter uses.
const PUBLIC_PREFIXES = ['/api/v1/market/']
const SIGNED_PREFIXES = ['/api/v1/accounts', '/api/v1/orders']

export default defineEventHandler(async (event) => {
  const body = await readBody<KucoinProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const passphrase = body?.passphrase?.trim()
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()
  const signed = body?.signed !== false

  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  const prefixes = signed ? SIGNED_PREFIXES : PUBLIC_PREFIXES
  if (!prefixes.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid KuCoin path' })
  }
  if (signed && (!apiKey || !secret || !passphrase)) {
    throw createError({ statusCode: 400, statusMessage: 'Missing KuCoin API key, secret or passphrase' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const endpoint = qs.toString() ? `${path}?${qs}` : path
  const url = `${KUCOIN_BASE_URL}${endpoint}`

  /** Run the request and unwrap the KuCoin envelope, throwing on failure codes. */
  const run = async (headers?: Record<string, string>, jsonBody?: string): Promise<unknown> => {
    let res: KucoinEnvelope
    try {
      res = await $fetch<KucoinEnvelope>(url, {
        method: method as 'GET' | 'POST',
        headers,
        body: method === 'POST' ? jsonBody : undefined
      })
    } catch (err: unknown) {
      throw createError(proxyErrorResponse(err, 'KuCoin'))
    }
    if (res?.code && res.code !== '200000') {
      throw createError({ statusCode: 400, statusMessage: res.msg || `KuCoin error ${res.code}` })
    }
    return res?.data ?? {}
  }

  // Public (unsigned GET) market data is identical for every caller — coalesce +
  // briefly cache it to spare the shared egress IP. The URL carries path + query
  // only (no credential), so it's a safe, complete cache key.
  if (!signed && method === 'GET') {
    return cachedProxyFetch({ key: `kucoin:${url}`, ttlMs: PUBLIC_READ_TTL_MS, fetch: () => run() })
  }

  // Signed — per-caller, never cached. The signature binds to the EXACT body
  // string sent, so serialize once and use that same string for both.
  const jsonBody = method === 'POST' ? JSON.stringify(body?.body ?? {}) : ''
  const timestamp = String(Date.now())
  const headers: Record<string, string> = {
    'KC-API-KEY': apiKey!,
    'KC-API-SIGN': kucoinSign(kucoinAuthMessage(timestamp, method, endpoint, jsonBody), secret!),
    'KC-API-TIMESTAMP': timestamp,
    'KC-API-PASSPHRASE': kucoinPassphrase(passphrase!, secret!),
    'KC-API-KEY-VERSION': '2',
    'Content-Type': 'application/json'
  }
  return run(headers, jsonBody)
})
