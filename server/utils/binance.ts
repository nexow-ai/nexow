// Server-only Binance helpers: REST base-URL routing and HMAC request signing.
// Uses node:crypto, so this must NEVER be imported from app/ (browser) code —
// the signing secret lives only in the request that transits the proxy route.

import { createHmac } from 'node:crypto'

type BinanceMarket = 'spot' | 'futures'
type BinanceEnv = 'practice' | 'live'

// Environment × market base URLs. 'practice' is the public testnet/demo network
// (separate API keys from live); see app/assets/connections/docs/binance.
const BASE: Record<BinanceMarket, Record<BinanceEnv, string>> = {
  spot: {
    practice: 'https://testnet.binance.vision',
    live: 'https://api.binance.com'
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
