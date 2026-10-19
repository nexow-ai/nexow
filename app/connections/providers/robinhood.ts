// Robinhood — crypto account, live quotes and trading via the OFFICIAL
// Robinhood Crypto API (docs.robinhood.com/crypto/trading) ONLY. The unofficial
// equities API is deliberately not touched: it is unsanctioned, breaks
// accounts, and has no stable contract. This connector is crypto-only and says
// so.
//
// Auth: an API key from the Robinhood API portal plus the base64 Ed25519
// private key generated alongside it. Every request is signed
// (api_key + timestamp + path + method + body) with that key — signing happens
// exclusively SERVER-SIDE in the Nitro proxy at /api/connections/robinhood
// (server/utils/robinhood.ts), because the raw private key must never sit in
// browser-reachable JS. Proxy-only (see DIRECT_BLOCKED_VENUES recommendation).
//
// Candles: Robinhood serves NO OHLC history — best_bid_ask is a point-in-time
// quote. Like LMAX (same house precedent), `subscribe` synthesizes live
// candles by folding polled mid prices into interval buckets, so charts build
// forward from connect time; fetchHistory says so plainly. Synthesized bars
// carry no volume.

import type { AccountSummary, Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { num, numOr } from '~/utils/num'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { foldTickIntoCandle } from './lib/lmaxApi'
import type { MarketProvider, ProviderConnection } from './lib/types'

const NO_HISTORY =
  'Robinhood serves no candle history — live charts build forward from the quote stream (subscribe); use another data venue for historical charts. This connection is for crypto account + trading.'

// ---------------------------------------------------------------------------
// Pure mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** btc, BTCUSD, BTC/USD, btc-usd -> BTC-USD. Robinhood crypto pairs are
 *  DASH-separated against USD; a bare asset code gets -USD appended. */
export function robinhoodPair(symbol: string): string {
  const s = (symbol || 'BTC-USD').trim().toUpperCase().replace(/[/_\s]+/g, '-')
  if (s.includes('-')) return s
  if (s.endsWith('USD') && s.length > 3) return `${s.slice(0, -3)}-USD`
  return `${s}-USD`
}

/** Bucket sizes (seconds) for synthesized candles — the venue has no native
 *  granularity, these just size the live bucket (LMAX precedent). */
const INTERVAL_SECONDS: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400
}

export const ROBINHOOD_INTERVALS = Object.keys(INTERVAL_SECONDS)

export function robinhoodIntervalSeconds(interval?: string): number {
  return INTERVAL_SECONDS[(interval || '1h').trim()] ?? INTERVAL_SECONDS['1h']!
}

/** Poll cadence for the quote poll behind synthesized candles. */
export function robinhoodPollMs(interval?: string): number {
  const sec = robinhoodIntervalSeconds(interval)
  if (sec <= 60) return 3000
  if (sec <= 1800) return 5000
  return 10_000
}

/** One row from GET /api/v1/crypto/marketdata/best_bid_ask/. `price` is the
 *  venue's own mid; fall back to the spread-inclusive bid/ask average. */
export interface RobinhoodQuote {
  symbol?: string
  price?: number | string
  bid_inclusive_of_sell_spread?: number | string
  ask_inclusive_of_buy_spread?: number | string
}

export function robinhoodQuoteMid(q: RobinhoodQuote | undefined): number | undefined {
  if (!q) return undefined
  const price = num(q.price)
  if (price !== undefined) return price
  const bid = num(q.bid_inclusive_of_sell_spread)
  const ask = num(q.ask_inclusive_of_buy_spread)
  if (bid !== undefined && ask !== undefined) return (bid + ask) / 2
  return bid ?? ask
}

/** Build a Robinhood crypto order. Direction rides in `side`; quantity is the
 *  absolute asset amount (crypto is fractional — no truncation). Every order
 *  needs a unique client_order_id (injectable for tests). Throws on zero units
 *  or a priceless limit. */
export function robinhoodOrderBody(params: OrderParams, clientOrderId?: string): Record<string, unknown> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const qty = Math.abs(params.units)
  const body: Record<string, unknown> = {
    client_order_id: clientOrderId ?? crypto.randomUUID(),
    symbol: robinhoodPair(params.symbol),
    side: params.units > 0 ? 'buy' : 'sell',
    type: isLimit ? 'limit' : 'market'
  }
  if (isLimit) {
    body.limit_order_config = { asset_quantity: qty, limit_price: params.price, time_in_force: 'gtc' }
  } else {
    body.market_order_config = { asset_quantity: qty }
  }
  return body
}

