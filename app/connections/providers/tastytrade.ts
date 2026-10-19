// tastytrade — options-first US brokerage via the official Open API
// (developer.tastytrade.com): account balances, positions and equity order
// routing.
//
// tastytrade authenticates with a SESSION minted from the user's real login +
// password (POST /sessions → 24h token). That password must never sit in
// browser JS to mint sessions, so every call routes through the Nitro proxy at
// /api/connections/tastytrade, which mints + caches the session server-side
// and NEVER returns it to the browser. Proxy-only (see DIRECT_BLOCKED_VENUES
// recommendation). Environments: production api.tastyworks.com, certification
// (demo) api.cert.tastyworks.com — cert needs a SEPARATE registration from
// developer.tastytrade.com; production logins do not work there.
//
// NO CANDLES, deliberately: tastytrade serves no REST candle history — quotes
// stream over the DXLink WebSocket via short-lived api-quote-tokens, which v1
// does not wire. fetchHistory/subscribe say so plainly (the browserbase /
// postgres precedent) instead of faking a chart surface.
//
// Trading is the honest equity subset: single-leg market/limit Day orders with
// position-aware actions ('Buy to Open' vs 'Buy to Close' etc. — tastytrade
// requires the opening/closing intent, so the adapter reads the live position
// to pick it). Options and futures legs are out of scope.

import type { AccountSummary, Candle, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'

const NO_CANDLES =
  'tastytrade serves no REST candle history — use another data venue for charts; this connection is for account + trading.'

// ---------------------------------------------------------------------------
// Pure mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** Canonical tastytrade equity symbol — uppercased + trimmed. */
export function tastytradeSymbol(symbol: string): string {
  return (symbol || 'AAPL').trim().toUpperCase()
}

/** tastytrade order actions carry opening/closing INTENT, not just direction.
 *  Pick the action from the signed order units and the currently-held units:
 *  buying against a short closes it, selling against a long closes it, and
 *  everything else opens. */
export function tastytradeAction(
  units: number,
  heldUnits: number
): 'Buy to Open' | 'Buy to Close' | 'Sell to Open' | 'Sell to Close' {
  if (units > 0) return heldUnits < 0 ? 'Buy to Close' : 'Buy to Open'
  return heldUnits > 0 ? 'Sell to Close' : 'Sell to Open'
}

/** Build a tastytrade equity order: single leg, Day time-in-force, Market or
 *  Limit. Limit orders need a price-effect (buys are a Debit, sells a Credit).
 *  Throws on zero units or a priceless limit. */
export function tastytradeOrderBody(params: OrderParams, action: string): Record<string, unknown> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const body: Record<string, unknown> = {
    'time-in-force': 'Day',
    'order-type': isLimit ? 'Limit' : 'Market',
    legs: [
      {
        'instrument-type': 'Equity',
        symbol: tastytradeSymbol(params.symbol),
        quantity: Math.abs(Math.trunc(params.units)),
        action
      }
    ]
  }
  if (isLimit) {
    body.price = String(params.price)
    body['price-effect'] = params.units > 0 ? 'Debit' : 'Credit'
  }
  return body
}

/** The order envelope from POST /accounts/{n}/orders. */
export interface TastytradeOrderResponse {
  data?: { order?: { id?: number | string; status?: string } }
  error?: { message?: string }
}

/** Map an order response to the normalized OrderResult. tastytrade fills
 *  asynchronously: Filled → filled, Rejected/Cancelled → their statuses,
 *  anything else with an id (Received/Routed/Live/Contingent) → pending. */
export function mapTastytradeOrder(res: TastytradeOrderResponse, symbol: string, units: number): OrderResult {
  const o = res.data?.order
  if (!o?.id) {
    return {
      provider: 'tastytrade',
      status: 'rejected',
      instrument: symbol,
      units,
      reason: res.error?.message || 'Order rejected'
    }
  }
  const s = (o.status || '').toLowerCase()
  const status: OrderResult['status'] =
    s === 'filled' ? 'filled' : s === 'rejected' ? 'rejected' : s === 'cancelled' || s === 'canceled' ? 'cancelled' : 'pending'
  return { provider: 'tastytrade', status, orderId: String(o.id), instrument: symbol, units }
}

/** One row from GET /accounts/{n}/positions. */
export interface TastytradeRawPosition {
  symbol?: string
  'instrument-type'?: string
  quantity?: number | string
  'quantity-direction'?: 'Long' | 'Short' | 'Zero' | string
  'average-open-price'?: number | string
  'close-price'?: number | string
  multiplier?: number | string
  'realized-day-gain'?: number | string
}

/** Map a tastytrade position to the normalized Position. Direction rides in
 *  quantity-direction (quantity itself is unsigned). The positions endpoint
 *  carries no live mark, so unrealized P/L is computed against close-price —
 *  the latest known close — which is the honest best available. */
export function mapTastytradePosition(p: TastytradeRawPosition): Position {
  const mag = Math.abs(numOr(p.quantity, 0))
  const short = p['quantity-direction'] === 'Short'
  const units = short ? -mag : mag
  const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
  const avg = numOr(p['average-open-price'], 0)
  const close = numOr(p['close-price'], avg)
  const multiplier = numOr(p.multiplier, 1) || 1
  return {
    provider: 'tastytrade',
    symbol: String(p.symbol ?? ''),
    units,
    side,
    averagePrice: avg,
    unrealizedPL: (close - avg) * units * multiplier,
    realizedPL: numOr(p['realized-day-gain'], 0),
    marginUsed: 0
  }
}

// ---------------------------------------------------------------------------
// Transport — everything goes through the Nitro proxy (it mints the session).
// ---------------------------------------------------------------------------

