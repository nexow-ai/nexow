// Tradovate — cloud futures brokerage (api.tradovate.com): accounts, cash
// balances, positions and futures order routing.
//
// Tradovate auth needs the FULL credential set — username, password, and an
// API key pair (cid + sec from Tradovate → API Access) — exchanged for an
// ~80-minute access token, plus a deviceId. All of that happens SERVER-SIDE in
// the Nitro proxy at /api/connections/tradovate (token cached by credential
// hash; deviceId derived deterministically from username+cid so every proxied
// call counts as one stable "device"). Proxy-only — the password and API
// secret never sit in browser JS (see DIRECT_BLOCKED_VENUES recommendation).
// Hosts: demo demo.tradovateapi.com, live live.tradovateapi.com.
//
// NO CANDLES, deliberately: Tradovate serves market data ONLY over the
// md.tradovateapi.com WebSocket (getChart), which additionally requires a paid
// market-data subscription entitlement on the account. v1 does not wire that
// WS plumbing, so fetchHistory/subscribe say so plainly (the tastytrade /
// browserbase precedent) instead of faking a chart surface.
//
// Positions are keyed by contract id, not symbol — the adapter resolves ids to
// contract names ('ESU5') via /v1/contract/item and caches the mapping, since
// contract identities are stable for the life of the contract.

import type { AccountSummary, Candle, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'

const NO_CANDLES =
  'Tradovate serves no REST candle history (market data is WebSocket-only and needs a market-data subscription) — use another data venue for charts; this connection is for account + trading.'

// ---------------------------------------------------------------------------
// Pure mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** Canonical Tradovate contract symbol ('ESU5', 'MNQZ5') — uppercased + trimmed. */
export function tradovateSymbol(symbol: string): string {
  return (symbol || 'ESU5').trim().toUpperCase()
}

/** Build a Tradovate order request. Direction rides in `action` (Buy/Sell);
 *  quantity is the absolute contract count. `isAutomated: true` is Tradovate's
 *  required honesty flag for non-manual order flow — Nexow widgets/bots place
 *  orders programmatically, so it is always set. Throws on zero units or a
 *  priceless limit. */
export function tradovateOrderBody(
  params: OrderParams,
  account: { id: number; name: string }
): Record<string, unknown> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const body: Record<string, unknown> = {
    accountSpec: account.name,
    accountId: account.id,
    action: params.units > 0 ? 'Buy' : 'Sell',
    symbol: tradovateSymbol(params.symbol),
    orderQty: Math.abs(Math.trunc(params.units)),
    orderType: isLimit ? 'Limit' : 'Market',
    isAutomated: true
  }
  if (isLimit) body.price = params.price
  return body
}

/** The order-placement response: an orderId on acceptance, or failureReason /
 *  failureText on rejection (Tradovate rejects with HTTP 200 + fields). */
export interface TradovateOrderResponse {
  orderId?: number | string
  failureReason?: string
  failureText?: string
}

/** Map an order/liquidate response to the normalized OrderResult. Tradovate
 *  fills asynchronously, so an accepted order is pending, never filled. */
export function mapTradovateOrder(res: TradovateOrderResponse, symbol: string, units: number): OrderResult {
  if (res?.orderId != null) {
    return { provider: 'tradovate', status: 'pending', orderId: String(res.orderId), instrument: symbol, units }
  }
  return {
    provider: 'tradovate',
    status: 'rejected',
    instrument: symbol,
    units,
    reason: res?.failureText || res?.failureReason || 'Order rejected'
  }
}

/** One row from GET /v1/position/list. */
export interface TradovateRawPosition {
  id?: number
  accountId?: number
  contractId?: number
  netPos?: number
  netPrice?: number
  prevPos?: number
}

/** Map a Tradovate position to the normalized Position. netPos is signed
 *  contracts; netPrice the volume-weighted entry. The list endpoint carries no
 *  mark price, so unrealized P/L stays 0 (honest) rather than guessing. */
