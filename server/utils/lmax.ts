// LMAX Account API — server-side signing + authenticated request helper. This is
// the DEFAULT transport for LMAX's KEYED calls (trading + account); the browser
// twin in app/connectors/providers/lib/lmaxApi.ts is used only when the per-venue
// browser-direct flag is ON. Either way the user's secret signs the auth challenge
// but is never persisted — the proxy holds it just long enough to mint a token.
//
// Auth (per docs.lmax.com/account-api + the lmax-python-sdk): the API `secret` is
// base64; HMAC-SHA256 it over `client_key_id + nonce + timestamp` and base64 the
// digest, POST {client_key_id, timestamp, nonce, signature} to /v1/authenticate,
// then send the returned token as `Authorization: Bearer`. Tokens expire after ~5
// min of inactivity, so we cache per (host, key) and refresh on a 401.

import { createHmac } from 'node:crypto'

/** Account API hosts per venue + environment. LMAX Exchange (FX) lives on the
 *  london / london-demo hosts; LMAX Digital (crypto) on london-digital / digital-uat. */
export const LMAX_ACCOUNT_HOSTS: Record<string, { practice: string; live: string }> = {
  lmax: {
    practice: 'https://account-api.london-demo.lmax.com',
    live: 'https://account-api.london.lmax.com'
  },
  lmax_digital: {
    practice: 'https://account-api.digital-uat.lmax.com',
    live: 'https://account-api.london-digital.lmax.com'
  }
}

/** The exact message signed for /v1/authenticate: client_key_id + nonce + timestamp. */
export function lmaxAuthMessage(clientKeyId: string, nonce: string, timestamp: string): string {
  return `${clientKeyId}${nonce}${timestamp}`
}

/** base64( HMAC-SHA256( base64-decoded secret, client_key_id+nonce+timestamp ) ). */
export function lmaxSignature(secretB64: string, clientKeyId: string, nonce: string, timestamp: string): string {
  return createHmac('sha256', Buffer.from(secretB64, 'base64'))
    .update(lmaxAuthMessage(clientKeyId, nonce, timestamp))
    .digest('base64')
}

interface CachedToken {
  token: string
  at: number
}
const TOKEN_TTL_MS = 4 * 60_000
/** Bounded so a long-lived worker can't accumulate one entry per key it ever saw. */
const TOKEN_CACHE_MAX = 500
const tokenCache = new Map<string, CachedToken>()

/**
 * The cache key MUST bind the secret, not just the account.
 *
 * /api/connections/lmax is unauthenticated by design, and `client_key_id` is an
 * account identifier rather than a secret. Keyed on `${host}|${clientKeyId}`
 * alone, anyone who knew a victim's key id could — within the TTL of the
 * victim's own request — POST any non-blank secret and have it served the
 * cached token, executing against the victim's account with no signature ever
 * checked. Hashing the secret in means a wrong secret simply misses the cache
 * and has to survive /v1/authenticate like any other first request.
 */
function tokenCacheKey(host: string, clientKeyId: string, secretB64: string): string {
  const digest = createHmac('sha256', 'lmax-token-cache').update(secretB64).digest('base64')
  return `${host}|${clientKeyId}|${digest}`
}

/** Drop the oldest entries once the map outgrows its cap. */
function evictOldestTokens(): void {
  if (tokenCache.size <= TOKEN_CACHE_MAX) return
  const byAge = [...tokenCache.entries()].sort((a, b) => a[1].at - b[1].at)
  for (const [key] of byAge.slice(0, tokenCache.size - TOKEN_CACHE_MAX)) tokenCache.delete(key)
}

async function authenticate(host: string, clientKeyId: string, secretB64: string): Promise<string> {
  const timestamp = new Date().toISOString() // YYYY-MM-DDTHH:MM:SS.mmmZ
  const nonce = String(Math.floor(Math.random() * 1e16))
  const signature = lmaxSignature(secretB64, clientKeyId, nonce, timestamp)
  const res = (await $fetch<unknown>(`${host}/v1/authenticate`, {
    method: 'POST',
    body: { client_key_id: clientKeyId, timestamp, nonce, signature }
  })) as { token?: string }
  if (!res?.token) throw new Error('LMAX authentication failed')
  return res.token
}

async function tokenFor(host: string, clientKeyId: string, secretB64: string, force = false): Promise<string> {
  const key = tokenCacheKey(host, clientKeyId, secretB64)
  const hit = tokenCache.get(key)
  if (!force && hit && Date.now() - hit.at < TOKEN_TTL_MS) return hit.token
  const token = await authenticate(host, clientKeyId, secretB64)
  tokenCache.set(key, { token, at: Date.now() })
  evictOldestTokens()
  return token
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

/** Make an authenticated LMAX Account API request, minting + caching the token and
 *  refreshing once on a 401. Resolves to the same LMAX JSON the browser path returns. */
export async function lmaxServerRequest(opts: {
  venueId: string
  environment: 'practice' | 'live'
  clientKeyId: string
  secret: string
  method: 'GET' | 'POST' | 'PUT'
  path: string
  query?: Record<string, string | number>
  body?: unknown
}): Promise<unknown> {
  const hosts = LMAX_ACCOUNT_HOSTS[opts.venueId]
  if (!hosts) throw new Error(`Unknown LMAX venue ${opts.venueId}`)
  const host = hosts[opts.environment]
  const call = (token: string) =>
    $fetch<unknown>(`${host}${opts.path}`, {
      method: opts.method,
      query: opts.query,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: opts.method === 'GET' ? undefined : (opts.body ?? {})
    })
  let token = await tokenFor(host, opts.clientKeyId, opts.secret)
  try {
    return await call(token)
  } catch (err) {
    if (statusOf(err) === 401) {
      token = await tokenFor(host, opts.clientKeyId, opts.secret, true)
      return await call(token)
    }
    throw err
  }
}
