// Charles Schwab — server-side OAuth token helpers for the Trader API proxy.
//
// Schwab auth is OAuth2 with famously short leases: access tokens live 30
// MINUTES and refresh tokens live 7 DAYS (minted once by the user via Schwab's
// LMS callback dance on developer.schwab.com). The connection stores the app
// key + app secret + refresh token; this module exchanges the refresh token for
// an access token at https://api.schwabapi.com/v1/oauth/token using HTTP Basic
// `base64(app_key:app_secret)`, and caches the minted token for ~25 minutes so
// a busy dashboard doesn't re-mint on every call. The cache key is a SHA-256
// hash of the credentials — never the raw refresh token — so token material
// can't leak through cache introspection or logs.
//
// The 7-day refresh-token expiry is Schwab's best-known developer pain; the
// mint path detects it and throws a message that says exactly how to fix it.

import { createHash } from 'node:crypto'

export const SCHWAB_API_HOST = 'https://api.schwabapi.com'
export const SCHWAB_TOKEN_URL = `${SCHWAB_API_HOST}/v1/oauth/token`

/** HTTP Basic authorization header for the token exchange: base64(key:secret). */
export function schwabBasicAuth(appKey: string, appSecret: string): string {
  return `Basic ${Buffer.from(`${appKey}:${appSecret}`).toString('base64')}`
}

/** Cache key for a minted access token — a hash of the credential triple, so the
 *  map never holds (or exposes) raw key material as a key. */
export function schwabTokenCacheKey(appKey: string, refreshToken: string): string {
  return createHash('sha256').update(`${appKey}|${refreshToken}`).digest('hex')
}

// Access tokens live 30 minutes; refresh at 25 so a token minted just before the
// cache expiry is never used dead.
const TOKEN_TTL_MS = 25 * 60_000
const tokenCache = new Map<string, { token: string; at: number }>()

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

/** Mint (or reuse) a Schwab access token from the stored refresh token. Throws a
 *  human-readable error on the classic failure mode: the 7-day refresh expiry. */
export async function schwabAccessToken(opts: {
  appKey: string
  appSecret: string
  refreshToken: string
  force?: boolean
}): Promise<string> {
  const key = schwabTokenCacheKey(opts.appKey, opts.refreshToken)
  const hit = tokenCache.get(key)
  if (!opts.force && hit && Date.now() - hit.at < TOKEN_TTL_MS) return hit.token
  let res: { access_token?: string; error?: string; error_description?: string }
  try {
    res = await $fetch<{ access_token?: string; error?: string; error_description?: string }>(SCHWAB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: schwabBasicAuth(opts.appKey, opts.appSecret),
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: opts.refreshToken }).toString()
    })
  } catch (err) {
    const status = statusOf(err)
    // 400/401 from the token endpoint = the credential set itself is bad. The
    // overwhelmingly common cause is the 7-day refresh-token expiry, so say so.
    if (status === 400 || status === 401) {
      const e = new Error(
        'Schwab rejected these credentials. Check the app key/secret — and note Schwab refresh tokens EXPIRE 7 DAYS after minting, so if this connection worked before, run the OAuth flow again and paste a fresh refresh token.'
      ) as Error & { statusCode?: number }
      e.statusCode = 401
      throw e
    }
    throw err
  }
  const token = res?.access_token
  if (!token) {
    const e = new Error('Schwab did not return an access token') as Error & { statusCode?: number }
    e.statusCode = 502
    throw e
  }
  tokenCache.set(key, { token, at: Date.now() })
  return token
}

/** Test-only: drop all cached tokens. */
export function resetSchwabTokenCache(): void {
  tokenCache.clear()
}
