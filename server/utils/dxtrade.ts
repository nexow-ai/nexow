// DXtrade — server-side session handling for the DXtrade proxy. DXtrade (by
// Devexperts) is white-labelled: every broker / prop firm runs its own server,
// so the host is the URL the trader logs in at (SSRF-gated by brokerOrigin) and
// the REST API sits under its standard `/dxsca-web` path. Verified against the
// official "DX REST API" specification (demo-xt.dx.trade/dxweb/specs/DX_REST_API.html):
//
//   POST /dxsca-web/login { username, domain, password } → { sessionToken, timeout }
//   Every later call: header `Authorization: DXAPI <sessionToken>`; an expired
//   token answers 401 and the client must log in again.
//   GET /dxsca-web/users/<username@domain>          → { userDetails: [{ accounts: [{ account, baseCurrency, accountStatus }] }] }
//   GET /dxsca-web/accounts/<code>/metrics?include-positions=true
//        → { metrics: [{ balance, equity, openPl, availableFunds, initialMargin, … ,
//                        positions: [{ symbol, quantity (signed), avgOpenPrice, openPl, … }] }] }
//
// Whether REST access is enabled is the FIRM's setting: many prop firms keep it
// off, in which case login fails here with their 401/403.

import { createHash } from 'node:crypto'
import { brokerOrigin } from './brokerHost'

// The inactivity timeout is server-configured; re-login after 10 min idle-safe.
const SESSION_TTL_MS = 10 * 60_000
const sessionCache = new Map<string, { token: string; at: number; accounts?: DxtradeAccountRow[] }>()

export interface DxtradeCreds {
  serverUrl: string
  username: string
  domain: string
  password: string
}

function upstreamError(message: string, statusCode: number): Error {
  const e = new Error(message) as Error & { statusCode?: number }
  e.statusCode = statusCode
  return e
}

export function dxtradeBase(serverUrl: string): string {
  return `${brokerOrigin(serverUrl, 'DXtrade')}/dxsca-web`
}

export function dxtradeCacheKey(base: string, c: DxtradeCreds): string {
  return createHash('sha256').update(`dxtrade|${base}|${c.username}|${c.domain}|${c.password}`).digest('hex')
}

async function token(base: string, c: DxtradeCreds, force = false): Promise<string> {
  const key = dxtradeCacheKey(base, c)
  const hit = sessionCache.get(key)
  if (!force && hit && Date.now() - hit.at < SESSION_TTL_MS) return hit.token
  const res = await $fetch<{ sessionToken?: string }>(`${base}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: { username: c.username, domain: c.domain, password: c.password },
    redirect: 'error'
  })
  if (!res?.sessionToken) throw upstreamError('DXtrade did not return a session token', 502)
  sessionCache.set(key, { token: res.sessionToken, at: Date.now() })
  return res.sessionToken
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

/** Authenticated GET under /dxsca-web, re-logging in once on a 401. */
export async function dxtradeGet<T>(c: DxtradeCreds, path: string, query?: Record<string, string>): Promise<T> {
  const base = dxtradeBase(c.serverUrl)
  const call = async (t: string) =>
    $fetch<T>(`${base}${path}`, {
      method: 'GET',
      query,
      headers: { Authorization: `DXAPI ${t}`, Accept: 'application/json' },
      redirect: 'error'
    }) as Promise<T>
  try {
    return await call(await token(base, c))
  } catch (err) {
    if (statusOf(err) !== 401) throw err
    return await call(await token(base, c, true))
  }
}

export interface DxtradeAccountRow {
  account?: string
  baseCurrency?: string
  accountStatus?: string
}

/** Every account the user owns (cached with the session). */
export async function dxtradeAccounts(c: DxtradeCreds): Promise<DxtradeAccountRow[]> {
  const entry = sessionCache.get(dxtradeCacheKey(dxtradeBase(c.serverUrl), c))
  if (entry?.accounts && Date.now() - entry.at < SESSION_TTL_MS) return entry.accounts
  const res = await dxtradeGet<{ userDetails?: { accounts?: DxtradeAccountRow[] }[] }>(
    c,
    `/users/${encodeURIComponent(`${c.username}@${c.domain}`)}`
  )
  const accounts = (res?.userDetails ?? []).flatMap((u) => (Array.isArray(u?.accounts) ? u.accounts : []))
  const fresh = sessionCache.get(dxtradeCacheKey(dxtradeBase(c.serverUrl), c))
  if (fresh) fresh.accounts = accounts
  return accounts
}

/** Current metrics (with per-position metrics) for one account, plus the
 *  account's base currency (metrics carry none). */
export async function dxtradeMetrics(c: DxtradeCreds, account: string): Promise<Record<string, unknown>> {
  const res = await dxtradeGet<{ metrics?: Record<string, unknown>[] }>(
    c,
    `/accounts/${encodeURIComponent(account)}/metrics`,
    { 'include-positions': 'true' }
  )
  let baseCurrency: string | undefined
  try {
    baseCurrency = (await dxtradeAccounts(c)).find((a) => a.account === account)?.baseCurrency
  } catch {
    // Currency is a label; the metrics themselves are what matter.
  }
  return { ...(res?.metrics?.[0] ?? {}), baseCurrency }
}

/** Test-only: drop all cached sessions. */
export function resetDxtradeSessionCache(): void {
  sessionCache.clear()
}
