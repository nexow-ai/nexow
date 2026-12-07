// TradeLocker — server-side session handling for the TradeLocker proxy.
// Verified against public-api.tradelocker.com (OpenAPI 3 specs per route) and
// the official Python client (TradeLocker/tradelocker-python):
//
//   Hosts:  https://demo.tradelocker.com/backend-api | https://live.tradelocker.com/backend-api
//   Login:  POST /auth/jwt/token { email, password, server } → { accessToken, refreshToken, expireDate }
//           ("server" is the broker/firm server name shown on the web login).
//   List:   GET /auth/jwt/all-accounts → { accounts: [{ id, name, currency, accNum, accountBalance, status }] }
//   Trade:  every /trade/* call needs `Authorization: Bearer` AND an `accNum`
//           header (the account's position in the user's list, NOT its id).
//   Shape:  /trade/accounts/{id}/state and /positions return bare ARRAYS whose
//           column names live in GET /trade/config (accountDetailsConfig /
//           positionsConfig) — so the snapshot zips them here.
//
// Tokens are cached by a hash of the full credential set, never raw values.

import { createHash } from 'node:crypto'

export const TRADELOCKER_HOSTS: Record<'practice' | 'live', string> = {
  practice: 'https://demo.tradelocker.com/backend-api',
  live: 'https://live.tradelocker.com/backend-api'
}

// Access tokens carry their own expireDate; 50 min is well inside it and keeps
// the account list (and its accNum mapping) fresh enough.
const SESSION_TTL_MS = 50 * 60_000

interface Session {
  token: string
  at: number
  accounts?: TradelockerAccountRow[]
  instruments: Map<string, Map<string, string>>
}

const sessionCache = new Map<string, Session>()

export interface TradelockerAccountRow {
  id?: string | number
  name?: string
  currency?: string
  accNum?: string | number
  accountBalance?: string | number
  status?: string
}

export interface TradelockerCreds {
  environment: 'practice' | 'live'
  email: string
  password: string
  server: string
}

function upstreamError(message: string, statusCode: number): Error {
  const e = new Error(message) as Error & { statusCode?: number }
  e.statusCode = statusCode
  return e
}

export function tradelockerCacheKey(c: TradelockerCreds): string {
  return createHash('sha256')
    .update(`tradelocker|${c.environment}|${c.email.toLowerCase()}|${c.password}|${c.server}`)
    .digest('hex')
}

async function session(c: TradelockerCreds, force = false): Promise<Session> {
  const key = tradelockerCacheKey(c)
  const hit = sessionCache.get(key)
  if (!force && hit && Date.now() - hit.at < SESSION_TTL_MS) return hit
  const res = await $fetch<{ accessToken?: string }>(`${TRADELOCKER_HOSTS[c.environment]}/auth/jwt/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: { email: c.email, password: c.password, server: c.server }
  })
  if (!res?.accessToken) throw upstreamError('TradeLocker did not return an access token', 502)
  const fresh: Session = { token: res.accessToken, at: Date.now(), instruments: new Map() }
  sessionCache.set(key, fresh)
  return fresh
}

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

/** Run `fn` with a session, re-logging in once if the token was rejected. */
async function withSession<T>(c: TradelockerCreds, fn: (s: Session) => Promise<T>): Promise<T> {
  try {
    return await fn(await session(c))
  } catch (err) {
    if (statusOf(err) !== 401) throw err
    return await fn(await session(c, true))
  }
}

function get<T>(c: TradelockerCreds, s: Session, path: string, accNum?: string): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${s.token}`, Accept: 'application/json' }
  if (accNum) headers.accNum = accNum
  return $fetch<T>(`${TRADELOCKER_HOSTS[c.environment]}${path}`, { method: 'GET', headers }) as Promise<T>
}

async function accountsOf(c: TradelockerCreds, s: Session): Promise<TradelockerAccountRow[]> {
  if (!s.accounts) {
    const res = await get<{ accounts?: TradelockerAccountRow[] }>(c, s, '/auth/jwt/all-accounts')
    s.accounts = Array.isArray(res?.accounts) ? res.accounts : []
  }
  return s.accounts
}

/** Every account the credential reaches. */
export function tradelockerAccounts(c: TradelockerCreds): Promise<TradelockerAccountRow[]> {
  return withSession(c, (s) => accountsOf(c, s))
}

/** Zip a config column list with a value row into a keyed object. */
export function zipColumns(columns: unknown, row: unknown): Record<string, unknown> {
  const ids = Array.isArray(columns) ? columns.map((col) => String((col as { id?: unknown })?.id ?? '')) : []
  const values = Array.isArray(row) ? row : []
  const out: Record<string, unknown> = {}
  ids.forEach((id, i) => {
    if (id) out[id] = values[i]
  })
  return out
}

export interface TradelockerSnapshot {
  account: { id: string; name?: string; currency?: string }
  state: Record<string, unknown>
  positions: (Record<string, unknown> & { symbol?: string })[]
}

/** Account state + open positions for one account, with column names applied
 *  and instrument ids resolved to names (cached per account for the session). */
export function tradelockerSnapshot(c: TradelockerCreds, accountId: string): Promise<TradelockerSnapshot> {
  return withSession(c, async (s) => {
    const accounts = await accountsOf(c, s)
    const row = accounts.find((a) => String(a.id) === accountId)
    if (!row || row.accNum == null) throw upstreamError('TradeLocker account not found — reconnect the provider', 404)
    const accNum = String(row.accNum)
    const id = encodeURIComponent(accountId)
    type Cfg = { d?: { accountDetailsConfig?: { columns?: unknown }; positionsConfig?: { columns?: unknown } } }
    const [config, state, positions] = await Promise.all([
      get<Cfg>(c, s, '/trade/config', accNum),
      get<{ d?: { accountDetailsData?: unknown } }>(c, s, `/trade/accounts/${id}/state`, accNum),
      get<{ d?: { positions?: unknown[] } }>(c, s, `/trade/accounts/${id}/positions`, accNum)
    ])
    const rows = (positions?.d?.positions ?? []).map((p) => zipColumns(config?.d?.positionsConfig?.columns, p))
    if (rows.length) {
      let names = s.instruments.get(accountId)
      if (!names) {
        names = new Map()
        try {
          const res = await get<{ d?: { instruments?: { tradableInstrumentId?: unknown; name?: unknown }[] } }>(
            c,
            s,
            `/trade/accounts/${id}/instruments`,
            accNum
          )
          for (const ins of res?.d?.instruments ?? []) {
            if (ins?.tradableInstrumentId != null && ins.name) names.set(String(ins.tradableInstrumentId), String(ins.name))
          }
          s.instruments.set(accountId, names)
        } catch {
          // Names are cosmetic: positions still render with the instrument id.
        }
      }
      for (const r of rows) r.symbol = names.get(String(r.tradableInstrumentId)) ?? String(r.tradableInstrumentId ?? '')
    }
    return {
      account: { id: accountId, name: row.name, currency: row.currency },
      state: zipColumns(config?.d?.accountDetailsConfig?.columns, state?.d?.accountDetailsData),
      positions: rows
    }
  })
}

/** Test-only: drop all cached sessions. */
export function resetTradelockerSessionCache(): void {
  sessionCache.clear()
}
