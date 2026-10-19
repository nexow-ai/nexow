// Tradovate — server-side access-token minting for the futures API proxy.
//
// Tradovate authenticates with POST /v1/auth/accesstokenrequest carrying the
// FULL credential set: username, password, an API key pair (cid + sec, from the
// Tradovate "API Access" settings), an app id/version, and a deviceId. The
// response is an access token good for ~80 minutes. Quirks this module absorbs:
//
//   - Failures often come back HTTP 200 with an `errorText` field (verified by
//     probe: bad credentials → 200 {"errorText":"Incorrect username or
//     password…"}), so success is "accessToken present", never "status 2xx".
//   - Repeated failed logins trigger a TIME PENALTY: the 200 response carries
//     `p-ticket`/`p-time` instead of a token. We surface that as a clear
//     "wait and retry" message instead of hammering the endpoint.
//   - deviceId: Tradovate uses it to recognize "devices" (new-device emails,
//     penalty accounting). Our proxy has no stable browser fingerprint — and
//     shouldn't ship one — so we DERIVE a stable, UUID-shaped deviceId from a
//     hash of the username + cid. Same credential ⇒ same device forever, so all
//     Nexow-proxied calls count as one device instead of a new "device" per
//     serverless isolate. The hash is one-way; no credential material leaks.
//
// The token cache is keyed by a SHA-256 hash of the whole credential set —
// never the raw values.

import { createHash } from 'node:crypto'

export const TRADOVATE_HOSTS: Record<'practice' | 'live', string> = {
  practice: 'https://demo.tradovateapi.com',
  live: 'https://live.tradovateapi.com'
}

/** App identity sent with the token request when the user configured none. */
export const TRADOVATE_APP_ID = 'Nexow'
export const TRADOVATE_APP_VERSION = '1.0'

/** Deterministic, UUID-shaped deviceId derived from username + cid (see header
 *  comment for why). First 16 bytes of SHA-256, formatted 8-4-4-4-12. */
export function tradovateDeviceId(name: string, cid: string): string {
  const hex = createHash('sha256').update(`nexow-tradovate|${name}|${cid}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Cache key for a minted token — a hash of host + full credential set. */
export function tradovateTokenCacheKey(host: string, name: string, password: string, cid: string, sec: string): string {
  return createHash('sha256').update(`${host}|${name}|${password}|${cid}|${sec}`).digest('hex')
}

// Tokens live ~80 minutes; the response carries `expirationTime` but we keep a
// conservative fixed window so clock skew can't serve a dead token.
const TOKEN_TTL_MS = 70 * 60_000
const tokenCache = new Map<string, { token: string; at: number }>()

interface TradovateTokenResponse {
  accessToken?: string
  expirationTime?: string
  errorText?: string
  'p-ticket'?: string
  'p-time'?: number
}

function authError(message: string, statusCode = 401): Error {
  const e = new Error(message) as Error & { statusCode?: number }
  e.statusCode = statusCode
  return e
}

/** Mint (or reuse) a Tradovate access token. Surfaces `errorText` and the
 *  p-ticket time penalty as human-readable errors. */
export async function tradovateAccessToken(opts: {
  environment: 'practice' | 'live'
  name: string
  password: string
  cid: string
  sec: string
  appId?: string
  force?: boolean
}): Promise<string> {
  const host = TRADOVATE_HOSTS[opts.environment]
  const key = tradovateTokenCacheKey(host, opts.name, opts.password, opts.cid, opts.sec)
  const hit = tokenCache.get(key)
  if (!opts.force && hit && Date.now() - hit.at < TOKEN_TTL_MS) return hit.token
  const res = await $fetch<TradovateTokenResponse>(`${host}/v1/auth/accesstokenrequest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {
      name: opts.name,
      password: opts.password,
      appId: opts.appId || TRADOVATE_APP_ID,
      appVersion: TRADOVATE_APP_VERSION,
      cid: Number(opts.cid),
      sec: opts.sec,
      deviceId: tradovateDeviceId(opts.name, opts.cid)
    }
  })
  if (res?.['p-ticket']) {
    throw authError(
      `Tradovate imposed a time penalty (too many auth attempts) — wait ${res['p-time'] ?? 'a few'} seconds and try again.`,
      429
    )
  }
  if (res?.errorText) throw authError(`Tradovate rejected these credentials: ${res.errorText}`)
  const token = res?.accessToken
  if (!token) throw authError('Tradovate did not return an access token', 502)
  tokenCache.set(key, { token, at: Date.now() })
  return token
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

/** Make an authenticated Tradovate request, minting + caching the token and
 *  re-minting once on a 401 (expired token). */
export async function tradovateServerRequest(opts: {
  environment: 'practice' | 'live'
  name: string
  password: string
  cid: string
  sec: string
  appId?: string
  method: 'GET' | 'POST'
  path: string
  query?: Record<string, string | number>
  body?: unknown
}): Promise<unknown> {
  const host = TRADOVATE_HOSTS[opts.environment]
  const call = (token: string) =>
    $fetch<unknown>(`${host}${opts.path}`, {
      method: opts.method,
      query: opts.query,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: opts.method === 'GET' ? undefined : (opts.body ?? {})
    })
  let token = await tradovateAccessToken(opts)
  try {
    return await call(token)
  } catch (err) {
    if (statusOf(err) === 401) {
      token = await tradovateAccessToken({ ...opts, force: true })
      return await call(token)
    }
    throw err
  }
}

/** Test-only: drop all cached tokens. */
export function resetTradovateTokenCache(): void {
  tokenCache.clear()
}
