// KuCoin — crypto spot exchange, data + trading.
//
// KuCoin serves NO CORS headers on any endpoint (verified — the public candles
// GET and even the bullet-public POST that mints a WebSocket token are both
// CORS-blocked for our origin), so this venue is the Kraken shape, not the
// Binance shape:
//  - Candle HISTORY is keyless but routed UNSIGNED through the Nitro proxy at
//    /api/connections/kucoin (no key attached — the proxy is pure transport).
//  - LIVE candles poll that same proxy (pollingSubscribe). KuCoin's WebSocket
//    needs a token from POST /api/v1/bullet-public first, and that handshake is
//    CORS-blocked in the browser — honest polling beats a fake "stream" that
//    would need every token mint proxied anyway.
//  - SIGNED account/trading calls add the v2/v3 signature headers server-side
//    (HMAC-SHA256 base64 over timestamp + method + endpoint + body, plus the
//    secret-signed passphrase) so the secret never signs in the browser.
//
// Quirks this adapter normalizes:
//  - Symbols are dash-separated (`BTC-USDT`); a concatenated `BTCUSDT` is split
//    on a known quote.
//  - Candle rows are `[time(s), open, CLOSE, HIGH, low, volume, turnover]` —
//    note the o,c,h,l ORDER (close before high/low!) — newest first, time
//    already in unix SECONDS.
//  - Interval types are worded (`1min`, `1hour`, `1day`, `1week`).
//  - Spot only: holdings surface as long pseudo-positions and "closing" a
//    position means market-selling the held base balance (Binance/Kraken spot
//    parity). There is no demo/sandbox environment.
//
// The pure symbol/type/candle/order mappers below are browser-safe and
// unit-tested. Anything that needs the secret (HMAC signing) lives server-side
// in `server/utils/kucoin.ts` — never import that here.

import type { Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Pure symbol / interval / candle / order mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

// Common quote currencies, longest-first so 'USDT' wins over 'USD' when splitting
// the base off a concatenated symbol (e.g. BTCUSDT -> BTC-USDT).
const QUOTE_CCYS = ['USDT', 'USDC', 'TUSD', 'USD', 'BTC', 'ETH', 'KCS', 'EUR', 'BRL']

/** Canonical KuCoin symbol: dash-separated uppercase (`BTC-USDT`). Other
 *  separators are converted to dashes; a concatenated `BTCUSDT` is split on a
 *  known quote suffix. Defaults to BTC-USDT. */
export function kucoinSymbol(symbol: string): string {
  const raw = (symbol || 'BTC-USDT').trim().toUpperCase().replace(/[/_\s]+/g, '-')
  if (!raw) return 'BTC-USDT'
  if (raw.includes('-')) return raw
  for (const q of QUOTE_CCYS) {
    if (raw.length > q.length && raw.endsWith(q)) return `${raw.slice(0, -q.length)}-${q}`
  }
  return raw
}

// Interval string -> KuCoin candle type (worded granularities).
const TYPE_MAP: Record<string, string> = {
  '1m': '1min',
  '3m': '3min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '1hour',
  '2h': '2hour',
  '4h': '4hour',
  '6h': '6hour',
  '12h': '12hour',
  '1d': '1day',
  '1w': '1week'
}

/** Resolve an interval string to a KuCoin candle type (defaults to 1hour). */
export function kucoinType(interval?: string): string {
  return TYPE_MAP[(interval || '1h').trim()] ?? '1hour'
}

/** Poll cadence for the live-candle fallback: intraday moves matter more often. */
export function kucoinPollMs(interval?: string): number {
  const t = kucoinType(interval)
  return t.endsWith('min') || t.endsWith('hour') ? 15_000 : 30_000
}

/** One /market/candles row: `[time(s), open, close, high, low, volume,
 *  turnover]`, all strings, NEWEST first — note the o,c,h,l order. */
export type KucoinCandleRow = unknown[]

/** Map KuCoin candle rows to ascending normalized candles. Time is already unix
 *  seconds; close comes BEFORE high/low in the row. Drops any non-finite row
 *  rather than charting a NaN. */
export function mapKucoinCandles(rows: KucoinCandleRow[] | undefined): Candle[] {
  return (rows ?? [])
    .map((r) => toCandle({ time: r[0], open: r[1], close: r[2], high: r[3], low: r[4], volume: r[5] }))
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time)
}

