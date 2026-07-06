// Kraken REST proxy — spot AND Futures (Kraken runs them as separate platforms
// with different hosts and signing schemes; `market` selects which). Kraken serves
// no usable `Access-Control-Allow-Origin` for our origin on either, so even keyless
// market data (spot OHLC, Futures charts) can't be read browser-direct — it routes
// here unsigned. SIGNED endpoints add the platform's signature over the request
// using the secret key; the client forwards those with its own key + secret, which
// transit this route but are never persisted server-side. See server/utils/kraken.ts
// for the hosts + signers.
//
// Spot answers HTTP 200 with failures in an `error[]` array; Futures answers with a
// `result:'error'` body. Both are turned into a thrown createError so every caller
// gets a rejected promise on failure, like the other connector proxies.

import {
  KRAKEN_BASE_URL,
  krakenFuturesBaseUrl,
  krakenFuturesSign,
  krakenNonce,
  krakenSign
} from '../../utils/kraken'
import { cachedProxyFetch, PUBLIC_READ_TTL_MS } from '../../utils/proxyCache'

interface KrakenProxyBody {
  apiKey?: string
  secret?: string
  /** 'spot' (default) or 'futures'. */
  market?: 'spot' | 'futures'
  /** Futures testnet selector ('demo' | 'live'); ignored for spot. */
  environment?: 'demo' | 'live'
  path?: string
  query?: Record<string, string | number>
  method?: string
  /** Sign + send credentials. Default true; set false for public endpoints. */
  signed?: boolean
}

interface KrakenSpotResponse {
  error?: string[]
  result?: unknown
}

interface KrakenFuturesResponse {
  result?: string
  error?: string
  errors?: { message?: string }[]
  [k: string]: unknown
}

const ALLOWED_METHODS = ['GET', 'POST']

export default defineEventHandler(async (event) => {
  const body = await readBody<KrakenProxyBody>(event)
  return body?.market === 'futures' ? handleFutures(body) : handleSpot(body)
})

// ---------------------------------------------------------------------------
// Spot — /0/public/ (unsigned GET) and /0/private/ (HMAC-SHA512 API-Sign POST).
// ---------------------------------------------------------------------------

