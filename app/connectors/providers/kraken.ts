// Kraken — spot crypto, data + trading.
//
// Two transports, split by CORS rather than by what needs the key:
//   - Live market data: streamed browser-DIRECT over Kraken's public WebSocket v2
//     (`ws.kraken.com/v2`, `ohlc` channel). That channel needs no auth, and a
//     WebSocket has no CORS preflight, so the browser opens it cross-origin even
//     though Kraken's REST is CORS-blocked — exactly like Coinbase/BitMEX.
//   - Everything REST (candle history AND signed account/trading): routed through
//     the Nitro proxy at /api/connectors/kraken. Kraken serves no
//     `Access-Control-Allow-Origin` for our origin, so even keyless OHLC history
//     can't be read direct; the proxy fetches it unsigned. Signed calls add the
//     HMAC-SHA512 `API-Sign`, computed server-side so the secret stays off the wire
//     to anyone but Kraken.
//
// Kraken spot has no demo/paper environment and no per-position concept: holdings
// surface as long pseudo-positions, exactly like Binance/Coinbase spot. Bitcoin is
// `XBT` in Kraken's REST naming but `BTC` over WebSocket v2 — the symbol mappers
// below bridge that. They are pure and unit-tested; anything that needs the secret
// key lives server-side in `server/utils/kraken.ts` — never import that here.

import type { Candle, DataParams, OrderParams, OrderResult, Position } from '~/connectors/contract'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connectors/candles'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Pure symbol / interval / response mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

// Common quote assets, longest-first so 'USDT' wins over 'USD' when splitting the
// base off a concatenated symbol (e.g. ETHUSDT -> ETH).
const QUOTE_ASSETS = ['USDT', 'USDC', 'USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'DAI', 'XBT', 'BTC', 'ETH']

/** BTC/USD, btc-usd, BTCUSD -> BTCUSD. Kraken REST `pair` accepts this altname form
 *  (it also accepts XBT for Bitcoin); separators are dropped. */
export function krakenRestPair(symbol: string): string {
  return (symbol || 'XBTUSD').replace(/[/\-_\s]/g, '').toUpperCase()
}

/** Split a symbol into base/quote. Honours an explicit separator; otherwise strips
 *  a known quote suffix (BTCUSD -> {BTC, USD}). Quote defaults to USD. */
export function krakenBaseQuote(symbol: string): { base: string; quote: string } {
  const raw = (symbol || 'XBTUSD').trim().toUpperCase()
  const sep = raw.match(/^([A-Z0-9]+)[/\-_\s]([A-Z0-9]+)$/)
  if (sep) return { base: sep[1]!, quote: sep[2]! }
  const s = raw.replace(/[/\-_\s]/g, '')
  for (const q of QUOTE_ASSETS) {
    if (s.length > q.length && s.endsWith(q)) return { base: s.slice(0, -q.length), quote: q }
  }
  return { base: s, quote: 'USD' }
}

/** BASE/QUOTE for WebSocket v2, which uses BTC (not XBT) and a slash separator. */
export function krakenWsSymbol(symbol: string): string {
  const { base, quote } = krakenBaseQuote(symbol)
  return `${base === 'XBT' ? 'BTC' : base}/${quote}`
}

/** Normalize a Kraken balance asset code to a display ticker. Legacy assets carry an
 *  X/Z class prefix (XXBT -> XBT, XETH -> ETH, ZUSD -> USD); newer ones don't. */
export function krakenAsset(code: string): string {
  const c = (code || '').toUpperCase().replace(/\.[A-Z]+$/, '') // drop staking suffix (.S/.F)
  if (c.length === 4 && (c.startsWith('X') || c.startsWith('Z'))) return c.slice(1)
  return c
}

// Interval string -> Kraken OHLC interval in minutes (its only accepted unit).
const INTERVALS: Record<string, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
  '1d': 1440,
  '1w': 10080
}

/** Resolve an interval string to Kraken's minute granularity (defaults to 1h). */
export function krakenInterval(interval?: string): number {
  return INTERVALS[(interval || '1h').trim()] ?? 60
}

/** Pull the OHLC rows out of a Kraken result keyed by its (unpredictable) internal
 *  pair name, e.g. `{ XXBTZUSD: [...], last: 123 }` -> the array. */
export function extractOHLC(result: Record<string, unknown>): unknown[][] {
  for (const [key, val] of Object.entries(result ?? {})) {
    if (key !== 'last' && Array.isArray(val)) return val as unknown[][]
  }
  return []
}

