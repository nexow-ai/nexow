// A keyed venue's account and orders, server-side, with DECRYPTED credentials — what
// cloud agents trade and read with when nobody has a browser open.
//
// OANDA is called directly over its REST API, so it works from anywhere, a scheduled task
// included. Every other venue runs its REAL browser adapter (app/connections/providers),
// the way venueRead.ts serves published reads: the adapter calls its own Nitro proxy
// with a relative URL, which resolves inside a request handler (server/plugins/
// internalFetchLength.ts) but not in a bare scheduled task. Cloud agents always run
// inside one — `/_wa/ai/agent`, reached from the deployed backend — so all ~20 trading
// venues work there with no per-venue server code.
//
// ponytail: every internal proxy call shares ONE per-isolate `connection:unknown` rate
// bucket (requestGuards.ts, 120/min), with published feeds; a busy isolate 429s. Raise
// NEXOW_CONNECTION_RPM before reaching for a per-user bucket.

import type { OpenTrade, OrderResult, Position } from '~/connections/contract'
import type { ProviderConnection } from '~/connections/providers/lib/types'
import { canonicalVenueId } from '~/connections/connectionTypes'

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
  status: 'filled' | 'accepted' | 'pending' | 'cancelled' | 'rejected' | 'unknown'
  instrument: string
  units: number
  price?: number
  reason?: string
  orderId?: string
}

/** Venues whose trading needs something only the user's own machine has. */
const NOT_CLOUD_TRADABLE: Record<string, string> = {
  interactive_brokers: 'Interactive Brokers trades through the Client Portal gateway on your own machine, which a cloud agent cannot reach.'
}

/** The adapter-facing view of a decrypted connection (the browser's toRuntimeConn shape). */
export function adapterConnection(
  conn: Pick<DecryptedConnection, 'credentials' | 'environment' | 'accountId'>,
  venueId: string
): ProviderConnection {
  const { apiKey, ...extra } = conn.credentials
  const meta: Record<string, string> = { ...extra }
  if (conn.environment) meta.environment = conn.environment === 'demo' ? 'practice' : conn.environment
  if (conn.accountId) meta.accountId = conn.accountId
  return { providerId: venueId, apiKey: apiKey ?? '', meta }
}

async function venueAdapter(conn: DecryptedConnection, capability: 'placeOrder' | 'closePosition' | 'fetchPositions') {
  const venue = canonicalVenueId(conn.providerId)
  if (!venue) throw new Error('This connection does not record its venue — reconnect it in Connections.')
  const refused = NOT_CLOUD_TRADABLE[venue]
  if (refused) throw new Error(refused)
  const { PROVIDERS } = await import('~/connections')
  const provider = PROVIDERS[venue]
  if (!provider || typeof provider[capability] !== 'function') {
    throw new Error(`Cloud ${capability === 'fetchPositions' ? 'account reads' : 'trading'} isn't supported for '${venue}'`)
  }
  return { provider, runtime: adapterConnection(conn, venue) }
}

/** The adapters reach their venue through this app's own proxy with a relative URL. Run
 *  with no request behind it (a scheduled task: a Copilot background run), that URL has
 *  nothing to resolve against — say so instead of a bare "Failed to parse URL". */
async function viaAdapter<T>(venue: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/failed to parse url|invalid url/i.test(message)) {
      throw new Error(`Cloud trading on '${venue}' works from a widget's agents, not from this background run — only OANDA trades here. Place it from the widget, or connect OANDA.`)
    }
    throw err
  }
}

function fromAdapter(r: OrderResult | undefined, symbol: string, units: number): CloudOrderResult {
  return {
    status: r?.status ?? 'unknown',
    instrument: r?.instrument || symbol,
    units: Number.isFinite(r?.units) ? r!.units : units,
    ...(r?.price != null ? { price: r.price } : {}),
    ...(r?.reason ? { reason: r.reason } : {}),
    ...(r?.orderId ? { orderId: r.orderId } : {})
  }
}

/** The connection's open positions on any venue whose adapter can list them. */
export async function fetchCloudPositions(conn: DecryptedConnection): Promise<Position[]> {
  const { provider, runtime } = await venueAdapter(conn, 'fetchPositions')
  return viaAdapter(runtime.providerId, () => provider.fetchPositions!(runtime))
}

/** Place a MARKET order on a cloud connection (unattended agent trading).
 *  Deliberately market-only: a resting limit order from an unattended run outlives the
 *  run that placed it, with nobody watching it. */
export async function placeCloudOrder(
  conn: DecryptedConnection,
  input: { symbol: string, units: number }
): Promise<CloudOrderResult> {
  if (conn.providerId !== 'oanda') {
    const { provider, runtime } = await venueAdapter(conn, 'placeOrder')
    const result = await viaAdapter(runtime.providerId, () => provider.placeOrder!({ provider: runtime.providerId, symbol: input.symbol, units: input.units, type: 'market' }, runtime))
    return fromAdapter(result, input.symbol, input.units)
  }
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
  if (conn.providerId !== 'oanda') {
    const { provider, runtime } = await venueAdapter(conn, 'closePosition')
    const result = await viaAdapter(runtime.providerId, () => provider.closePosition!({ provider: runtime.providerId, symbol: input.symbol, ...(input.side ? { side: input.side } : {}) }, runtime))
    return fromAdapter(result, input.symbol, 0)
  }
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