export function mapTradovatePosition(p: TradovateRawPosition, contractName: string): Position {
  const units = numOr(p.netPos, 0)
  return {
    provider: 'tradovate',
    symbol: contractName,
    units,
    side: units > 0 ? 'long' : units < 0 ? 'short' : 'flat',
    averagePrice: numOr(p.netPrice, 0),
    unrealizedPL: 0,
    realizedPL: 0,
    marginUsed: 0
  }
}

/** The cash-balance snapshot from POST /v1/cashBalance/getcashbalancesnapshot. */
export interface TradovateCashSnapshot {
  totalCashValue?: number
  netLiq?: number
  openPnL?: number
  realizedPnL?: number
  totalPnL?: number
  initialMargin?: number
  maintenanceMargin?: number
}

/** Map an account + its cash snapshot to the normalized AccountSummary. */
export function mapTradovateAccount(
  account: { id?: number; name?: string; currencyName?: string },
  snap: TradovateCashSnapshot,
  openPositions: number
): AccountSummary {
  const balance = numOr(snap.totalCashValue, 0)
  const unrealizedPL = numOr(snap.openPnL, 0)
  const nav = numOr(snap.netLiq, balance + unrealizedPL)
  const marginUsed = numOr(snap.initialMargin, numOr(snap.maintenanceMargin, 0))
  return {
    provider: 'tradovate',
    accountId: String(account.id ?? ''),
    currency: account.currencyName || 'USD',
    balance,
    nav,
    unrealizedPL,
    realizedPL: numOr(snap.realizedPnL, 0),
    marginUsed,
    marginAvailable: nav - marginUsed,
    openPositionCount: openPositions,
    openTradeCount: openPositions
  }
}

// ---------------------------------------------------------------------------
// Transport — everything goes through the Nitro proxy (it mints the token).
// ---------------------------------------------------------------------------

function tradovateEnv(conn: ProviderConnection): 'practice' | 'live' {
  return conn.meta?.environment === 'live' ? 'live' : 'practice'
}

async function tradovateFetch(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  return $fetch<unknown>('/api/connections/tradovate', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      secret: conn.meta?.secret,
      cid: conn.meta?.cid,
      sec: conn.meta?.sec,
      appId: conn.meta?.appId,
      environment: tradovateEnv(conn),
      path: opts.path,
      query: opts.query,
      method: opts.method ?? 'GET',
      body: opts.body
    }
  })
}

interface TradovateAccountRow {
  id?: number
  name?: string
  accountType?: string
  active?: boolean
  archived?: boolean
  currencyName?: string
}

/** The selected account row for a connection (id + name — orders need both). */
async function tradovateAccount(conn: ProviderConnection): Promise<{ id: number; name: string; currencyName?: string }> {
  const wanted = conn.meta?.accountId
  if (!wanted) throw new Error('Tradovate account not resolved — reconnect the provider')
  const rows = (await tradovateFetch(conn, { path: '/v1/account/list' })) as TradovateAccountRow[]
  const row = (rows ?? []).find((a) => String(a.id) === wanted)
  if (!row?.id || !row.name) throw new Error('Tradovate account not found — reconnect the provider')
  return { id: row.id, name: row.name, currencyName: row.currencyName }
}

// Contract id → name, cached per environment: contract identities are stable
// for the life of the contract, and re-resolving every position poll would
// multiply request volume.
const contractNameCache = new Map<string, string>()

async function resolveContractName(conn: ProviderConnection, contractId: number): Promise<string> {
  const key = `${tradovateEnv(conn)}:${contractId}`
  const hit = contractNameCache.get(key)
  if (hit) return hit
  try {
    const res = (await tradovateFetch(conn, { path: '/v1/contract/item', query: { id: contractId } })) as {
      name?: string
    }
    const name = res?.name || String(contractId)
    contractNameCache.set(key, name)
    return name
  } catch {
    return String(contractId) // still render the position, just less prettily
  }
}

interface RawWithName {
  raw: TradovateRawPosition
  name: string
}