/** Map Kraken OHLC rows `[time, open, high, low, close, vwap, volume, count]` to
 *  normalized candles. `time` is unix seconds; volume is index 6 (5 is vwap). Drops
 *  any non-finite row rather than charting a NaN. */
export function mapKrakenOHLC(rows: unknown[][]): Candle[] {
  return rows
    .map((r) => toCandle({ time: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[6] }))
    .filter((c): c is Candle => c !== null)
}

/** Build Kraken AddOrder params from a widget OrderParams. Signed `units` -> side +
 *  absolute volume; limit orders carry a price. Throws on zero units or a limit
 *  order without a price. */
export function krakenOrderParams(params: OrderParams): Record<string, string> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const out: Record<string, string> = {
    pair: krakenRestPair(params.symbol),
    type: params.units > 0 ? 'buy' : 'sell',
    ordertype: isLimit ? 'limit' : 'market',
    volume: String(Math.abs(params.units))
  }
  if (isLimit) out.price = String(params.price)
  return out
}

interface KrakenAddOrderResponse {
  descr?: { order?: string }
  txid?: string[]
}

/** Map a Kraken AddOrder response to a normalized OrderResult. AddOrder acks without
 *  fill detail (it returns the order id), so units/instrument come from the request
 *  and status is 'pending', mirroring Coinbase. */
export function mapKrakenOrderResult(res: KrakenAddOrderResponse, req: { symbol: string; units: number }): OrderResult {
  return {
    provider: 'kraken',
    status: 'pending',
    orderId: res?.txid?.[0],
    instrument: krakenRestPair(req.symbol),
    units: req.units
  }
}