function tastytradeEnv(meta: Record<string, string> | undefined): 'practice' | 'live' {
  return meta?.environment === 'live' ? 'live' : 'practice'
}

async function tastytradeFetch(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST' | 'DELETE'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  return $fetch<unknown>('/api/connections/tastytrade', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      secret: conn.meta?.secret,
      environment: tastytradeEnv(conn.meta),
      path: opts.path,
      query: opts.query,
      method: opts.method ?? 'GET',
      body: opts.body
    }
  })
}

/** The selected account number for a connection, or throw a clear reconnect hint. */
function tastytradeAccountNumber(conn: ProviderConnection): string {
  const id = conn.meta?.accountId
  if (!id) throw new Error('tastytrade account not resolved — reconnect the provider')
  return id
}

async function tastytradePositions(conn: ProviderConnection): Promise<Position[]> {
  const n = tastytradeAccountNumber(conn)
  const res = (await tastytradeFetch(conn, { path: `/accounts/${encodeURIComponent(n)}/positions` })) as {
    data?: { items?: TastytradeRawPosition[] }
  }
  return (res.data?.items ?? []).map(mapTastytradePosition)
}

export const tastytrade: MarketProvider = {
  id: 'tastytrade',
  name: 'tastytrade',
  description:
    'US brokerage account state and equity order routing via the official tastytrade Open API. No candle history — quotes live on the DXLink stream, so pair it with a data venue for charts.',
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Certification (cert)' },
    { value: 'live', label: 'Production' }
  ],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    if (!apiKey || !meta.secret) throw new Error('tastytrade username and password are required')
    const conn: ProviderConnection = { providerId: 'tastytrade', apiKey, meta: { ...meta, environment } }
    // Listing accounts doubles as the login check (the proxy mints a session
    // first; a bad login fails there with the cert-vs-production hint).
    let res: { data?: { items?: { account?: { 'account-number'?: string; nickname?: string; 'account-type-name'?: string } }[] } }
    try {
      res = (await tastytradeFetch(conn, { path: '/customers/me/accounts' })) as typeof res
    } catch (e) {
      const msg = (e as { statusMessage?: string }).statusMessage
      throw new Error(msg || 'Invalid tastytrade credentials')
    }
    const accounts: ConnectionAccount[] = (res.data?.items ?? [])
      .map((i) => i.account)
      .filter((a): a is NonNullable<typeof a> => Boolean(a?.['account-number']))
      .map((a) => ({
        id: String(a['account-number']),
        label: a.nickname || (a['account-type-name'] ? `${a['account-number']} (${a['account-type-name']})` : String(a['account-number']))
      }))
    if (!accounts.length) throw new Error('No tastytrade accounts found for this login')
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
    if (!conn) throw new Error('Connect tastytrade to read account data')
    const n = tastytradeAccountNumber(conn)
    const [balRes, positions] = await Promise.all([
      tastytradeFetch(conn, { path: `/accounts/${encodeURIComponent(n)}/balances` }) as Promise<{
        data?: Record<string, number | string>
      }>,
      tastytradePositions(conn)
    ])
    const b = balRes.data ?? {}
    const open = positions.filter((p) => p.units !== 0).length
    return {
      provider: 'tastytrade',
      accountId: String(b['account-number'] ?? n),
      currency: String(b.currency ?? 'USD'),
      balance: numOr(b['cash-balance'], 0),
      nav: numOr(b['net-liquidating-value'], 0),
      // Positions carry no live mark; this is P/L against the latest close.
      unrealizedPL: positions.reduce((sum, p) => sum + p.unrealizedPL, 0),
      realizedPL: positions.reduce((sum, p) => sum + p.realizedPL, 0),
      marginUsed: numOr(b['maintenance-requirement'], 0),
      marginAvailable: numOr(b['equity-buying-power'], numOr(b['cash-available-to-withdraw'], 0)),
      openPositionCount: open,
      openTradeCount: open
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect tastytrade to read positions')
    return tastytradePositions(conn)
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect tastytrade to trade')
    const n = tastytradeAccountNumber(conn)
    const symbol = tastytradeSymbol(params.symbol)
    // tastytrade actions carry opening/closing intent, so read the live
    // position first to pick 'Buy to Close' vs 'Buy to Open' (etc.).
    const positions = await tastytradePositions(conn)
    const held = positions.find((p) => p.symbol === symbol)?.units ?? 0
    const action = tastytradeAction(params.units, held)
    const res = (await tastytradeFetch(conn, {
      method: 'POST',
      path: `/accounts/${encodeURIComponent(n)}/orders`,
      body: tastytradeOrderBody(params, action)
    })) as TastytradeOrderResponse
    return mapTastytradeOrder(res, symbol, Math.trunc(params.units))
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect tastytrade to trade')
    const n = tastytradeAccountNumber(conn)
    const symbol = tastytradeSymbol(params.symbol)
    const positions = await tastytradePositions(conn)
    const pos = positions.find((p) => p.symbol === symbol && (!params.side || p.side === params.side))
    if (!pos || pos.units === 0) {
      return { provider: 'tastytrade', status: 'unknown', instrument: symbol, units: 0, reason: 'No open position to close' }
    }
    const qty = Math.abs(pos.units)
    const action = pos.side === 'short' ? 'Buy to Close' : 'Sell to Close'
    const res = (await tastytradeFetch(conn, {
      method: 'POST',
      path: `/accounts/${encodeURIComponent(n)}/orders`,
      body: tastytradeOrderBody({ symbol, units: pos.side === 'short' ? qty : -qty }, action)
    })) as TastytradeOrderResponse
    // Signed by the closing direction: selling a long is negative, covering a short positive.
    return mapTastytradeOrder(res, symbol, pos.side === 'short' ? qty : -qty)
  }
}
