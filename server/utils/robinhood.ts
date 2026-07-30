// Robinhood Crypto — server-side Ed25519 request signing. Uses node:crypto (the
// user's private key seed builds a signing key), so this must NEVER be imported
// from app/ (browser) code — the seed lives only in the request that transits
// the proxy route, exactly like Kalshi's RSA key.
//
// The OFFICIAL Robinhood Crypto trading API (docs.robinhood.com/crypto/trading)
// authenticates every request by signing
//     message = api_key + timestamp + path + method + body
// with the Ed25519 private key whose public half was registered in the API
// portal, base64-encoding the signature. Three headers carry the proof:
// x-api-key, x-timestamp (UNIX SECONDS — valid ±30s) and x-signature. The
// `path` INCLUDES the query string ("/api/v1/...?symbol=BTC-USD") and `body` is
// the exact JSON string transmitted (empty string for GET), so the proxy must
// serialize once and sign those same bytes.
//
// The portal hands the user a base64 private key: nacl's 32-byte seed (some
// tooling exports the 64-byte seed||publicKey "secret key" instead — we accept
// both and use the seed half). Node has no "from raw seed" constructor, so we
// wrap the seed in the fixed PKCS8 DER prefix for Ed25519 and load that.

import { createPrivateKey, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

export const ROBINHOOD_HOST = 'https://trading.robinhood.com'

/** PKCS8 DER prefix for a raw 32-byte Ed25519 private seed (RFC 8410). */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

/** Build a node KeyObject from the base64 Ed25519 private key Robinhood's API
 *  portal hands out. Accepts the 32-byte seed or the 64-byte seed||publicKey
 *  form; anything else is rejected with a paste-the-right-thing message. */
export function robinhoodPrivateKey(seedB64: string): KeyObject {
  let raw: Buffer
  try {
    raw = Buffer.from((seedB64 || '').trim(), 'base64')
  } catch {
    raw = Buffer.alloc(0)
  }
  if (raw.length === 64) raw = raw.subarray(0, 32) // nacl "secret key" = seed || publicKey
  if (raw.length !== 32) {
    throw new Error(
      'Robinhood private key must be the base64 Ed25519 key from the Robinhood API portal (32-byte seed, or the 64-byte secret-key form).'
    )
  }
  return createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]), format: 'der', type: 'pkcs8' })
}

/** The exact string Robinhood signs for one request. `path` includes the query
 *  string; `body` is the exact transmitted JSON ('' for GET); timestamp is unix
 *  SECONDS. */
export function robinhoodAuthMessage(apiKey: string, timestamp: string, path: string, method: string, body = ''): string {
  return `${apiKey}${timestamp}${path}${method.toUpperCase()}${body}`
}

/** base64( Ed25519-sign( message ) ) with the key built from the base64 seed. */
export function robinhoodSign(seedB64: string, message: string): string {
  return sign(null, Buffer.from(message, 'utf8'), robinhoodPrivateKey(seedB64)).toString('base64')
}
