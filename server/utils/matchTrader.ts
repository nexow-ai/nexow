// Match-Trader — server-side session handling for the Match-Trader proxy.
// Match-Trader is a white-label platform: each broker / prop firm (FundedNext,
// E8 Markets, FundingPips, Blue Guardian, …) runs it on its OWN domain, so the
// host is the URL the trader logs in at, validated by brokerOrigin (SSRF gate).
// Verified against the official Platform API docs (app.theneo.io/match-trade/
// platform-api and the MTR Platform API PDF):
//
//   POST {platform}/manager/mtr-login { email, password, brokerId }
//        → { token, tradingAccounts: [{ tradingAccountId, tradingApiToken,
//             offer: { name, currency, demo, system: { uuid, tradingApiDomain } } }] }
//        (older deployments answer `accounts` instead of `tradingAccounts`)
//   GET  {platform}/manager/platform-details → { partnerId, … }  (brokerId == partnerId)
//   GET  {trading}/mtr-api/{systemUuid}/balance
//   GET  {trading}/mtr-api/{systemUuid}/open-positions
//        headers: `Auth-trading-api: <tradingApiToken>` + `Cookie: co-auth=<token>`
//
// The co-auth token lives 1 h (Max-Age=3600 in the docs); sessions are cached
// 50 min by a hash of the credential set, never the raw values.

import { createHash } from 'node:crypto'
import { brokerOrigin } from './brokerHost'

const SESSION_TTL_MS = 50 * 60_000
const sessionCache = new Map<string, { at: number; login: MatchTraderLogin }>()

export interface MatchTraderAccountRow {
  tradingAccountId?: string
  tradingApiToken?: string
  uuid?: string
  offer?: {
    name?: string
    currency?: string
    demo?: boolean
    system?: { uuid?: string; demo?: boolean; tradingApiDomain?: string }
  }
}

export interface MatchTraderLogin {
  token?: string
  tradingAccounts?: MatchTraderAccountRow[]
  accounts?: MatchTraderAccountRow[]
}

export interface MatchTraderCreds {
  platformUrl: string
  email: string
  password: string
  brokerId?: string
}

function upstreamError(message: string, statusCode: number): Error {
  const e = new Error(message) as Error & { statusCode?: number }
  e.statusCode = statusCode
  return e
}

export function matchTraderCacheKey(origin: string, c: MatchTraderCreds): string {
  return createHash('sha256')
    .update(`match-trader|${origin}|${c.email.toLowerCase()}|${c.password}|${c.brokerId ?? ''}`)
    .digest('hex')
}

/** The broker id lives in the platform's public details when the user left it blank. */
async function discoverBrokerId(origin: string): Promise<string> {
  const res = await $fetch<Record<string, unknown>>(`${origin}/manager/platform-details`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error'
  })
  const data = (res?.data ?? res) as Record<string, unknown> | undefined
  const id = data?.partnerId ?? data?.brokerId
  if (id == null || String(id).trim() === '') {
    throw upstreamError('Could not read the broker id from this Match-Trader platform — enter it in the connect form', 400)
  }
  return String(id)
}

async function login(c: MatchTraderCreds, force = false): Promise<{ origin: string; login: MatchTraderLogin }> {
  const origin = brokerOrigin(c.platformUrl, 'Match-Trader')
  const key = matchTraderCacheKey(origin, c)
  const hit = sessionCache.get(key)
  if (!force && hit && Date.now() - hit.at < SESSION_TTL_MS) return { origin, login: hit.login }
  const brokerId = c.brokerId?.trim() || (await discoverBrokerId(origin))
  const res = await $fetch<MatchTraderLogin>(`${origin}/manager/mtr-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: { email: c.email, password: c.password, brokerId },
    redirect: 'error'
  })
  if (!res?.token) throw upstreamError('Match-Trader did not return a session token', 502)
  sessionCache.set(key, { at: Date.now(), login: res })
  return { origin, login: res }
}

export function matchTraderAccountsOf(login: MatchTraderLogin): MatchTraderAccountRow[] {
  const rows = login.tradingAccounts ?? login.accounts
  return Array.isArray(rows) ? rows : []
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

/** Every trading account the login reaches. */
export async function matchTraderAccounts(c: MatchTraderCreds): Promise<MatchTraderAccountRow[]> {
  return matchTraderAccountsOf((await login(c)).login)
}

/** The host serving mtr-api for one account: its system's tradingApiDomain when
 *  the platform announces one (re-validated through the same gate), else the
 *  platform origin itself. */
export function matchTraderTradingOrigin(origin: string, row: MatchTraderAccountRow): string {
  const domain = row.offer?.system?.tradingApiDomain?.trim()
  return domain ? brokerOrigin(domain, 'Match-Trader trading') : origin
}

/** Balance + open positions for one trading account. */
export async function matchTraderSnapshot(
  c: MatchTraderCreds,
  accountId: string
): Promise<{ balance: Record<string, unknown>; positions: Record<string, unknown>[] }> {
  const run = async (force: boolean) => {
    const { origin, login: session } = await login(c, force)
    const row = matchTraderAccountsOf(session).find((a) => String(a.tradingAccountId) === accountId)
    const systemUuid = row?.offer?.system?.uuid
    if (!row?.tradingApiToken || !systemUuid || !/^[A-Za-z0-9-]{1,64}$/.test(systemUuid)) {
      throw upstreamError('Match-Trader account not found — reconnect the provider', 404)
    }
    const base = `${matchTraderTradingOrigin(origin, row)}/mtr-api/${systemUuid}`
    const headers = {
      Accept: 'application/json',
      'Auth-trading-api': row.tradingApiToken,
      Cookie: `co-auth=${session.token}`
    }
    const [balance, positions] = await Promise.all([
      $fetch<Record<string, unknown>>(`${base}/balance`, { method: 'GET', headers, redirect: 'error' }),
      $fetch<{ positions?: Record<string, unknown>[] }>(`${base}/open-positions`, { method: 'GET', headers, redirect: 'error' })
    ])
    return { balance: balance ?? {}, positions: Array.isArray(positions?.positions) ? positions.positions : [] }
  }
  try {
    return await run(false)
  } catch (err) {
    if (statusOf(err) !== 401) throw err
    return await run(true)
  }
}

/** Test-only: drop all cached sessions. */
export function resetMatchTraderSessionCache(): void {
  sessionCache.clear()
}
