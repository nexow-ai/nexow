// Server-only Coinbase Advanced Trade helpers: REST host + CDP JWT signing. Uses
// node:crypto (ES256 over the user's EC private key), so this must NEVER be
// imported from app/ (browser) code — the signing key lives only in the request
// that transits the proxy route.
//
// Coinbase authenticates every request with a short-lived JWT whose `uri` claim is
// bound to the exact METHOD + host + path, so a fresh token is minted per call.

import { createPrivateKey, randomBytes, sign } from 'node:crypto'

export const COINBASE_API_HOST = 'api.coinbase.com'
export const COINBASE_BASE_URL = `https://${COINBASE_API_HOST}`

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * Build a 120-second ES256 JWT for one Coinbase Advanced Trade request. `keyName`
 * is the CDP key id (`organizations/{org}/apiKeys/{key}`); `privateKeyPem` is its
 * EC private key (PEM). The `uri` claim binds the token to `<METHOD> host path`
 * (no query string), which is why the proxy mints a token per call. Throws if the
 * private key can't be parsed.
 */
export function coinbaseJwt(keyName: string, privateKeyPem: string, method: string, path: string): string {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'ES256', kid: keyName, typ: 'JWT', nonce: randomBytes(16).toString('hex') }
  const payload = {
    sub: keyName,
    iss: 'cdp',
    nbf: now,
    exp: now + 120,
    uri: `${method.toUpperCase()} ${COINBASE_API_HOST}${path}`
  }
  const signingInput = `${base64url(Buffer.from(JSON.stringify(header)))}.${base64url(Buffer.from(JSON.stringify(payload)))}`
  // Coinbase's downloaded key file escapes newlines; restore them so the PEM parses.
  const key = createPrivateKey(privateKeyPem.replace(/\\n/g, '\n'))
  // `ieee-p1363` yields the raw r||s signature JOSE/JWT expects (not DER/ASN.1).
  const signature = sign('SHA256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' })
  return `${signingInput}.${base64url(signature)}`
}