// Quote stablecoins / fiat are cash, not holdings — excluded from spot
// pseudo-positions and summed as the USD cash balance.
const KRAKEN_STABLES = new Set(['USD', 'USDT', 'USDC', 'DAI', 'PYUSD', 'USDG', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF'])

// ---------------------------------------------------------------------------
// Proxy transport — REST (public + signed) routes through the Nitro proxy.
// ---------------------------------------------------------------------------

interface KrakenTradeBalance {
  eb?: string // equivalent balance (all assets valued in the quote currency)
  tb?: string // trade balance
  m?: string // margin amount of open positions
  n?: string // unrealized net P&L of open positions
  e?: string // equity = tb + n
  mf?: string // free margin
}

/** Call the Nitro Kraken proxy for a public (unsigned) endpoint; resolves to the
 *  unwrapped `result`. */
async function krakenPublic(path: string, query: Record<string, string | number>): Promise<Record<string, unknown>> {
  return (await $fetch('/api/connectors/kraken', {
    method: 'POST',
    body: { path, query, signed: false }
  })) as Record<string, unknown>
}

/** Call the Nitro Kraken proxy for a signed endpoint (it computes API-Sign);
 *  resolves to the unwrapped `result`. */
async function krakenPrivate(
  conn: ProviderConnection,
  path: string,
  query: Record<string, string | number> = {}
): Promise<Record<string, unknown>> {
  return (await $fetch('/api/connectors/kraken', {
    method: 'POST',
    body: { apiKey: conn.apiKey, secret: conn.meta?.secret || '', path, query, signed: true }
  })) as Record<string, unknown>
}

async function krakenHistory(params: DataParams): Promise<Candle[]> {
  const pair = krakenRestPair(params.symbol)
  const interval = krakenInterval(params.interval)
  const result = await krakenPublic('/0/public/OHLC', { pair, interval })
  const candles = mapKrakenOHLC(extractOHLC(result))
  // Kraken returns a fixed window (≤720 candles); trim to the requested count.
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 720)
  return candles.slice(-limit)
}

interface KrakenOhlcUpdate {
  open?: number | string
  high?: number | string
  low?: number | string
  close?: number | string
  volume?: number | string
  interval_begin?: string
}

const KRAKEN_WS_URL = 'wss://ws.kraken.com/v2'

/** Live candle stream, browser-direct over Kraken's public WebSocket v2 `ohlc`
 *  channel — keyless, no proxy. Reconnects on close/error with capped exponential
 *  backoff (reset on a clean open), mirroring the other adapters; teardown halts
 *  reconnection. */
function krakenSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const symbol = krakenWsSymbol(params.symbol)
  const interval = krakenInterval(params.interval)
  let ws: WebSocket | null = null
  let stopped = false
  let retries = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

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
    ws = new WebSocket(KRAKEN_WS_URL)
    ws.onopen = () => {
      retries = 0
      ws?.send(JSON.stringify({ method: 'subscribe', params: { channel: 'ohlc', symbol: [symbol], interval } }))
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        if (msg?.channel !== 'ohlc' || (msg.type !== 'snapshot' && msg.type !== 'update')) return
        for (const d of (msg.data ?? []) as KrakenOhlcUpdate[]) {
          const candle = toCandle({
            time: d.interval_begin ? Math.floor(Date.parse(d.interval_begin) / 1000) : NaN,
            open: d.open,
            high: d.high,
            low: d.low,
            close: d.close,
            volume: d.volume
          })
          if (candle) cb(candle)
        }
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

export const kraken: MarketProvider = {
  id: 'kraken',
  name: 'Kraken',
  description: 'Spot crypto candles, account and trading via the Kraken REST + WebSocket API. Public data is keyless; trading needs an API key.',
  spec: {
    symbolFormat: 'concatenated; Bitcoin is XBT (BTC also accepted)',
    symbolExamples: ['XBTUSD', 'ETHUSD', 'SOLUSD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  // Data stays keyless (routed unsigned through the proxy); a key is only needed to
  // trade / read account data. Kraken spot has no demo environment.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const secret = meta.secret || ''
    if (!secret) throw new Error('Kraken private (secret) key is required')
    try {
      await krakenPrivate({ providerId: 'kraken', apiKey, meta }, '/0/private/Balance')
    } catch (e) {
      throw new Error(e instanceof Error ? e.message : 'Invalid Kraken API credentials')
    }
    // Kraken has one spot wallet rather than discrete accounts; present a single
    // synthetic USD-denominated account the widget targets.
    return { accounts: [{ id: 'spot', label: 'Spot', currency: 'USD' }] }
  },
  fetchHistory: (params) => krakenHistory(params),
  subscribe: (params, _conn, cb) => krakenSubscribe(params, cb),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Kraken to read account data')
    // TradeBalance gives the USD-equivalent portfolio value + margin; Balance gives
    // the per-asset breakdown for the cash total and held-asset count.
    const [tb, bal] = await Promise.all([
      krakenPrivate(conn, '/0/private/TradeBalance', { asset: 'ZUSD' }) as Promise<KrakenTradeBalance>,
      krakenPrivate(conn, '/0/private/Balance')
    ])
    let cash = 0
    let held = 0
    for (const [code, amt] of Object.entries(bal)) {
      const qty = numOr(amt, 0)
      if (qty <= 0) continue
      if (KRAKEN_STABLES.has(krakenAsset(code))) cash += qty
      else held += 1
    }
    return {
      provider: 'kraken',
      accountId: 'spot',
      currency: 'USD',
      balance: cash,
      nav: numOr(tb.eb, cash),
      unrealizedPL: numOr(tb.n, 0),
      realizedPL: 0,
      marginUsed: numOr(tb.m, 0),
      marginAvailable: cash,
      openPositionCount: held,
      openTradeCount: 0
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Kraken to read positions')
    // Spot: non-stable holdings as long pseudo-positions (entry price unknown).
    const bal = await krakenPrivate(conn, '/0/private/Balance')
    return Object.entries(bal)
      .map(([code, amt]) => ({ asset: krakenAsset(code), qty: numOr(amt, 0) }))
      .filter((b) => b.qty > 0 && !KRAKEN_STABLES.has(b.asset))
      .map((b) => ({
        provider: 'kraken',
        symbol: `${b.asset}USD`,
        units: b.qty,
        side: 'long' as const,
        averagePrice: 0,
        unrealizedPL: 0,
        realizedPL: 0,
        marginUsed: 0
      }))
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Kraken to trade')
    const res = (await krakenPrivate(conn, '/0/private/AddOrder', krakenOrderParams(params))) as KrakenAddOrderResponse
    return mapKrakenOrderResult(res, params)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Kraken to trade')
    // Spot has no position to flatten; "closing" means market-selling the full base
    // balance (mirrors Binance/Coinbase spot).
    const pair = krakenRestPair(params.symbol)
    const base = krakenBaseQuote(params.symbol).base
    const wantXbt = base === 'XBT' || base === 'BTC'
    const bal = await krakenPrivate(conn, '/0/private/Balance')
    let qty = 0
    for (const [code, amt] of Object.entries(bal)) {
      const asset = krakenAsset(code)
      if (asset === base || (wantXbt && asset === 'XBT')) qty += numOr(amt, 0)
    }
    if (!(qty > 0)) throw new Error(`No ${base} balance to close on Kraken`)
    const res = (await krakenPrivate(conn, '/0/private/AddOrder', {
      pair,
      type: 'sell',
      ordertype: 'market',
      volume: String(qty)
    })) as KrakenAddOrderResponse
    return mapKrakenOrderResult(res, { symbol: pair, units: -qty })
  }
}