/** Build KuCoin order params (sans the required clientOid, which the caller
 *  mints per attempt) from a widget OrderParams. Signed `units` -> side +
 *  absolute base size; limit orders carry a price. Throws on zero units or a
 *  limit order without a price. */
export function kucoinOrderParams(params: OrderParams): Record<string, string> {
  if (!Number.isFinite(params.units) || params.units === 0) {
    throw new Error('Order units must be non-zero')
  }
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const out: Record<string, string> = {
    symbol: kucoinSymbol(params.symbol),
    side: params.units > 0 ? 'buy' : 'sell',
    type: isLimit ? 'limit' : 'market',
    size: String(Math.abs(params.units))
  }
  if (isLimit) out.price = String(params.price)
  return out
}

/** Map a KuCoin order ack (`{ orderId }`) to the normalized OrderResult. KuCoin
 *  acks without fill detail, so instrument/units come from the request and
 *  status is 'pending', mirroring Kraken/Coinbase. */
export function mapKucoinOrderResult(
  ack: { orderId?: string } | undefined,
  req: { symbol: string; units: number }
): OrderResult {
  return {
    provider: 'kucoin',
    status: 'pending',
    orderId: ack?.orderId || undefined,
    instrument: kucoinSymbol(req.symbol),
    units: req.units
  }
}

// Quote stablecoins / fiat are cash, not holdings — excluded from spot
// pseudo-positions and summed as the cash balance (Binance/Kraken parity).
const KUCOIN_STABLES = new Set(['USDT', 'USDC', 'TUSD', 'PYUSD', 'DAI', 'USD', 'EUR', 'BRL'])

/** One /api/v1/accounts row (an account is a currency × type bucket). */
export interface KucoinAccountRow {
  currency?: string
  /** 'main' | 'trade' | 'margin' | … */
  type?: string
  balance?: string | number
  available?: string | number
}

// ---------------------------------------------------------------------------
// Transport — everything REST via the Nitro proxy (KuCoin has no CORS at all).
// ---------------------------------------------------------------------------

async function kucoinPublic(path: string, query: Record<string, string | number>): Promise<unknown> {
  return $fetch<unknown>('/api/connections/kucoin', { method: 'POST', body: { path, query, signed: false } })
}

async function kucoinPrivate(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  return $fetch<unknown>('/api/connections/kucoin', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      secret: conn.meta?.secret || '',
      passphrase: conn.meta?.passphrase || '',
      method: opts.method ?? 'GET',
      path: opts.path,
      query: opts.query ?? {},
      body: opts.body,
      signed: true
    }
  })
}

async function kucoinHistory(params: DataParams): Promise<Candle[]> {
  const symbol = kucoinSymbol(params.symbol)
  const type = kucoinType(params.interval)
  const rows = (await kucoinPublic('/api/v1/market/candles', { type, symbol })) as KucoinCandleRow[]
  const candles = mapKucoinCandles(Array.isArray(rows) ? rows : [])
  // KuCoin returns a fixed window (≤1500 candles); trim to the requested count.
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 1500)
  return candles.slice(-limit)
}