async function handleSpot(body: KrakenProxyBody) {
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const path = body?.path ?? ''
  const signed = body?.signed !== false

  const isPrivate = path.startsWith('/0/private/')
  const isPublic = path.startsWith('/0/public/')
  if (!isPublic && !isPrivate) throw createError({ statusCode: 400, statusMessage: 'Invalid Kraken path' })
  if (path.includes('..')) throw createError({ statusCode: 400, statusMessage: 'Invalid Kraken path' })
  if (signed) {
    if (!isPrivate) throw createError({ statusCode: 400, statusMessage: 'Signed Kraken calls must target /0/private/' })
    if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Kraken API key' })
    if (!secret) throw createError({ statusCode: 400, statusMessage: 'Missing Kraken secret key' })
  }

  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) params.set(k, String(v))

  // Public spot data (OHLC / ticker) is identical for every caller — coalesce +
  // briefly cache it to spare the shared egress IP. The target URL is credential-
  // free, so it's a complete cache key; the fetch shapes the success value and
  // throws on error, so error responses are never cached. Signed calls stay
  // per-caller below.
  if (!signed) {
    const qs = params.toString()
    const target = `${KRAKEN_BASE_URL}${path}${qs ? `?${qs}` : ''}`
    return cachedProxyFetch({
      key: `kraken:spot:${target}`,
      ttlMs: PUBLIC_READ_TTL_MS,
      fetch: async () => {
        let r: KrakenSpotResponse
        try {
          r = await $fetch<KrakenSpotResponse>(target)
        } catch (err: unknown) {
          throw upstreamError(err, 'Kraken request failed')
        }
        if (r?.error?.length) throw createError({ statusCode: 400, statusMessage: r.error.join('; ') })
        return r?.result ?? {}
      }
    })
  }

  // Signed (POST to /0/private/) — per-caller, never cached.
  let res: KrakenSpotResponse
  try {
    // The signature binds to the exact body we POST (nonce included), so sign the
    // serialized form and send that same string.
    const nonce = krakenNonce()
    params.set('nonce', nonce)
    const postData = params.toString()
    const sign = krakenSign(path, postData, nonce, secret!)
    res = await $fetch<KrakenSpotResponse>(`${KRAKEN_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'API-Key': apiKey!,
        'API-Sign': sign,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: postData
    })
  } catch (err: unknown) {
    throw upstreamError(err, 'Kraken request failed')
  }

  if (res?.error?.length) {
    // Kraken errors look like 'EAPI:Invalid key' / 'EGeneral:Invalid arguments'.
    throw createError({ statusCode: 400, statusMessage: res.error.join('; ') })
  }
  return res?.result ?? {}
}

// ---------------------------------------------------------------------------
// Futures — /api/charts/v1/ + /derivatives/api/v3/ (Authent header on private).
// ---------------------------------------------------------------------------

async function handleFutures(body: KrakenProxyBody) {
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()
  const signed = body?.signed !== false

  const isCharts = path.startsWith('/api/charts/v1/')
  const isDeriv = path.startsWith('/derivatives/api/v3/')
  if (!isCharts && !isDeriv) throw createError({ statusCode: 400, statusMessage: 'Invalid Kraken Futures path' })
  if (path.includes('..')) throw createError({ statusCode: 400, statusMessage: 'Invalid Kraken Futures path' })
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (signed) {
    if (!isDeriv) throw createError({ statusCode: 400, statusMessage: 'Signed Kraken Futures calls must target /derivatives/api/v3/' })
    if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Kraken API key' })
    if (!secret) throw createError({ statusCode: 400, statusMessage: 'Missing Kraken secret key' })
  }

  const base = krakenFuturesBaseUrl(body?.environment)
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) params.set(k, String(v))
  const postData = params.toString()

  // Public Futures charts (unsigned GET) are identical for every caller — coalesce
  // + briefly cache to spare the shared egress IP. `base` encodes the environment,
  // so the URL is a complete, credential-free key. Signed calls stay per-caller.
  if (!signed && method === 'GET') {
    const target = `${base}${path}${postData ? `?${postData}` : ''}`
    return cachedProxyFetch({
      key: `kraken:futures:${target}`,
      ttlMs: PUBLIC_READ_TTL_MS,
      fetch: async () => {
        let r: KrakenFuturesResponse
        try {
          r = await $fetch<KrakenFuturesResponse>(target)
        } catch (err: unknown) {
          throw upstreamError(err, 'Kraken Futures request failed')
        }
        if (r?.result === 'error' || r?.error || r?.errors?.length) {
          const msg = r.error || r.errors?.map((e) => e.message).filter(Boolean).join('; ') || 'Kraken Futures error'
          throw createError({ statusCode: 400, statusMessage: msg })
        }
        return r
      }
    })
  }

  let res: KrakenFuturesResponse
  try {
    if (signed) {
      // Authent signs `postData + nonce + endpointPath` (endpoint sans /derivatives,
      // nonce NOT in postData). Send params in the query string (GET) or body (POST);
      // either way the signed string is `postData`.
      const nonce = krakenNonce()
      const sign = krakenFuturesSign(path, postData, nonce, secret!)
      const headers: Record<string, string> = { APIKey: apiKey!, Nonce: nonce, Authent: sign }
      if (method === 'POST') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
        res = await $fetch<KrakenFuturesResponse>(`${base}${path}`, { method: 'POST', headers, body: postData })
      } else {
        res = await $fetch<KrakenFuturesResponse>(`${base}${path}${postData ? `?${postData}` : ''}`, { headers })
      }
    } else {
      res = await $fetch<KrakenFuturesResponse>(`${base}${path}${postData ? `?${postData}` : ''}`)
    }
  } catch (err: unknown) {
    throw upstreamError(err, 'Kraken Futures request failed')
  }

  if (res?.result === 'error' || res?.error || res?.errors?.length) {
    const msg = res.error || res.errors?.map((e) => e.message).filter(Boolean).join('; ') || 'Kraken Futures error'
    throw createError({ statusCode: 400, statusMessage: msg })
  }
  return res
}

/** Map an upstream $fetch failure to a createError, preferring the upstream status. */
function upstreamError(err: unknown, fallback: string) {
  const e = err as { statusCode?: number; status?: number; statusMessage?: string; message?: string }
  return createError({ statusCode: e.statusCode || e.status || 502, statusMessage: e.statusMessage || e.message || fallback })
}
