// Server-only Bybit helpers: REST host routing + the V5 HMAC request signature.
// Uses node:crypto, so this must NEVER be imported from app/ (browser) code —
// the signing secret lives only in the request that transits the proxy route.
//
// Bybit V5 signs every private request with
//   X-BAPI-SIGN = hex( HMAC-SHA256( timestamp + apiKey + recvWindow + payload ) )
// where `timestamp` is the ms epoch sent in X-BAPI-TIMESTAMP and `payload` is the
// urlencoded query string for GET or the exact raw JSON body for POST. The demo
// trading service is a separate host (api-demo.bybit.com) with its own keys but
// the same signature scheme.

import { createHmac } from 'node:crypto'

/** REST base URL for the connection's environment: demo trading is a separate
 *  host with its own API keys; the signature scheme is identical. */
export function bybitBaseUrl(environment?: string): string {
  const demo = environment === 'demo' || environment === 'practice'
  return demo ? 'https://api-demo.bybit.com' : 'https://api.bybit.com'
}

/** The exact string Bybit signs for one request:
 *  `timestamp + apiKey + recvWindow + payload` (payload = query string for GET,
 *  raw JSON body for POST). */
export function bybitAuthPayload(timestamp: string, apiKey: string, recvWindow: string, payload: string): string {
  return `${timestamp}${apiKey}${recvWindow}${payload}`
}

/** Hex HMAC-SHA256 of the auth payload with the API secret — the value of the
 *  X-BAPI-SIGN header. */
export function bybitSign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex')
}
