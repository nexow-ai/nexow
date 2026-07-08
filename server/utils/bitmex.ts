// Server-only BitMEX helpers: REST base-URL routing and request signing.
// Uses node:crypto, so this must NEVER be imported from app/ (browser) code —
// the signing secret lives only in the request that transits the proxy route.
//
// BitMEX serves NO CORS headers for our origin, so every REST call (public data
// included) is routed through the Nitro proxy at /api/connections/bitmex; the
// browser-direct escape hatch is the public WebSocket, handled in the adapter.

import { createHmac } from 'node:crypto'

type BitmexEnv = 'practice' | 'live'

// 'practice' is the public testnet (separate API keys from live).
const BASE: Record<BitmexEnv, string> = {
  practice: 'https://testnet.bitmex.com',
  live: 'https://www.bitmex.com'
}

/** REST base URL for an environment. Falls back to live on bad input. */
export function bitmexBaseUrl(environment: BitmexEnv): string {
  return BASE[environment] ?? BASE.live
}

/**
 * BitMEX request signature: the hex HMAC-SHA256 of `verb + path + expires + data`
 * keyed by the API secret.
 *  - `verb` is the upper-case HTTP method (GET/POST/DELETE).
 *  - `path` MUST include the query string and match the request URL byte-for-byte.
 *  - `expires` is a UNIX timestamp (seconds) in the near future; the same value
 *    rides in the `api-expires` header.
 *  - `data` is the raw request body string (empty for GET).
 * Verified against BitMEX's official test vectors (see test/utils/bitmex.test.ts).
 */
export function signRequest(secret: string, verb: string, path: string, expires: number, data = ''): string {
  return createHmac('sha256', secret).update(`${verb}${path}${expires}${data}`).digest('hex')
}
