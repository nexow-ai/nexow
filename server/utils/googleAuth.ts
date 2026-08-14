// Server-only Google service-account authentication: the key-file parser, the
// RS256 JWT builder/signer, and the access-token cache. Shared by every Google
// connector (BigQuery, Google Sheets) because the mechanism is identical and only
// the SCOPE differs — which is precisely the part that must stay per-venue, since
// the scope is each connector's authoritative read-only boundary.
//
// NO SDK. Google's official clients are far too heavy for the Cloudflare Workers
// bundle, but every Google API is plain REST once you hold an OAuth token. The
// user pastes their service-account JSON; we mint the token ourselves: build a JWT
// (header/claims base64url), sign it RS256 with node:crypto over the PEM private
// key (nodejs_compat provides createSign on Workers), and exchange it at
// https://oauth2.googleapis.com/token for a ~1h access token.
//
// Kept out of app/ (browser) code: the SERVICE-ACCOUNT PRIVATE KEY must never be
// handled anywhere a widget could reach. Everything here is pure (crypto is
// deterministic) and unit-tested; the network lives in the routes.

import { createSign } from 'node:crypto'

/** The two fields of a service-account key file token minting actually needs. */
export interface ServiceAccount {
  client_email: string
  private_key: string
}

/** Cheap shape probe: a pasted service-account key file is a JSON object, an API
 *  key never is. Connectors that accept EITHER credential (Sheets) branch on this
 *  instead of asking the user to declare which one they pasted. */
export function looksLikeServiceAccountJson(raw: string): boolean {
  return (raw || '').trim().startsWith('{')
}

/** Parse the pasted service-account JSON, insisting on the two fields token
 *  minting needs. The messages spell out what to download because "invalid key"
 *  on a paste box is a dead end. */
export function parseServiceAccount(raw: string): ServiceAccount {
  let parsed: unknown
  try {
    parsed = JSON.parse((raw || '').trim())
  } catch {
    throw new Error('Paste the full service-account JSON key file (IAM → Service accounts → Keys → Add key → JSON)')
  }
  const sa = parsed as Partial<ServiceAccount> | null
  if (!sa || typeof sa !== 'object' || typeof sa.client_email !== 'string' || !sa.client_email) {
    throw new Error('Service-account JSON is missing "client_email" — paste the whole key file, not just the key')
  }
  if (typeof sa.private_key !== 'string' || !sa.private_key.includes('PRIVATE KEY')) {
    throw new Error('Service-account JSON is missing a PEM "private_key" — paste the whole key file, not just the key')
  }
  return { client_email: sa.client_email, private_key: sa.private_key }
}

/** RFC 7515 base64url: standard base64 with the URL-safe alphabet, no padding. */
export function b64url(input: Buffer | string): string {
  return (typeof input === 'string' ? Buffer.from(input, 'utf8') : input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** The OAuth token endpoint — both the JWT audience and where it is exchanged. */
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'

/** Build the JWT claim set for a service-account bearer grant (pure — `nowSec`
 *  injected for tests). Google requires iss = the service account, aud = the
 *  token endpoint, and caps exp at one hour out. */
export function buildServiceAccountClaims(
  clientEmail: string,
  scope: string,
  nowSec: number
): Record<string, string | number> {
  return {
    iss: clientEmail,
    scope,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSec,
    exp: nowSec + 3600
  }
}

/** Assemble and RS256-sign the JWT: base64url(header).base64url(claims) signed
 *  with the service account's PEM key via node:crypto (SHA-256 + RSASSA-PKCS1-v1_5
 *  — deterministic, so tests can round-trip verify with a throwaway key). */
export function signServiceAccountJwt(
  sa: ServiceAccount,
  scope: string,
  nowSec = Math.floor(Date.now() / 1000)
): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify(buildServiceAccountClaims(sa.client_email, scope, nowSec)))
  const signingInput = `${header}.${claims}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  const signature = b64url(signer.sign(sa.private_key))
  return `${signingInput}.${signature}`
}

// ---------------------------------------------------------------------------
// Token cache. Google access tokens live ~60min; caching ~50min means one
// signature + one token round-trip per key per Worker instance, not per request.
// Keyed by (client_email, scope) — NEVER by (or storing) the private key — so a
// token minted for one connector's read-only scope can never be reused by
// another connector that asked for a different one.
// ---------------------------------------------------------------------------

export const GOOGLE_TOKEN_TTL_MS = 50 * 60_000

const tokenCache = new Map<string, { token: string; expiresAt: number }>()

function cacheKey(clientEmail: string, scope: string): string {
  return `${clientEmail}\0${scope}`
}

/** The cached access token for a (service account, scope), or null when
 *  absent/expired. */
export function getCachedGoogleToken(clientEmail: string, scope: string, nowMs = Date.now()): string | null {
  const hit = tokenCache.get(cacheKey(clientEmail, scope))
  if (!hit || hit.expiresAt <= nowMs) return null
  return hit.token
}

/** Cache a freshly minted access token for ~50 minutes. */
export function setCachedGoogleToken(
  clientEmail: string,
  scope: string,
  token: string,
  nowMs = Date.now()
): void {
  tokenCache.set(cacheKey(clientEmail, scope), { token, expiresAt: nowMs + GOOGLE_TOKEN_TTL_MS })
}

/** Test hook: the cache is module-level state, so suites reset it between cases. */
export function clearGoogleTokenCache(): void {
  tokenCache.clear()
}
