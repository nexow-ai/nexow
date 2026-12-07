// TopstepX — server-side session handling for the ProjectX Gateway API proxy.
//
// ProjectX is the platform behind TopstepX. Since early 2026 it is exclusive to
// Topstep (the other "X" firms lost their licences), so the official docs list a
// single live host: https://api.topstepx.com (gateway.docs.projectx.com →
// Connection URLs). Auth, verified against those docs and the host's swagger:
//
//   POST /api/Auth/loginKey { userName, apiKey } → { token, success, errorCode }
//
//   - userName is the PLATFORM username (not the e-mail, not an account id);
//     apiKey is generated at topstepx.com/settings?tab=api and needs the paid
//     ProjectX API subscription.
//   - A failed login is still HTTP 200: success=false + errorCode
//     (3 InvalidCredentials, 7 AgreementsNotSigned, 9 ApiSubscriptionNotFound,
//     10 ApiKeyAuthenticationDisabled). Verified by probe: a wrong key returns
//     200 {"token":null,"success":false,"errorCode":3}.
//   - The token is a bearer JWT valid 24 h; logging in again does not revoke
//     the old one, and login is rate-limited like every endpoint (200 req/60 s),
//     so we cache it by a hash of the credential pair (never the raw values).
//
// Every data endpoint is a POST with a JSON body and the same
// { success, errorCode, errorMessage } envelope — business failures also come
// back as HTTP 200, so success is read from the body, never the status.

import { createHash } from 'node:crypto'

export const TOPSTEPX_API = 'https://api.topstepx.com'

// 24 h per the docs; keep a margin so clock skew never serves a dead token.
const TOKEN_TTL_MS = 23 * 60 * 60_000
const tokenCache = new Map<string, { token: string; at: number }>()

const LOGIN_ERRORS: Record<number, string> = {
  3: 'TopstepX rejected the username/API key pair — use your platform username (not your e-mail) and a key from TopstepX → Settings → API',
  7: 'TopstepX requires you to accept pending agreements first — sign in to the TopstepX platform, accept them, then retry',
  9: 'This TopstepX user has no active API subscription — enable ProjectX API access in TopstepX before connecting',
  10: 'API-key login is disabled for this user by the firm'
}

interface Envelope {
  success?: boolean
  errorCode?: number
  errorMessage?: string | null
}

function upstreamError(message: string, statusCode: number): Error {
  const e = new Error(message) as Error & { statusCode?: number }
  e.statusCode = statusCode
  return e
}

/** Cache key for a minted token — a one-way hash of the credential pair. */
export function topstepxTokenCacheKey(userName: string, apiKey: string): string {
  return createHash('sha256').update(`topstepx|${userName.toLowerCase()}|${apiKey}`).digest('hex')
}

/** Log in with the API key (or reuse the cached token). */
export async function topstepxToken(opts: { userName: string; apiKey: string; force?: boolean }): Promise<string> {
  const key = topstepxTokenCacheKey(opts.userName, opts.apiKey)
  const hit = tokenCache.get(key)
  if (!opts.force && hit && Date.now() - hit.at < TOKEN_TTL_MS) return hit.token
  const res = await $fetch<Envelope & { token?: string | null }>(`${TOPSTEPX_API}/api/Auth/loginKey`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: { userName: opts.userName, apiKey: opts.apiKey }
  })
  if (!res?.success || !res.token) {
    const code = Number(res?.errorCode)
    const status = code === 9 || code === 10 || code === 7 ? 403 : 401
    throw upstreamError(LOGIN_ERRORS[code] ?? 'TopstepX login failed', status)
  }
  tokenCache.set(key, { token: res.token, at: Date.now() })
  return res.token
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

/** One authenticated Gateway call (always POST + JSON). Re-logs in once on a
 *  401 (expired token) and turns a success=false envelope into an error. */
export async function topstepxRequest(opts: {
  userName: string
  apiKey: string
  path: string
  body?: Record<string, unknown>
}): Promise<unknown> {
  const call = (token: string) =>
    $fetch<Envelope>(`${TOPSTEPX_API}${opts.path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: opts.body ?? {}
    })
  let res: Envelope
  try {
    res = await call(await topstepxToken(opts))
  } catch (err) {
    if (statusOf(err) !== 401) throw err
    res = await call(await topstepxToken({ ...opts, force: true }))
  }
  if (res && res.success === false) {
    throw upstreamError(res.errorMessage || `TopstepX refused the request (error ${res.errorCode ?? '?'})`, 400)
  }
  return res
}

/** Test-only: drop all cached tokens. */
export function resetTopstepxTokenCache(): void {
  tokenCache.clear()
}
