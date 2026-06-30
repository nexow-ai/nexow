// Coinbase (Advanced Trade) — US-regulated spot crypto, data + trading.
//
// Coinbase serves no CORS headers for our origin AND signs every request with a
// short-lived ES256 JWT over the user's EC private key, so ALL calls route through
// the Nitro proxy at /api/connectors/coinbase (the JWT is minted server-side,
// keeping the raw private key off the wire to anyone but Coinbase). These CDP keys
// have no public sandbox, so the venue is live-only — no environment split, like
// Alpha Vantage. Spot has no margin/positions concept: holdings surface as long
// pseudo-positions exactly like Binance spot.
//
// The browser-safe symbol/candle/order mappers below are pure and unit-tested.
// Anything that needs the private key (JWT signing) lives server-side in
// `server/utils/coinbase.ts` — never import that here.

import type { Candle, DataParams, OrderParams, OrderResult, Position } from '~/utils/widgetContract'
import { numOr, toCandle } from '~/utils/num'
import { pollingSubscribe } from '~/utils/pollingSubscribe'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Pure symbol / candle / order mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** BTC/USD, btc_usd, BTC USD -> BTC-USD (Coinbase product ids use a dash). */
export function coinbaseProduct(symbol: string): string {
  return (symbol || 'BTC-USD').trim().toUpperCase().replace(/[/_\s]+/g, '-')
}

/** Base asset of a product id (BTC-USD -> BTC). */
export function baseAssetOf(product: string): string {
  return coinbaseProduct(product).split('-')[0] ?? product
}

// Common interval -> Coinbase granularity enum + its length in seconds (used to
// span the requested candle count back from now, and to pick a poll cadence).
const GRANULARITY: Record<string, { gran: string; seconds: number }> = {
  '1m': { gran: 'ONE_MINUTE', seconds: 60 },
  '5m': { gran: 'FIVE_MINUTE', seconds: 300 },
  '15m': { gran: 'FIFTEEN_MINUTE', seconds: 900 },
  '30m': { gran: 'THIRTY_MINUTE', seconds: 1800 },
  '1h': { gran: 'ONE_HOUR', seconds: 3600 },
  '2h': { gran: 'TWO_HOUR', seconds: 7200 },
  '6h': { gran: 'SIX_HOUR', seconds: 21600 },
  '1d': { gran: 'ONE_DAY', seconds: 86400 }
}

/** Resolve an interval string to its Coinbase granularity + period seconds. */
export function coinbaseGranularity(interval?: string): { gran: string; seconds: number } {
  return GRANULARITY[(interval || '1h').trim()] ?? GRANULARITY['1h']!
}

interface CoinbaseCandle {
  start?: string | number
  low?: string | number
  high?: string | number
  open?: string | number
  close?: string | number
  volume?: string | number
}

/** Map Coinbase candles to the normalized shape. Coinbase returns them
 *  newest-first with `start` in unix SECONDS; we sort ascending and drop any
 *  non-finite row rather than charting a NaN. */
export function mapCoinbaseCandles(candles: CoinbaseCandle[]): Candle[] {
  return candles
    .map((c) => toCandle({ time: c.start, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }))
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time)
}

// Quote stablecoins are cash, not holdings — excluded from spot pseudo-positions.
const COINBASE_STABLES = new Set(['USD', 'USDC', 'USDT', 'DAI', 'PYUSD'])

interface CoinbaseOrderResponse {
  success?: boolean
  success_response?: { order_id?: string; product_id?: string; side?: string }
  error_response?: { message?: string; error?: string; preview_failure_reason?: string }
  order_id?: string
}

/** Build a Coinbase `order_configuration` from a widget OrderParams. Market orders
 *  size by `base_size`; limit orders add a price under `limit_limit_gtc`. Throws on
 *  zero units or a limit order without a price. */
export function coinbaseOrderConfig(params: OrderParams): Record<string, unknown> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const base_size = String(Math.abs(params.units))
  if (params.type === 'limit') {
    if (!params.price) throw new Error('Limit orders require a price')
    return { limit_limit_gtc: { base_size, limit_price: String(params.price), post_only: false } }
  }
  return { market_market_ioc: { base_size } }
}

/** Map a Coinbase order-placement response to the normalized OrderResult. Coinbase
 *  acks asynchronously (the response carries no fill), so units/instrument come
 *  from the request and status is 'pending'. Throws with Coinbase's reason on a
 *  rejected order. */
export function mapCoinbaseOrderResult(res: CoinbaseOrderResponse, req: { symbol: string; units: number }): OrderResult {
  if (res.success === false || (!res.success && !res.success_response)) {
    const r = res.error_response
    throw new Error(r?.message || r?.preview_failure_reason || r?.error || 'Coinbase order rejected')
  }
  const ok = res.success_response
  return {
    provider: 'coinbase',
    status: 'pending',
    orderId: ok?.order_id || res.order_id,
    instrument: ok?.product_id || coinbaseProduct(req.symbol),
    units: req.units
  }
}

// ---------------------------------------------------------------------------
// Proxy transport + REST helpers — every call signs via the Nitro proxy.
// ---------------------------------------------------------------------------

interface CoinbaseAccount {
  uuid?: string
  currency?: string
  available_balance?: { value?: string; currency?: string }
  hold?: { value?: string }
}

/** Call the Nitro Coinbase proxy (it mints the JWT and signs). Resolves to the
 *  same Coinbase JSON every caller parses. */
