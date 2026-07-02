// Server-only Kraken helpers: REST hosts + the two request signatures (spot and
// Futures — Kraken runs them as separate platforms with different schemes). Uses
// node:crypto, so this must NEVER be imported from app/ (browser) code — the
// signing secret lives only in the request that transits the proxy route.
//
// Spot signs private requests with
//   API-Sign = base64( HMAC-SHA512( base64decode(secret), path + SHA256(nonce + postData) ) )
// where `postData` is the exact urlencoded body (nonce included) and `path` is the
// request URI path (e.g. /0/private/Balance).
//
// Futures signs with
//   Authent = base64( HMAC-SHA512( base64decode(secret), SHA256(postData + nonce + endpointPath) ) )
// where `endpointPath` is the path WITHOUT the `/derivatives` prefix (e.g.
// /api/v3/sendorder) and `postData` is the urlencoded params (nonce NOT included).
//
// Both nonces must strictly increase per key, so one is minted per call.

import { createHash, createHmac } from 'node:crypto'

export const KRAKEN_API_HOST = 'api.kraken.com'
export const KRAKEN_BASE_URL = `https://${KRAKEN_API_HOST}`

/** Futures REST host. Kraken Futures has a separate `demo` (testnet) network with
 *  its own keys; spot has no demo. Accepts either the raw 'demo' selector or the
 *  normalized 'practice' env the connection stores. */
export function krakenFuturesBaseUrl(environment?: string): string {
  const demo = environment === 'demo' || environment === 'practice'
  return demo ? 'https://demo-futures.kraken.com' : 'https://futures.kraken.com'
}

// Strictly-increasing nonce, even when two calls land in the same millisecond.
let lastNonce = 0

/** A strictly-increasing nonce string (ms epoch, bumped on collisions). */
export function krakenNonce(): string {
  const now = Date.now()
  lastNonce = now > lastNonce ? now : lastNonce + 1
  return String(lastNonce)
}

/** Spot API-Sign for one private request: HMAC-SHA512 of
 *  `path || SHA256(nonce || postData)` keyed by the base64-decoded secret. */
export function krakenSign(path: string, postData: string, nonce: string, secret: string): string {
  const sha256 = createHash('sha256').update(nonce + postData).digest()
  const hmac = createHmac('sha512', Buffer.from(secret, 'base64'))
  hmac.update(path, 'utf8')
  hmac.update(sha256)
  return hmac.digest('base64')
}

/** Futures Authent header for one private request: HMAC-SHA512 of
 *  `SHA256(postData || nonce || endpointPath)` keyed by the base64-decoded secret.
 *  `endpointPath` is signed WITHOUT the `/derivatives` prefix. */
export function krakenFuturesSign(endpoint: string, postData: string, nonce: string, secret: string): string {
  const path = endpoint.startsWith('/derivatives') ? endpoint.slice('/derivatives'.length) : endpoint
  const sha256 = createHash('sha256').update(postData + nonce + path).digest()
  return createHmac('sha512', Buffer.from(secret, 'base64')).update(sha256).digest('base64')
}
