// Binance REST proxy. The browser reads public market data directly, but SIGNED
// endpoints (account, balances, positions, orders) need an HMAC-SHA256 signature
// over the request params using the secret key, and Binance serves no CORS
// headers for our origin — so the client forwards those calls here with the
// user's own key + secret. Credentials transit this route but are never persisted
// server-side. Routes by market (spot | futures) × environment (practice/testnet
// | live); see server/utils/binance.ts for the base-URL matrix and signer.

import { binanceBaseUrl, isBinanceWafBlock, signParams } from '../../utils/binance'
import { cachedProxyFetch, PUBLIC_READ_TTL_MS } from '../../utils/proxyCache'
import { proxyErrorResponse } from '../../utils/proxyError'

interface BinanceProxyBody {
  apiKey?: string
  secret?: string
  market?: 'spot' | 'futures'
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  method?: string
  /** Sign + send credentials (default). Set false for public endpoints. */
  signed?: boolean
}

const ALLOWED_METHODS = ['GET', 'POST', 'DELETE']

export default defineEventHandler(async (event) => {
  const body = await readBody<BinanceProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const market = body?.market === 'futures' ? 'futures' : 'spot'
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()
  const signed = body?.signed !== false

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Binance API key' })
  if (signed && !secret) throw createError({ statusCode: 400, statusMessage: 'Missing Binance secret key' })
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  // Spot endpoints live under /api/, futures under /fapi/. Anything else (or a
  // traversal attempt) is rejected before we ever sign or call upstream.
  const prefix = market === 'futures' ? '/fapi/' : '/api/'
  if (!path.startsWith(prefix) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Binance path' })
  }

  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) params.set(k, String(v))
  if (signed) {
    params.set('timestamp', String(Date.now()))
    if (!params.has('recvWindow')) params.set('recvWindow', '5000')
    // Sign the exact string we send (sans the signature itself), then append it.
    params.set('signature', signParams(params.toString(), secret!))
  }

  // Binance accepts all params — incl. the signature — in the query string for
  // every method, so the body stays empty.
  const url = `${binanceBaseUrl(market, environment)}${path}?${params.toString()}`

  const upstream = () =>
    $fetch<unknown>(url, { method: method as 'GET' | 'POST' | 'DELETE', headers: { 'X-MBX-APIKEY': apiKey } })

  try {
    // Public (unsigned GET) market data is identical for every caller, so coalesce
    // + briefly cache it to spare the shared egress IP. Signed calls bypass the
    // cache entirely (per-caller, key-bearing) — the key here carries no credential.
    if (!signed && method === 'GET') {
      return await cachedProxyFetch({
        key: `binance:${market}:${environment}:${path}?${params.toString()}`,
        ttlMs: PUBLIC_READ_TTL_MS,
        fetch: upstream
      })
    }
    return await upstream()
  } catch (err: unknown) {
    // CloudFront HTML 403 — not a bad key. Spot Live uses api-gcp (reachable);
    // Futures is still blocked from Workers egress, so say so plainly.
    if (isBinanceWafBlock(err)) {
      throw createError({
        statusCode: 503,
        statusMessage:
          market === 'futures'
            ? 'Binance Futures is unreachable from Nexow’s cloud (Cloudflare IPs are blocked by Binance). Spot Live and Spot Testnet still work.'
            : 'Binance blocked this request from Nexow’s cloud. Retry, or connect Spot Testnet.'
      })
    }
    throw createError(proxyErrorResponse(err, 'Binance'))
  }
})