async function coinbaseProxy(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST' | 'DELETE'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  return $fetch('/api/connectors/coinbase', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      apiSecret: conn.meta?.apiSecret || '',
      method: opts.method ?? 'GET',
      path: opts.path,
      query: opts.query ?? {},
      body: opts.body
    }
  })
}

async function coinbaseAccounts(conn: ProviderConnection): Promise<CoinbaseAccount[]> {
  const res = (await coinbaseProxy(conn, { path: '/api/v3/brokerage/accounts', query: { limit: 250 } })) as {
    accounts?: CoinbaseAccount[]
  }
  return res.accounts ?? []
}

/** Fetch up to `limit` (≤350) candles for the symbol, spanning back from now. */
async function coinbaseCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const product = coinbaseProduct(params.symbol)
  const { gran, seconds } = coinbaseGranularity(params.interval)
  const end = Math.floor(Date.now() / 1000)
  const start = end - limit * seconds
  const res = (await coinbaseProxy(conn, {
    path: `/api/v3/brokerage/products/${encodeURIComponent(product)}/candles`,
    query: { start, end, granularity: gran }
  })) as { candles?: CoinbaseCandle[] }
  return mapCoinbaseCandles(res.candles ?? [])
}

export const coinbase: MarketProvider = {
  id: 'coinbase',
  name: 'Coinbase',
  description: 'US-regulated spot crypto candles, account and trading via the Coinbase Advanced Trade API.',
  spec: {
    symbolFormat: 'BASE-QUOTE product id',
    symbolExamples: ['BTC-USD', 'ETH-USD', 'SOL-USD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '2h', '6h', '1d']
  },
  requiresKey: true,
  scopes: ['both'],
  multiAccount: false,
  fields: [],
  async validate({ apiKey, meta }) {
    const conn: ProviderConnection = { providerId: 'coinbase', apiKey, meta }
    // Listing accounts both verifies the key/private-key pair and proves trading
    // reach. Coinbase wallets are per-currency rather than one trading account, so
    // we present a single synthetic spot account the widget targets.
    try {
      await coinbaseAccounts(conn)
    } catch {
      throw new Error('Invalid Coinbase API key or private key')
    }
    return { accounts: [{ id: 'spot', label: 'Spot', currency: 'USD' }] }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Coinbase to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 350)
    return coinbaseCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Coinbase to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await coinbaseCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: coinbaseGranularity(params.interval).seconds <= 300 ? 3000 : 15000,
      onError
    })
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Coinbase to read account data')
    // Spot has no margin/NAV; surface the USD/stablecoin cash and count the
    // non-stable assets held (entry prices aren't exposed per-wallet).
    const accounts = await coinbaseAccounts(conn)
    let cash = 0
    let held = 0
    for (const a of accounts) {
      const bal = numOr(a.available_balance?.value, 0) + numOr(a.hold?.value, 0)
      if (bal <= 0) continue
      if (COINBASE_STABLES.has(a.currency ?? '')) cash += bal
      else held += 1
    }
    return {
      provider: 'coinbase',
      accountId: 'spot',
      currency: 'USD',
      balance: cash,
      nav: cash,
      unrealizedPL: 0,
      realizedPL: 0,
      marginUsed: 0,
      marginAvailable: cash,
      openPositionCount: held,
      openTradeCount: 0
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Coinbase to read positions')
    // Non-stable holdings as long pseudo-positions (entry price unknown).
    const accounts = await coinbaseAccounts(conn)
    return accounts
      .map((a) => ({ asset: a.currency ?? '', qty: numOr(a.available_balance?.value, 0) + numOr(a.hold?.value, 0) }))
      .filter((a) => a.qty > 0 && !COINBASE_STABLES.has(a.asset))
      .map((a) => ({
        provider: 'coinbase',
        symbol: `${a.asset}-USD`,
        units: a.qty,
        side: 'long' as const,
        averagePrice: 0,
        unrealizedPL: 0,
        realizedPL: 0,
        marginUsed: 0
      }))
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Coinbase to trade')
    const order = {
      client_order_id: crypto.randomUUID(),
      product_id: coinbaseProduct(params.symbol),
      side: params.units > 0 ? 'BUY' : 'SELL',
      order_configuration: coinbaseOrderConfig(params)
    }
    const res = (await coinbaseProxy(conn, {
      method: 'POST',
      path: '/api/v3/brokerage/orders',
      body: order
    })) as CoinbaseOrderResponse
    return mapCoinbaseOrderResult(res, params)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Coinbase to trade')
    // Spot has no position to flatten; "closing" means market-selling the full
    // available base balance (mirrors Binance spot).
    const product = coinbaseProduct(params.symbol)
    const base = baseAssetOf(product)
    const accounts = await coinbaseAccounts(conn)
    const qty = numOr(accounts.find((a) => a.currency === base)?.available_balance?.value, 0)
    if (!(qty > 0)) throw new Error(`No ${base} balance to close on Coinbase`)
    const order = {
      client_order_id: crypto.randomUUID(),
      product_id: product,
      side: 'SELL',
      order_configuration: { market_market_ioc: { base_size: String(qty) } }
    }
    const res = (await coinbaseProxy(conn, {
      method: 'POST',
      path: '/api/v3/brokerage/orders',
      body: order
    })) as CoinbaseOrderResponse
    return mapCoinbaseOrderResult(res, { symbol: product, units: -qty })
  }
}
