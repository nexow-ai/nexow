// Server-only OKX helpers: REST host + the HMAC request signature. Uses
// node:crypto, so this must NEVER be imported from app/ (browser) code — the
// signing secret lives only in the request that transits the proxy route.
//
// OKX signs every private request with
//   OK-ACCESS-SIGN = base64( HMAC-SHA256( timestamp + METHOD + requestPath + body ) )
// where `timestamp` is an ISO-8601 UTC string with milliseconds (the same string
// sent in OK-ACCESS-TIMESTAMP), `requestPath` INCLUDES the query string, and
// `body` is the exact JSON string sent (empty for GET). Demo trading uses the
// SAME host with an `x-simulated-trading: 1` header instead of a separate
// network — that header is the proxy route's concern, not the signer's.

import { createHmac } from 'node:crypto'

/** One host for live AND demo — demo is selected per-request by header. */
export const OKX_BASE_URL = 'https://www.okx.com'

/** The ISO-8601 millisecond timestamp OKX signs and expects in
 *  OK-ACCESS-TIMESTAMP (e.g. '2020-12-08T09:08:57.715Z'). */
export function okxTimestamp(now: number = Date.now()): string {
  return new Date(now).toISOString()
}

/** The exact string OKX signs for one request: `timestamp + METHOD + requestPath
 *  + body`, where `requestPath` includes the query string and `body` is the raw
 *  JSON string ('' for GET). */
export function okxAuthMessage(timestamp: string, method: string, requestPath: string, body = ''): string {
  return `${timestamp}${method.toUpperCase()}${requestPath}${body}`
}

/** Base64 HMAC-SHA256 of the auth message with the API secret — the value of the
 *  OK-ACCESS-SIGN header. */
export function okxSign(message: string, secret: string): string {
  return createHmac('sha256', secret).update(message).digest('base64')
}
