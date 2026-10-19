// tastytrade — server-side session minting for the Open API proxy.
//
// tastytrade authenticates with a SESSION: POST /sessions { login, password }
// returns a session token valid 24 hours, sent verbatim (no Bearer prefix) in
// the Authorization header of every later call. The password is a real account
// credential, so the mint happens exclusively server-side and the minted token
// is never returned to the browser — the client always sends login+password to
// the proxy, and the proxy holds the short-lived session in an in-memory cache
// keyed by a SHA-256 hash of the credentials (never the raw values).
//
// Hosts: production api.tastyworks.com, certification api.cert.tastyworks.com.
// Cert is a SEPARATE registration — production logins do not work there (and
// vice versa), which is the most common "invalid credentials" confusion.

import { createHash } from 'node:crypto'

export const TASTYTRADE_HOSTS: Record<'practice' | 'live', string> = {
  practice: 'https://api.cert.tastyworks.com',
  live: 'https://api.tastyworks.com'
}

/** tastytrade rejects requests without a User-Agent, so the proxy always sends one. */
export const TASTYTRADE_USER_AGENT = 'nexow/1.0 (+https://nexow.ai)'

/** Cache key for a minted session — a hash of host + credentials, so the map
 *  never holds the raw login or password as a key. */
export function tastytradeSessionCacheKey(host: string, login: string, password: string): string {
  return createHash('sha256').update(`${host}|${login}|${password}`).digest('hex')
}

// Session tokens live 24h; re-mint after 12h so a cached session is never used
// anywhere near its expiry.
const SESSION_TTL_MS = 12 * 60 * 60_000
const sessionCache = new Map<string, { token: string; at: number }>()

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

/** Mint (or reuse) a tastytrade session token. Throws a human-readable error on
 *  bad credentials, including the cert-vs-production trap. */
export async function tastytradeSessionToken(opts: {
  environment: 'practice' | 'live'
  login: string
  password: string
  force?: boolean
}): Promise<string> {
  const host = TASTYTRADE_HOSTS[opts.environment]
  const key = tastytradeSessionCacheKey(host, opts.login, opts.password)
  const hit = sessionCache.get(key)
  if (!opts.force && hit && Date.now() - hit.at < SESSION_TTL_MS) return hit.token
  let res: { data?: { 'session-token'?: string } }
  try {
    res = await $fetch<{ data?: { 'session-token'?: string } }>(`${host}/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': TASTYTRADE_USER_AGENT },
      body: { login: opts.login, password: opts.password, 'remember-me': false }
    })
  } catch (err) {
    if (statusOf(err) === 401) {
      const envHint =
        opts.environment === 'practice'
          ? ' Note: certification (demo) needs SEPARATE cert credentials registered at developer.tastytrade.com — a production login does not work there.'
          : ' Note: production logins are your real tastytrade credentials — cert-sandbox credentials do not work here.'
      const e = new Error(`tastytrade rejected this login — check the username and password.${envHint}`) as Error & {
        statusCode?: number
      }
      e.statusCode = 401
      throw e
    }
    throw err
  }
  const token = res?.data?.['session-token']
  if (!token) {
    const e = new Error('tastytrade did not return a session token') as Error & { statusCode?: number }
    e.statusCode = 502
    throw e
  }
  sessionCache.set(key, { token, at: Date.now() })
  return token
}

/** Make an authenticated tastytrade request, minting + caching the session and
 *  re-minting once on a 401 (expired/invalidated session). */
export async function tastytradeServerRequest(opts: {
  environment: 'practice' | 'live'
  login: string
  password: string
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  query?: Record<string, string | number>
  body?: unknown
}): Promise<unknown> {
  const host = TASTYTRADE_HOSTS[opts.environment]
  const call = (token: string) =>
    $fetch<unknown>(`${host}${opts.path}`, {
      method: opts.method,
      query: opts.query,
      headers: {
        Authorization: token,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': TASTYTRADE_USER_AGENT
      },
      body: opts.method === 'GET' ? undefined : (opts.body ?? {})
    })
  let token = await tastytradeSessionToken(opts)
  try {
    return await call(token)
  } catch (err) {
    if (statusOf(err) === 401) {
      token = await tastytradeSessionToken({ ...opts, force: true })
      return await call(token)
    }
    throw err
  }
}

/** Test-only: drop all cached sessions. */
export function resetTastytradeSessionCache(): void {
  sessionCache.clear()
}
