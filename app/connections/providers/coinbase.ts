// Coinbase (Advanced Trade) — US-regulated spot crypto, data + trading.
//
// Two transports, split by what needs the key:
//   - Live market data: streamed browser-DIRECT over Coinbase's public WebSocket
//     (`advanced-trade-ws.coinbase.com`, `ticker` channel). That channel needs no
//     auth, so no key or proxy is involved — exactly like Binance's keyless public
//     stream. WebSocket also has no CORS preflight, so the browser can open it
//     cross-origin even though Coinbase's REST is CORS-blocked.
//   - Everything KEYED (candle history, account, positions, orders): routed through
//     the Nitro proxy at /api/connections/coinbase, which mints the per-request
//     ES256 JWT from the user's EC private key server-side (Coinbase REST sends no
//     CORS headers for our origin, and signing in the browser would expose the raw
//     key). This is why the "connect directly" toggle stays locked-off for keyed
//     calls even though the live chart already streams direct.
//
// CDP keys have no public sandbox, so the venue is live-only — no environment
// split, like Alpha Vantage. Spot has no margin/positions concept: holdings
// surface as long pseudo-positions exactly like Binance spot.
//
// The browser-safe symbol/candle/order mappers below are pure and unit-tested.
// Anything that needs the private key (JWT signing) lives server-side in
// `server/utils/coinbase.ts` — never import that here.

import type { Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { resolveInterval } from './lib/intervals'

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
  // Unsupported intervals used to silently become 1h — see lib/intervals.
  return resolveInterval(interval, GRANULARITY, '1h', 'Coinbase')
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

/** Start-of-bucket unix seconds for a timestamp at a given interval length, e.g.
 *  the 1h candle a tick belongs to. The live ticker stream has no candle concept,
 *  so we bucket ticks ourselves. */
export function bucketStart(timeSec: number, intervalSec: number): number {
  return Math.floor(timeSec / intervalSec) * intervalSec
}

/** Fold a price tick into the in-progress candle for `intervalSec`, opening a fresh
 *  candle when the tick crosses into a new bucket. Pure — returns the new candle
 *  state; the caller emits it. The `ticker` channel carries no per-interval volume,
 *  so synthesized candles carry 0 (REST history candles have the real volume). */
export function foldTickIntoCandle(
  current: Candle | null,
  price: number,
  timeSec: number,
  intervalSec: number
): Candle {
  const start = bucketStart(timeSec, intervalSec)
  if (!current || current.time !== start) {
    return { time: start, open: price, high: price, low: price, close: price, volume: 0 }
  }
  return {
    time: start,
    open: current.open,
    high: Math.max(current.high, price),
    low: Math.min(current.low, price),
    close: price,
    volume: current.volume
  }
}

/** Pull the price out of one Coinbase `ticker` event payload (`events[].tickers[]`).
 *  Returns the last finite price seen, or undefined for a frame without one. */
export function tickerPrice(msg: { channel?: string; events?: { tickers?: { price?: string | number }[] }[] }): number | undefined {
  if (msg?.channel !== 'ticker') return undefined
  let price: number | undefined
  for (const event of msg.events ?? []) {
    for (const t of event.tickers ?? []) {
      const p = Number(t.price)
      if (Number.isFinite(p)) price = p
    }
  }
  return price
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
  return $fetch<unknown>('/api/connections/coinbase', {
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

const COINBASE_WS_URL = 'wss://advanced-trade-ws.coinbase.com'

/** Live candle stream, browser-direct over Coinbase's public `ticker` WebSocket —
 *  keyless, no proxy. Coinbase has no per-interval candle channel below 5m, so we
 *  synthesize the in-progress candle from price ticks at the requested interval.
 *  Reconnects on close/error with capped exponential backoff (reset on a clean
 *  open), mirroring the Binance stream; teardown halts reconnection. */
function coinbaseSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const product = coinbaseProduct(params.symbol)
  const intervalSec = coinbaseGranularity(params.interval).seconds
  let ws: WebSocket | null = null
  let stopped = false
  let retries = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let current: Candle | null = null

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return
    const delay = Math.min(30_000, 1000 * 2 ** retries) + Math.floor(Math.random() * 250)
    retries++
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  const connect = () => {
    if (stopped) return
    ws = new WebSocket(COINBASE_WS_URL)
    ws.onopen = () => {
      retries = 0
      // Unauthenticated ticker subscription — singular `channel`, no jwt.
      ws?.send(JSON.stringify({ type: 'subscribe', product_ids: [product], channel: 'ticker' }))
    }
    ws.onmessage = (ev) => {
      try {
        const price = tickerPrice(JSON.parse(ev.data))
        if (price === undefined) return
        current = foldTickIntoCandle(current, price, Math.floor(Date.now() / 1000), intervalSec)
        cb({ ...current })
      } catch {
        // ignore malformed frames
      }
    }
    ws.onclose = scheduleReconnect
    ws.onerror = () => {
      // Surface as a close so the single reconnect path handles it.
      try {
        ws?.close()
      } catch {
        // already closing
      }
    }
  }

  connect()

  return () => {
    stopped = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    try {
      ws?.close()
    } catch {
      // already closed
    }
  }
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
  subscribe(params, conn, cb) {
    // The live stream is the public, keyless WebSocket — but a Coinbase connection
    // is still required to load the chart's history, so gate on it for parity.
    if (!conn) throw new Error('Connect Coinbase to use this data')
    return coinbaseSubscribe(params, cb)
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
    const account = accounts.find((a) => a.currency === base)
    const qty = numOr(account?.available_balance?.value, 0)
    // `fetchPositions` reports available + hold, but only the AVAILABLE portion
    // can be sold — held units are already committed to resting orders. Selling
    // `qty` is therefore the most that can succeed; what was missing is saying
    // so, since the close otherwise silently flattened less than the position it
    // had just reported. Cancelling the resting orders to free the hold would be
    // a trade the caller never asked for, so we report instead.
    const held = numOr(account?.hold?.value, 0)
    if (!(qty > 0)) {
      throw new Error(
        held > 0
          ? `No available ${base} balance to close on Coinbase — ${held} is held by open orders (cancel them first)`
          : `No ${base} balance to close on Coinbase`
      )
    }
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
    const result = mapCoinbaseOrderResult(res, { symbol: product, units: -qty })
    if (held > 0 && !result.reason) {
      result.reason = `Closed the available ${qty} ${base}; ${held} remains held by open orders and was not closed`
    }
    return result
  }
}