async function tradovateOpenPositions(conn: ProviderConnection): Promise<RawWithName[]> {
  const account = await tradovateAccount(conn)
  const rows = (await tradovateFetch(conn, { path: '/v1/position/list' })) as TradovateRawPosition[]
  const open = (rows ?? []).filter((p) => p.accountId === account.id && numOr(p.netPos, 0) !== 0)
  return Promise.all(
    open.map(async (raw) => ({ raw, name: raw.contractId ? await resolveContractName(conn, raw.contractId) : '' }))
  )
}

export const tradovate: MarketProvider = {
  id: 'tradovate',
  name: 'Tradovate',
  description:
    'Futures brokerage account state and order routing via the Tradovate API, with a full demo environment. No candle history — market data is WebSocket-only with a paid entitlement, so pair it with a data venue for charts.',
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Demo' },
    { value: 'live', label: 'Live' }
  ],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    if (!apiKey || !meta.secret) throw new Error('Tradovate username and password are required')
    if (!meta.cid || !meta.sec) {
      throw new Error('Tradovate API key CID and secret are required — create them under Tradovate → API Access')
    }
    const conn: ProviderConnection = { providerId: 'tradovate', apiKey, meta: { ...meta, environment } }
    // Listing accounts doubles as the credential check (the proxy mints the
    // access token first; errorText / p-ticket failures surface from there).
    let rows: TradovateAccountRow[]
    try {
      rows = (await tradovateFetch(conn, { path: '/v1/account/list' })) as TradovateAccountRow[]
    } catch (e) {
      const msg = (e as { statusMessage?: string }).statusMessage
      throw new Error(msg || 'Invalid Tradovate credentials')
    }
    const accounts: ConnectionAccount[] = (rows ?? [])
      .filter((a) => a.id && a.name && a.active !== false && !a.archived)
      .map((a) => ({
        id: String(a.id),
        label: a.accountType ? `${a.name} (${a.accountType})` : String(a.name),
        currency: a.currencyName
      }))
    if (!accounts.length) throw new Error('No active Tradovate accounts found for these credentials')
    return { environment, accounts }
  },
  fetchHistory: (): Promise<Candle[]> => {
    throw new Error(NO_CANDLES)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NO_CANDLES)
    return () => {}
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Tradovate to read account data')
    const account = await tradovateAccount(conn)
    const [snap, positions] = await Promise.all([
      tradovateFetch(conn, {
        method: 'POST',
        path: '/v1/cashBalance/getcashbalancesnapshot',
        body: { accountId: account.id }
      }) as Promise<TradovateCashSnapshot>,
      tradovateOpenPositions(conn)
    ])
    return mapTradovateAccount(account, snap ?? {}, positions.length)
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Tradovate to read positions')
    const positions = await tradovateOpenPositions(conn)
    return positions.map(({ raw, name }) => mapTradovatePosition(raw, name))
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Tradovate to trade')
    const account = await tradovateAccount(conn)
    const res = (await tradovateFetch(conn, {
      method: 'POST',
      path: '/v1/order/placeorder',
      body: tradovateOrderBody(params, account)
    })) as TradovateOrderResponse
    return mapTradovateOrder(res, tradovateSymbol(params.symbol), Math.trunc(params.units))
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Tradovate to trade')
    const account = await tradovateAccount(conn)
    const symbol = tradovateSymbol(params.symbol)
    // Tradovate has a real flatten endpoint — find the contract behind the
    // symbol and liquidate it at market.
    const positions = await tradovateOpenPositions(conn)
    const pos = positions.find(({ raw, name }) => {
      const units = numOr(raw.netPos, 0)
      const side = units > 0 ? 'long' : 'short'
      return name.toUpperCase() === symbol && (!params.side || side === params.side)
    })
    if (!pos?.raw.contractId) {
      return { provider: 'tradovate', status: 'unknown', instrument: symbol, units: 0, reason: 'No open position to close' }
    }
    const res = (await tradovateFetch(conn, {
      method: 'POST',
      path: '/v1/order/liquidateposition',
      body: { accountId: account.id, contractId: pos.raw.contractId, admin: false }
    })) as TradovateOrderResponse
    // Signed by the closing direction: flattening a long sells, a short buys.
    return mapTradovateOrder(res, symbol, -numOr(pos.raw.netPos, 0))
  }
}
