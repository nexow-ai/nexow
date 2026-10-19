// Fetch a keyed venue's account state server-side with DECRYPTED credentials, for
// the executor to watch (Tier 2, read-only). Calls the venue REST directly — the
// browser proxy route (/api/connections/oanda) uses a relative URL that wouldn't
// resolve inside the scheduled task, and the point of Tier 2 is running with no
// browser. v1 supports OANDA open trades; extend per venue as the cloud-account
// allow-list (app/bots/accountProviders) grows.

import type { OpenTrade } from '~/connections/contract'

export type { OpenTrade }

/** A decrypted cloud connection (from bot_connections + secretBox). */
export interface DecryptedConnection {
  providerId: string
  environment: string | null
  accountId: string | null
  credentials: Record<string, string>
}

const OANDA_HOSTS: Record<string, string> = {
  practice: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com'
}

interface OandaTrade {
  id?: string | number
  instrument?: string
  currentUnits?: string | number
  price?: string | number
  openTime?: string
  unrealizedPL?: string | number
}

const num = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** Fetch the connection's currently-open trades. Throws (caught by the executor)
 *  on an unsupported venue, missing token/account, or an upstream error. */
export async function fetchOpenTrades(conn: DecryptedConnection): Promise<OpenTrade[]> {
  if (conn.providerId !== 'oanda') {
    throw new Error(`Cloud account watching isn't supported for '${conn.providerId}'`)
  }
  const apiKey = conn.credentials.apiKey
  if (!apiKey) throw new Error('Missing OANDA token')
  const accountId = conn.accountId || conn.credentials.accountId
  if (!accountId) throw new Error('OANDA account not resolved')
  const env = conn.environment === 'live' ? 'live' : 'practice'

  const res = await $fetch<{ trades?: OandaTrade[] }>(
    `${OANDA_HOSTS[env]}/v3/accounts/${accountId}/openTrades`,
    { headers: { Authorization: `Bearer ${apiKey}`, 'Accept-Datetime-Format': 'RFC3339' } }
  )
  return (res.trades ?? []).map((t) => ({
    id: String(t.id ?? ''),
    instrument: String(t.instrument ?? ''),
    units: num(t.currentUnits),
    price: num(t.price),
    openTime: String(t.openTime ?? ''),
    unrealizedPL: num(t.unrealizedPL)
  }))
}

/** Resolve the venue REST base + auth for a decrypted OANDA connection, throwing
 *  the same diagnoses fetchOpenTrades does. */
function oandaContext(conn: DecryptedConnection): { host: string, accountId: string, headers: Record<string, string> } {
  if (conn.providerId !== 'oanda') {
    throw new Error(`Cloud trading isn't supported for '${conn.providerId}'`)
  }
  const apiKey = conn.credentials.apiKey
  if (!apiKey) throw new Error('Missing OANDA token')
  const accountId = conn.accountId || conn.credentials.accountId
  if (!accountId) throw new Error('OANDA account not resolved')
  const env = conn.environment === 'live' ? 'live' : 'practice'
  return {
    host: OANDA_HOSTS[env]!,
    accountId,
    headers: { Authorization: `Bearer ${apiKey}`, 'Accept-Datetime-Format': 'RFC3339', 'Content-Type': 'application/json' }
  }
}

export interface CloudOrderResult {
  status: 'filled' | 'accepted' | 'rejected'
  instrument: string
  units: number
  price?: number
  reason?: string
}

/** Place a MARKET order on a Tier-2 cloud connection (unattended agent trading).
 *  v1 is deliberately market-only: a resting limit order from an unattended run
 *  outlives the run that placed it, with nobody watching it. */
export async function placeCloudOrder(
  conn: DecryptedConnection,
  input: { symbol: string, units: number }
): Promise<CloudOrderResult> {
  const { host, accountId, headers } = oandaContext(conn)
  const res = await $fetch<{
    orderFillTransaction?: { instrument?: string, units?: string | number, price?: string | number }
    orderCancelTransaction?: { reason?: string }
    orderCreateTransaction?: { instrument?: string, units?: string | number }
  }>(`${host}/v3/accounts/${accountId}/orders`, {
    method: 'POST',
    headers,
    body: {
      order: {
        type: 'MARKET',
        instrument: input.symbol,
        units: String(input.units),
        timeInForce: 'FOK',
        positionFill: 'DEFAULT'
      }
    }
  })
  if (res.orderFillTransaction) {
    return {
      status: 'filled',
      instrument: String(res.orderFillTransaction.instrument ?? input.symbol),
      units: num(res.orderFillTransaction.units),
      price: num(res.orderFillTransaction.price)
    }
  }
  if (res.orderCancelTransaction) {
    return {
      status: 'rejected',
      instrument: input.symbol,
      units: input.units,
      reason: String(res.orderCancelTransaction.reason ?? 'cancelled')
    }
  }
  return {
    status: 'accepted',
    instrument: String(res.orderCreateTransaction?.instrument ?? input.symbol),
    units: num(res.orderCreateTransaction?.units ?? input.units)
  }
}

/** Close an open position (whole side) on a Tier-2 cloud connection. */
export async function closeCloudPosition(
  conn: DecryptedConnection,
  input: { symbol: string, side?: 'long' | 'short' }
): Promise<CloudOrderResult> {
  const { host, accountId, headers } = oandaContext(conn)
  const body: Record<string, string> = {}
  if (input.side === 'short') body.shortUnits = 'ALL'
  else if (input.side === 'long') body.longUnits = 'ALL'
  else {
    body.longUnits = 'ALL'
    body.shortUnits = 'ALL'
  }
  const res = await $fetch<{
    longOrderFillTransaction?: { units?: string | number, price?: string | number }
    shortOrderFillTransaction?: { units?: string | number, price?: string | number }
  }>(`${host}/v3/accounts/${accountId}/positions/${encodeURIComponent(input.symbol)}/close`, {
    method: 'PUT',
    headers,
    body
  })
  const fill = res.longOrderFillTransaction ?? res.shortOrderFillTransaction
  return {
    status: fill ? 'filled' : 'accepted',
    instrument: input.symbol,
    units: num(fill?.units),
    price: fill ? num(fill.price) : undefined
  }
}
