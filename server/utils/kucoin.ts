// Server-only KuCoin helpers: REST host + the v2/v3 HMAC request signature. Uses
// node:crypto, so this must NEVER be imported from app/ (browser) code — the
// signing secret lives only in the request that transits the proxy route.
//
// KuCoin signs every private request with
//   KC-API-SIGN = base64( HMAC-SHA256( timestamp + METHOD + endpoint + body ) )
// where `timestamp` is the ms epoch sent in KC-API-TIMESTAMP, `endpoint` is the
// request path INCLUDING the query string, and `body` is the exact JSON string
// sent (empty for GET). API keys v2/v3 additionally require the PASSPHRASE
// header to be the passphrase itself HMAC-SHA256-signed with the secret and
// base64-encoded (declared via KC-API-KEY-VERSION).

import { createHmac } from 'node:crypto'

export const KUCOIN_BASE_URL = 'https://api.kucoin.com'

/** The exact string KuCoin signs for one request: `timestamp + METHOD + endpoint
 *  + body`, where `endpoint` includes the query string and `body` is the raw
 *  JSON string ('' for GET). */
export function kucoinAuthMessage(timestamp: string, method: string, endpoint: string, body = ''): string {
  return `${timestamp}${method.toUpperCase()}${endpoint}${body}`
}

/** Base64 HMAC-SHA256 of the auth message with the API secret — the value of the
 *  KC-API-SIGN header. */
export function kucoinSign(message: string, secret: string): string {
  return createHmac('sha256', secret).update(message).digest('base64')
}

/** The KC-API-PASSPHRASE header for API keys v2/v3: the user's passphrase
 *  HMAC-SHA256-signed with the secret, base64-encoded. */
export function kucoinPassphrase(passphrase: string, secret: string): string {
  return createHmac('sha256', secret).update(passphrase).digest('base64')
}