/** The order response from POST /api/v1/crypto/trading/orders/. */
export interface RobinhoodOrderResponse {
  id?: string
  state?: string
  average_price?: number | string | null
  filled_asset_quantity?: number | string
}

/** Map an order response to the normalized OrderResult. open/partially_filled
 *  → pending; failed → rejected. */
export function mapRobinhoodOrder(res: RobinhoodOrderResponse, symbol: string, units: number): OrderResult {
  if (!res?.id) {
    return { provider: 'robinhood', status: 'rejected', instrument: symbol, units, reason: 'Order rejected' }
  }
  const s = (res.state || '').toLowerCase()
  const status: OrderResult['status'] =
    s === 'filled' ? 'filled' : s === 'canceled' || s === 'cancelled' ? 'cancelled' : s === 'failed' || s === 'rejected' ? 'rejected' : 'pending'
  return {
    provider: 'robinhood',
    status,
    orderId: res.id,
    instrument: symbol,
    units,
    price: num(res.average_price ?? undefined)
  }
}

/** One row from GET /api/v1/crypto/trading/holdings/. */
export interface RobinhoodHolding {
  asset_code?: string
  total_quantity?: number | string
  quantity_available_for_trading?: number | string
}

/** Map a holding to the normalized Position. Robinhood crypto is LONG-ONLY and
 *  the holdings endpoint carries no cost basis or mark, so averagePrice and
 *  P/L stay 0 (honest) rather than guessed. */
export function mapRobinhoodHolding(h: RobinhoodHolding): Position {
  const units = numOr(h.total_quantity, 0)
  return {
    provider: 'robinhood',
    symbol: `${String(h.asset_code ?? '').toUpperCase()}-USD`,
    units,
    side: units > 0 ? 'long' : 'flat',
    averagePrice: 0,
    unrealizedPL: 0,
    realizedPL: 0,
    marginUsed: 0
  }
}

// ---------------------------------------------------------------------------
// Transport — everything goes through the Nitro proxy (it signs each request).
// ---------------------------------------------------------------------------

async function robinhoodFetch(
  conn: ProviderConnection,
  opts: {
    method?: 'GET' | 'POST'
    path: string
    query?: Record<string, string | number | (string | number)[]>
    body?: unknown
  }
): Promise<unknown> {
  return $fetch<unknown>('/api/connections/robinhood', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      secret: conn.meta?.secret,
      path: opts.path,
      query: opts.query,
      method: opts.method ?? 'GET',
      body: opts.body
    }
  })
}

async function robinhoodHoldings(conn: ProviderConnection): Promise<RobinhoodHolding[]> {
  const res = (await robinhoodFetch(conn, { path: '/api/v1/crypto/trading/holdings/' })) as {
    results?: RobinhoodHolding[]
  }
  return res.results ?? []
}

async function robinhoodQuote(conn: ProviderConnection, pair: string): Promise<number | undefined> {
  const res = (await robinhoodFetch(conn, {
    path: '/api/v1/crypto/marketdata/best_bid_ask/',
    query: { symbol: pair }
  })) as { results?: RobinhoodQuote[] }
  return robinhoodQuoteMid(res.results?.[0])
}

