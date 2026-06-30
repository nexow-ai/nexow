// Server-only Kraken (spot) helpers: REST host + the API-Sign request signature.
// Uses node:crypto, so this must NEVER be imported from app/ (browser) code — the
// signing secret lives only in the request that transits the proxy route.
//
// Kraken signs private requests with
//   API-Sign = base64( HMAC-SHA512( base64decode(secret), path + SHA256(nonce + postData) ) )
// where `postData` is the exact urlencoded body (nonce included) and `path` is the
// request URI path (e.g. /0/private/Balance). The nonce must strictly increase per
// key, so it is minted per call.

import { createHash, createHmac } from 'node:crypto'

export const KRAKEN_API_HOST = 'api.kraken.com'
export const KRAKEN_BASE_URL = `https://${KRAKEN_API_HOST}`

// Strictly-increasing nonce, even when two calls land in the same millisecond.
let lastNonce = 0

/** A strictly-increasing nonce string (ms epoch, bumped on collisions). */
export function krakenNonce(): string {
  const now = Date.now()
  lastNonce = now > lastNonce ? now : lastNonce + 1
  return String(lastNonce)
}

/** Kraken's API-Sign for one private request: HMAC-SHA512 of
 *  `path || SHA256(nonce || postData)` keyed by the base64-decoded secret. */
export function krakenSign(path: string, postData: string, nonce: string, secret: string): string {
  const sha256 = createHash('sha256').update(nonce + postData).digest()
  const hmac = createHmac('sha512', Buffer.from(secret, 'base64'))
  hmac.update(path, 'utf8')
  hmac.update(sha256)
  return hmac.digest('base64')
}
