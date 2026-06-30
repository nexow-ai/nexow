// Server-only Kalshi helpers: REST hosts + the RSA-PSS request signature. Uses
// node:crypto (signs with the user's RSA private key), so this must NEVER be
// imported from app/ (browser) code — the signing key lives only in the request
// that transits the proxy route.
//
// Kalshi authenticates every PRIVATE request (everything under /portfolio) by
// signing the string `timestamp_ms + METHOD + path` with RSA-PSS (SHA-256, MGF1
// SHA-256, salt length = digest length) and base64-encoding the result. The path
// is the request URI INCLUDING the /trade-api/v2 prefix but WITHOUT the query
// string. Three headers carry the proof: KALSHI-ACCESS-KEY (the key id),
// KALSHI-ACCESS-TIMESTAMP (the ms epoch that was signed) and
// KALSHI-ACCESS-SIGNATURE (the base64 signature). Public market-data endpoints
// (/series, /events, /markets) accept the headers but don't require them.

import { constants, createPrivateKey, createSign } from 'node:crypto'

/** Live REST + WebSocket host. */
export const KALSHI_LIVE_HOST = 'api.elections.kalshi.com'
/** Demo (mock-funds sandbox) host — a separate account at demo.kalshi.co. */
export const KALSHI_DEMO_HOST = 'demo-api.kalshi.co'

/** All endpoints live under this prefix; it is part of the signed path. */
export const KALSHI_PATH_PREFIX = '/trade-api/v2'

/** REST base URL for the connection's environment. Accepts the raw 'demo' selector
 *  or the normalized 'practice' env a connection stores. */
export function kalshiBaseUrl(environment?: string): string {
  const demo = environment === 'demo' || environment === 'practice'
  return `https://${demo ? KALSHI_DEMO_HOST : KALSHI_LIVE_HOST}`
}

/** The exact string Kalshi signs for one request: `timestamp_ms + METHOD + path`,
 *  where `path` includes the /trade-api/v2 prefix and excludes the query string. */
export function kalshiAuthMessage(timestampMs: string, method: string, path: string): string {
  return `${timestampMs}${method.toUpperCase()}${path}`
}

/** RSA-PSS (SHA-256, salt length = digest length) base64 signature of `message`,
 *  using the user's RSA private key (PEM). Throws if the key can't be parsed.
 *  Downloaded key files sometimes escape newlines; restore them so the PEM parses. */
export function kalshiSign(privateKeyPem: string, message: string): string {
  const key = createPrivateKey(privateKeyPem.replace(/\\n/g, '\n'))
  const signer = createSign('sha256')
  signer.update(message)
  signer.end()
  return signer.sign(
    { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST },
    'base64'
  )
}