export const robinhood: MarketProvider = {
  id: 'robinhood',
  name: 'Robinhood',
  description:
    'Crypto account, live quotes and trading via the official Robinhood Crypto API. Live candles are synthesized from quotes (charts build forward from connect time); crypto only — the unofficial equities API is not used.',
  spec: {
    symbolFormat: 'DASH-separated crypto pairs against USD, uppercased',
    symbolExamples: ['BTC-USD', 'ETH-USD', 'DOGE-USD'],
    intervals: ROBINHOOD_INTERVALS
  },
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    if (!apiKey || !meta.secret) {
      throw new Error('Robinhood API key and base64 Ed25519 private key are required (create both in the Robinhood API portal)')
    }
    const conn: ProviderConnection = { providerId: 'robinhood', apiKey, meta }
    let res: { account_number?: string; status?: string; buying_power_currency?: string }
    try {
      res = (await robinhoodFetch(conn, { path: '/api/v1/crypto/trading/accounts/' })) as typeof res
    } catch (e) {
      const msg = (e as { statusMessage?: string }).statusMessage
      throw new Error(msg || 'Robinhood rejected these credentials — check the API key and private key')
    }
    if (!res?.account_number) throw new Error('No Robinhood crypto account found for this API key')
    const accounts: ConnectionAccount[] = [
      { id: String(res.account_number), label: `Robinhood ${res.account_number}`, currency: res.buying_power_currency || 'USD' }
    ]
    return { accounts }
  },
  fetchHistory: (): Promise<Candle[]> => {
    throw new Error(NO_HISTORY)
  },
  subscribe(params: DataParams, conn, cb, onError) {
    if (!conn) throw new Error('Connect Robinhood to use this data')
    const pair = robinhoodPair(params.symbol)
    const intervalSec = robinhoodIntervalSeconds(params.interval)
    // Fold each polled mid into the in-progress bucket (LMAX synth precedent);
    // `current` lives in the closure so each subscription charts its own bars.
    let current: Candle | null = null
    return pollingSubscribe<Candle>({
      fetchLast: async () => {
        const mid = await robinhoodQuote(conn, pair)
        if (mid === undefined) return undefined
        current = foldTickIntoCandle(current, mid, Math.floor(Date.now() / 1000), intervalSec)
        return { ...current }
      },
      onValue: cb,
      baseMs: robinhoodPollMs(params.interval),
      onError
    })
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Robinhood to read account data')
    const [account, holdings] = await Promise.all([
      robinhoodFetch(conn, { path: '/api/v1/crypto/trading/accounts/' }) as Promise<{
        account_number?: string
        buying_power?: number | string
        buying_power_currency?: string
      }>,
      robinhoodHoldings(conn)
    ])
    const held = holdings.filter((h) => numOr(h.total_quantity, 0) > 0)
    // Mark holdings to market with one batched quote read so NAV is real.
    let holdingsValue = 0
    if (held.length) {
      try {
        const quotes = (await robinhoodFetch(conn, {
          path: '/api/v1/crypto/marketdata/best_bid_ask/',
          query: { symbol: held.map((h) => `${String(h.asset_code).toUpperCase()}-USD`) }
        })) as { results?: RobinhoodQuote[] }
        const midByPair = new Map((quotes.results ?? []).map((q) => [String(q.symbol), robinhoodQuoteMid(q)]))
        for (const h of held) {
          const mid = midByPair.get(`${String(h.asset_code).toUpperCase()}-USD`)
          if (mid !== undefined) holdingsValue += numOr(h.total_quantity, 0) * mid
        }
      } catch {
        // quotes are best-effort — NAV falls back to cash only
      }
    }
    const balance = numOr(account.buying_power, 0)
    return {
      provider: 'robinhood',
      accountId: String(account.account_number ?? ''),
      currency: String(account.buying_power_currency ?? 'USD'),
      balance,
      nav: balance + holdingsValue,
      unrealizedPL: 0, // holdings carry no cost basis — not computable honestly
      realizedPL: 0,
      marginUsed: 0, // crypto is unlevered
      marginAvailable: balance,
      openPositionCount: held.length,
      openTradeCount: held.length
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Robinhood to read positions')
    const holdings = await robinhoodHoldings(conn)
    return holdings.filter((h) => numOr(h.total_quantity, 0) > 0).map(mapRobinhoodHolding)
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Robinhood to trade')
    const res = (await robinhoodFetch(conn, {
      method: 'POST',
      path: '/api/v1/crypto/trading/orders/',
      body: robinhoodOrderBody(params)
    })) as RobinhoodOrderResponse
    return mapRobinhoodOrder(res, robinhoodPair(params.symbol), params.units)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Robinhood to trade')
    const pair = robinhoodPair(params.symbol)
    if (params.side === 'short') {
      return { provider: 'robinhood', status: 'unknown', instrument: pair, units: 0, reason: 'Robinhood crypto is long-only — no short position to close' }
    }
    const holdings = await robinhoodHoldings(conn)
    const h = holdings.find((x) => `${String(x.asset_code).toUpperCase()}-USD` === pair)
    // Close what is actually sellable right now (funds settling from a fresh
    // buy are excluded by the venue).
    const qty = numOr(h?.quantity_available_for_trading, numOr(h?.total_quantity, 0))
    if (qty <= 0) {
      return { provider: 'robinhood', status: 'unknown', instrument: pair, units: 0, reason: 'No open position to close' }
    }
    const res = (await robinhoodFetch(conn, {
      method: 'POST',
      path: '/api/v1/crypto/trading/orders/',
      body: robinhoodOrderBody({ symbol: pair, units: -qty })
    })) as RobinhoodOrderResponse
    return mapRobinhoodOrder(res, pair, -qty)
  }
}
