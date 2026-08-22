// Server-only Binance helpers: REST base-URL routing and HMAC request signing.
// Uses node:crypto, so this must NEVER be imported from app/ (browser) code —
// the signing secret lives only in the request that transits the proxy route.

import { createHmac } from 'node:crypto'

type BinanceMarket = 'spot' | 'futures'
type BinanceEnv = 'practice' | 'live'

// Environment × market base URLs. 'practice' is the public testnet/demo network
// (separate API keys from live); see app/assets/connections/docs/binance.
//
// Spot LIVE uses api-gcp.binance.com on purpose: Binance's CloudFront fronting
// api.binance.com / api{1..4}.binance.com returns HTML 403 for Cloudflare
// Workers egress IPs (verified live), while the GCP host accepts the same
// signed USER_DATA calls and returns normal JSON auth errors. Futures hosts
// (fapi / demo-fapi / fapi-gcp / testnet.binancefuture) are still blocked from
// Workers — the proxy maps that to a readable error.
const BASE: Record<BinanceMarket, Record<BinanceEnv, string>> = {
  spot: {
    practice: 'https://testnet.binance.vision',
    live: 'https://api-gcp.binance.com'
  },
  futures: {
    practice: 'https://demo-fapi.binance.com',
    live: 'https://fapi.binance.com'
  }
}

/** REST base URL for a (market, environment). Falls back to spot/live on bad input. */
export function binanceBaseUrl(market: BinanceMarket, environment: BinanceEnv): string {
  const byEnv = BASE[market] ?? BASE.spot
  return byEnv[environment] ?? byEnv.live
}

/** HMAC-SHA256 the canonical query string with the secret; returns the hex digest
 *  Binance expects in the `signature` param. */
export function signParams(queryString: string, secret: string): string {
  return createHmac('sha256', secret).update(queryString).digest('hex')
}

/** True when upstream (or a proxy-mapped error) is Binance/CloudFront's HTML
 *  WAF block rather than a JSON auth/trading error. Used so we don't echo a
 *  `<!DOCTYPE…>` blob as the client-facing statusMessage. */
export function isBinanceWafBlock(err: unknown): boolean {
  const e = (err ?? {}) as { statusCode?: number; status?: number; data?: unknown; message?: string; statusMessage?: string }
  const status = e.statusCode || e.status || 0
  if (status !== 403 && status !== 503) return false
  const raw =
    (typeof e.data === 'string' ? e.data : undefined) ||
    e.statusMessage ||
    e.message ||
    (e.data && typeof e.data === 'object'
      ? String((e.data as { statusMessage?: string; message?: string }).statusMessage
        || (e.data as { message?: string }).message
        || '')
      : '')
  const head = raw.trimStart().slice(0, 32).toLowerCase()
  return head.startsWith('<!doctype') || head.startsWith('<html')
}