export const kucoin: MarketProvider = {
  id: 'kucoin',
  name: 'KuCoin',
  description:
    'Crypto spot candles, account and trading via the KuCoin REST API. Public data is keyless; trading needs an API key + passphrase.',
  spec: {
    symbolFormat: 'dash-separated: BASE-QUOTE',
    symbolExamples: ['BTC-USDT', 'ETH-USDT', 'SOL-USDT'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  // Data stays keyless (routed unsigned through the proxy); a key is only needed
  // to trade / read account data.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  // KuCoin has no demo/sandbox network; one credential reaches one account.
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const secret = meta.secret || ''
    const passphrase = meta.passphrase || ''
    if (!apiKey || !secret || !passphrase) throw new Error('KuCoin API key, secret and passphrase are required')
    const conn: ProviderConnection = { providerId: 'kucoin', apiKey, meta: { secret, passphrase } }
    // The accounts read doubles as the credential check (a wrong key/secret/
    // passphrase fails auth here with KuCoin's own message).
    try {
      await kucoinPrivate(conn, { path: '/api/v1/accounts' })
    } catch (e) {
      const msg = (e as { data?: { message?: string }; statusMessage?: string }).data?.message
      throw new Error(msg || (e as { statusMessage?: string }).statusMessage || 'Invalid KuCoin API credentials')
    }
    const accounts: ConnectionAccount[] = [{ id: 'spot', label: 'Spot', currency: 'USDT' }]
    return { environment: 'live', accounts }
  },
  fetchHistory: (params) => kucoinHistory(params),
  subscribe: (params, _conn, cb, onError) =>
    pollingSubscribe<Candle>({
      fetchLast: async () => (await kucoinHistory({ ...params, limit: 2 })).at(-1),
      onValue: cb,
      baseMs: kucoinPollMs(params.interval),
      onError
    }),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect KuCoin to read account data')
    // Spot has no margin/NAV concept; sum stable/fiat buckets as cash and count
    // the non-stable assets held (Binance/Kraken spot parity).
    const rows = (await kucoinPrivate(conn, { path: '/api/v1/accounts' })) as KucoinAccountRow[]
    let cash = 0
    let free = 0
    const held = new Set<string>()
    for (const r of Array.isArray(rows) ? rows : []) {
      const ccy = String(r.currency ?? '').toUpperCase()
      const qty = numOr(r.balance, 0)
      if (qty <= 0) continue
      if (KUCOIN_STABLES.has(ccy)) {
        cash += qty
        if (r.type === 'trade') free += numOr(r.available, 0)
      } else {
        held.add(ccy)
      }
    }
    return {
      provider: 'kucoin',
      accountId: 'spot',
      currency: 'USDT',
      balance: cash,
      nav: cash,
      unrealizedPL: 0,
      realizedPL: 0,
      marginUsed: 0,
      marginAvailable: free,
      openPositionCount: held.size,
      openTradeCount: 0
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect KuCoin to read positions')
    // Spot: non-stable holdings as long pseudo-positions (entry price unknown),
    // summed across the main/trade/margin buckets per currency.
    const rows = (await kucoinPrivate(conn, { path: '/api/v1/accounts' })) as KucoinAccountRow[]
    const byCcy = new Map<string, number>()
    for (const r of Array.isArray(rows) ? rows : []) {
      const ccy = String(r.currency ?? '').toUpperCase()
      const qty = numOr(r.balance, 0)
      if (qty <= 0 || KUCOIN_STABLES.has(ccy)) continue
      byCcy.set(ccy, (byCcy.get(ccy) ?? 0) + qty)
    }
    return [...byCcy.entries()].map(
      ([ccy, qty]): Position => ({
        provider: 'kucoin',
        symbol: `${ccy}-USDT`,
        units: qty,
        side: 'long',
        averagePrice: 0,
        unrealizedPL: 0,
        realizedPL: 0,
        marginUsed: 0
      })
    )
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect KuCoin to trade')
    // clientOid is required and must be unique per attempt (it dedupes retries).
    const order = { clientOid: crypto.randomUUID(), ...kucoinOrderParams(params) }
    const res = (await kucoinPrivate(conn, { method: 'POST', path: '/api/v1/orders', body: order })) as {
      orderId?: string
    }
    return mapKucoinOrderResult(res, params)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect KuCoin to trade')
    // Spot has no position to flatten; "closing" means market-selling the free
    // base balance in the trade account (mirrors Binance/Kraken spot).
    const symbol = kucoinSymbol(params.symbol)
    const base = symbol.split('-')[0]!
    const rows = (await kucoinPrivate(conn, {
      path: '/api/v1/accounts',
      query: { currency: base, type: 'trade' }
    })) as KucoinAccountRow[]
    const qty = (Array.isArray(rows) ? rows : []).reduce((s, r) => s + numOr(r.available, 0), 0)
    if (!(qty > 0)) throw new Error(`No ${base} balance to close on KuCoin`)
    const res = (await kucoinPrivate(conn, {
      method: 'POST',
      path: '/api/v1/orders',
      body: { clientOid: crypto.randomUUID(), symbol, side: 'sell', type: 'market', size: String(qty) }
    })) as { orderId?: string }
    return mapKucoinOrderResult(res, { symbol, units: -qty })
  }
}
