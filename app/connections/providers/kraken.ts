// Kraken — spot + Futures crypto, data + trading.
//
// Kraken runs spot and Futures as separate platforms (different hosts, symbols and
// signing schemes). One Kraken connection can hold a spot key-pair and a Futures
// key-pair; each market the keys reach is discovered as an account ('spot' /
// 'futures') the widget targets via the `account` selector — exactly like Binance's
// spot + USD-M model. DATA is routed by SYMBOL shape (Futures symbols are
// PI_/PF_/FI_/FF_-prefixed), so a chart needs no key; ACCOUNT/TRADING is routed by
// the connection's account, like Binance.
//
// Two transports, split by CORS rather than by what needs the key:
//   - Live market data: streamed browser-DIRECT over Kraken's public WebSockets
//     (spot `ws.kraken.com/v2` `ohlc`; Futures `futures.kraken.com/ws/v1`
//     `candles_trade_*`). WebSockets have no CORS preflight, so the browser opens
//     them cross-origin even though Kraken's REST is CORS-blocked.
//   - Everything REST (candle history AND signed account/trading): routed through
//     the Nitro proxy at /api/connections/kraken (`market` selects spot vs Futures).
//     Kraken serves no usable CORS headers, so even keyless history is proxied;
//     signed calls add the platform's signature server-side so the secret stays off
//     the wire to anyone but Kraken.
//
// Spot has no demo/paper environment; Futures has a `demo` (testnet) network with
// its own keys. Spot holdings surface as long pseudo-positions (Binance/Coinbase
// spot parity); Futures exposes real positions. Bitcoin is `XBT` in spot REST but
// `BTC` over spot WebSocket v2 — the spot symbol mappers bridge that. The mappers
// below are pure and unit-tested; anything that needs the secret key lives
// server-side in `server/utils/kraken.ts` — never import that here.

import type { Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { resolveInterval } from './lib/intervals'

// ---------------------------------------------------------------------------
// Market routing (pure).
// ---------------------------------------------------------------------------

/** Which Kraken platform a connection account / symbol targets. */
export type KrakenMarket = 'spot' | 'futures'

// Kraken Futures symbols are prefixed PI_ (inverse perp), PF_ (flexible perp),
// FI_/FF_ (dated). Spot symbols never carry that prefix.
const KRAKEN_FUTURES_RE = /^(PI|PF|FI|FF)_/i

/** Route DATA by symbol shape: a Futures-prefixed symbol uses the Futures market. */
export function krakenMarketForSymbol(symbol?: string): KrakenMarket {
  return KRAKEN_FUTURES_RE.test(symbol || '') ? 'futures' : 'spot'
}

/** Route ACCOUNT-WIDE reads (balance, positions) by the connection's discovered
 *  account id — those carry no symbol, so the account selector is the only input. */
export function marketForAccount(accountId?: string): KrakenMarket {
  return accountId === 'futures' ? 'futures' : 'spot'
}

/**
 * Route a SYMBOL-ADDRESSED trading op (placeOrder / closePosition).
 *
 * THE BUG THIS REPLACES. Trading routed purely on the connection's account while
 * data routed on the symbol, so the two disagreed: `order({ symbol: 'PF_XBTUSD' })`
 * on a spot-selected connection was sent to the SPOT AddOrder endpoint with a
 * Futures pair, and `order({ symbol: 'XBTUSD' })` on a futures connection went to
 * the Futures book. The chart and the order could be different markets.
 *
 * A Futures-prefixed symbol is unambiguous, so it decides. Only an unprefixed
 * (spot-shaped) symbol falls back to the account — that keeps a futures-account
 * connection working for callers that pass a bare symbol, which is how the
 * account selector was being used in practice.
 */
export function krakenTradingMarket(symbol: string | undefined, accountId: string | undefined): KrakenMarket {
  return krakenMarketForSymbol(symbol) === 'futures' ? 'futures' : marketForAccount(accountId)
}

// ---------------------------------------------------------------------------
// Spot symbol / interval / response mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

// Common quote assets, longest-first so 'USDT' wins over 'USD' when splitting the
// base off a concatenated symbol (e.g. ETHUSDT -> ETH).
const QUOTE_ASSETS = ['USDT', 'USDC', 'USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'DAI', 'XBT', 'BTC', 'ETH']

/** BTC/USD, btc-usd, BTCUSD -> BTCUSD. Kraken spot REST `pair` accepts this altname
 *  form (it also accepts XBT for Bitcoin); separators are dropped. */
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

/** BASE/QUOTE for spot WebSocket v2, which uses BTC (not XBT) and a slash. */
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

// Interval string -> Kraken spot OHLC interval in minutes (its only accepted unit).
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

/** Resolve an interval string to Kraken spot's minute granularity (defaults to 1h). */
export function krakenInterval(interval?: string): number {
  // Unsupported intervals used to silently become 60 (1h) — see lib/intervals.
  return resolveInterval(interval, INTERVALS, '1h', 'Kraken')
}

/** Pull the OHLC rows out of a Kraken result keyed by its (unpredictable) internal
 *  pair name, e.g. `{ XXBTZUSD: [...], last: 123 }` -> the array. */
export function extractOHLC(result: Record<string, unknown>): unknown[][] {
  for (const [key, val] of Object.entries(result ?? {})) {
    if (key !== 'last' && Array.isArray(val)) return val as unknown[][]
  }
  return []
}

/** Map Kraken spot OHLC rows `[time, open, high, low, close, vwap, volume, count]` to
 *  normalized candles. `time` is unix seconds; volume is index 6 (5 is vwap). Drops
 *  any non-finite row rather than charting a NaN. */
export function mapKrakenOHLC(rows: unknown[][]): Candle[] {
  return rows
    .map((r) => toCandle({ time: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[6] }))
    .filter((c): c is Candle => c !== null)
}

/** Build Kraken spot AddOrder params from a widget OrderParams. Signed `units` ->
 *  side + absolute volume; limit orders carry a price. Throws on zero units or a
 *  limit order without a price. */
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

/** Map a Kraken spot AddOrder response to a normalized OrderResult. AddOrder acks
 *  without fill detail (it returns the order id), so units/instrument come from the
 *  request and status is 'pending', mirroring Coinbase. */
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
// Futures symbol / interval / order mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** Kraken Futures symbol, e.g. `pf_xbtusd` -> `PF_XBTUSD` (used verbatim by both the
 *  REST charts API and the WebSocket feed). */
export function krakenFuturesSymbol(symbol: string): string {
  return (symbol || 'PF_XBTUSD').trim().toUpperCase()
}

// Interval string -> Futures chart resolution + period seconds. The same resolution
// string names the WebSocket candle feed (`candles_trade_<res>`).
const FUTURES_RES: Record<string, { res: string; sec: number }> = {
  '1m': { res: '1m', sec: 60 },
  '5m': { res: '5m', sec: 300 },
  '15m': { res: '15m', sec: 900 },
  '30m': { res: '30m', sec: 1800 },
  '1h': { res: '1h', sec: 3600 },
  '4h': { res: '4h', sec: 14400 },
  '12h': { res: '12h', sec: 43200 },
  '1d': { res: '1d', sec: 86400 },
  '1w': { res: '1w', sec: 604800 }
}

/** Resolve an interval string to a Futures chart resolution (defaults to 1h). */
export function krakenFuturesResolution(interval?: string): { res: string; sec: number } {
  return FUTURES_RES[(interval || '1h').trim()] ?? FUTURES_RES['1h']!
}

interface KrakenFuturesCandle {
  time?: number | string
  open?: number | string
  high?: number | string
  low?: number | string
  close?: number | string
  volume?: number | string
}

/** Map Futures chart candles to the normalized shape. `time` is unix MILLISECONDS;
 *  OHLCV are strings. Drops any non-finite row. */
export function mapKrakenFuturesCandles(rows: KrakenFuturesCandle[]): Candle[] {
  return rows
    .map((c) =>
      toCandle({
        time: c.time != null ? Math.floor(Number(c.time) / 1000) : NaN,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume
      })
    )
    .filter((c): c is Candle => c !== null)
}

/** Build Kraken Futures sendorder params from a widget OrderParams. `mkt`/`lmt` by
 *  type; `size` is the absolute contract count. Throws on zero units or a limit
 *  order without a price. */
export function krakenFuturesOrderParams(params: OrderParams): Record<string, string> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const out: Record<string, string> = {
    orderType: isLimit ? 'lmt' : 'mkt',
    symbol: krakenFuturesSymbol(params.symbol),
    side: params.units > 0 ? 'buy' : 'sell',
    size: String(Math.abs(params.units))
  }
  if (isLimit) out.limitPrice = String(params.price)
  return out
}

// Kraken Futures sendStatus.status -> normalized OrderResult status.
const FUTURES_STATUS: Record<string, OrderResult['status']> = {
  placed: 'pending',
  untouched: 'pending',
  partiallyFilled: 'pending',
  filled: 'filled',
  cancelled: 'cancelled',
  edited: 'pending'
}

interface KrakenFuturesOrderEvent {
  type?: string
  price?: number | string
  amount?: number | string
  execution?: { price?: number | string; quantity?: number | string }
}
interface KrakenFuturesSendResponse {
  sendStatus?: { order_id?: string; status?: string; orderEvents?: KrakenFuturesOrderEvent[] }
}

/** Average execution price across a Futures order's EXECUTION events (defensive
 *  across the two payload shapes Kraken has used). Undefined when not yet filled. */
function futuresAvgPrice(events: KrakenFuturesOrderEvent[]): number | undefined {
  let notional = 0
  let qty = 0
  for (const ev of events) {
    const p = numOr(ev.price ?? ev.execution?.price, 0)
    const q = numOr(ev.amount ?? ev.execution?.quantity, 0)
    if (p > 0 && q > 0) {
      notional += p * q
      qty += q
    }
  }
  return qty > 0 ? notional / qty : undefined
}

/** Map a Kraken Futures sendorder response to a normalized OrderResult. Units are
 *  signed by the request side; an unknown/refused status maps to 'rejected'. */
export function mapKrakenFuturesOrderResult(
  res: KrakenFuturesSendResponse,
  req: { symbol: string; units: number }
): OrderResult {
  const ss = res?.sendStatus ?? {}
  const raw = String(ss.status ?? '')
  return {
    provider: 'kraken',
    status: FUTURES_STATUS[raw] ?? (raw ? 'rejected' : 'unknown'),
    orderId: ss.order_id,
    instrument: krakenFuturesSymbol(req.symbol),
    units: req.units,
    price: futuresAvgPrice(ss.orderEvents ?? [])
  }
}

// ---------------------------------------------------------------------------
// Proxy transport — REST (spot + Futures, public + signed) via the Nitro proxy.
// ---------------------------------------------------------------------------

interface KrakenTradeBalance {
  eb?: string // equivalent balance (all assets valued in the quote currency)
  m?: string // margin amount of open positions
  n?: string // unrealized net P&L of open positions
}
interface KrakenFuturesFlexAccount {
  currency?: string
  balanceValue?: number | string
  portfolioValue?: number | string
  initialMargin?: number | string
  availableMargin?: number | string
  totalUnrealized?: number | string
  pnl?: number | string
}
interface KrakenFuturesPosition {
  side?: string
  symbol?: string
  price?: number | string
  size?: number | string
}

async function krakenPublic(path: string, query: Record<string, string | number>): Promise<Record<string, unknown>> {
  return (await $fetch<unknown>('/api/connections/kraken', { method: 'POST', body: { path, query, signed: false } })) as Record<
    string,
    unknown
  >
}

async function krakenPrivate(
  conn: ProviderConnection,
  path: string,
  query: Record<string, string | number> = {}
): Promise<Record<string, unknown>> {
  return (await $fetch<unknown>('/api/connections/kraken', {
    method: 'POST',
    body: { apiKey: conn.apiKey, secret: conn.meta?.secret || '', path, query, signed: true }
  })) as Record<string, unknown>
}

async function krakenFuturesPublic(
  path: string,
  query: Record<string, string | number>
): Promise<Record<string, unknown>> {
  return (await $fetch<unknown>('/api/connections/kraken', {
    method: 'POST',
    body: { market: 'futures', path, query, signed: false }
  })) as Record<string, unknown>
}

async function krakenFuturesPrivate(
  conn: ProviderConnection,
  path: string,
  opts: { method?: 'GET' | 'POST'; query?: Record<string, string | number> } = {}
): Promise<Record<string, unknown>> {
  // Futures uses its own key-pair, falling back to the primary pair if the user
  // supplied only one set.
  const apiKey = conn.meta?.futuresApiKey || conn.apiKey
  const secret = conn.meta?.futuresSecret || conn.meta?.secret || ''
  return (await $fetch<unknown>('/api/connections/kraken', {
    method: 'POST',
    body: {
      market: 'futures',
      environment: conn.meta?.environment || 'live',
      apiKey,
      secret,
      path,
      method: opts.method ?? 'GET',
      query: opts.query ?? {},
      signed: true
    }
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

async function krakenFuturesHistory(params: DataParams): Promise<Candle[]> {
  const symbol = krakenFuturesSymbol(params.symbol)
  const { res, sec } = krakenFuturesResolution(params.interval)
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
  const to = Math.floor(Date.now() / 1000)
  const from = to - limit * sec
  const data = (await krakenFuturesPublic(`/api/charts/v1/trade/${symbol}/${res}`, { from, to })) as {
    candles?: KrakenFuturesCandle[]
  }
  return mapKrakenFuturesCandles(data.candles ?? []).slice(-limit)
}

// ---------------------------------------------------------------------------
// Live streams — browser-direct over the public WebSockets (keyless, no proxy).
// ---------------------------------------------------------------------------

interface KrakenOhlcUpdate {
  open?: number | string
  high?: number | string
  low?: number | string
  close?: number | string
  volume?: number | string
  interval_begin?: string
}

const KRAKEN_WS_URL = 'wss://ws.kraken.com/v2'
const KRAKEN_FUTURES_WS_URL = 'wss://futures.kraken.com/ws/v1'

/** Shared reconnecting-WebSocket driver: opens `url`, sends `subscribe()` on open,
 *  routes frames through `onFrame`, and reconnects on close/error with capped
 *  exponential backoff (reset on a clean open). Returns an unsubscribe fn. */
function streamWs(url: string, subscribe: (ws: WebSocket) => void, onFrame: (data: unknown) => void): () => void {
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
    ws = new WebSocket(url)
    ws.onopen = () => {
      retries = 0
      subscribe(ws!)
    }
    ws.onmessage = (ev) => {
      try {
        onFrame(JSON.parse(ev.data))
      } catch {
        // ignore malformed frames
      }
    }
    ws.onclose = scheduleReconnect
    ws.onerror = () => {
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

/** Live spot candle stream over Kraken WebSocket v2 `ohlc` (BTC/USD-style symbols). */
function krakenSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const symbol = krakenWsSymbol(params.symbol)
  const interval = krakenInterval(params.interval)
  return streamWs(
    KRAKEN_WS_URL,
    (ws) => ws.send(JSON.stringify({ method: 'subscribe', params: { channel: 'ohlc', symbol: [symbol], interval } })),
    (msg) => {
      const m = msg as { channel?: string; type?: string; data?: KrakenOhlcUpdate[] }
      if (m.channel !== 'ohlc' || (m.type !== 'snapshot' && m.type !== 'update')) return
      for (const d of m.data ?? []) {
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
    }
  )
}

/** Live Futures candle stream over `candles_trade_<res>` (always the live public
 *  feed — demo shares the same market data). */
function krakenFuturesSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const symbol = krakenFuturesSymbol(params.symbol)
  const { res } = krakenFuturesResolution(params.interval)
  const feed = `candles_trade_${res}`
  return streamWs(
    KRAKEN_FUTURES_WS_URL,
    (ws) => ws.send(JSON.stringify({ event: 'subscribe', feed, product_ids: [symbol] })),
    (msg) => {
      const m = msg as { feed?: string; candle?: KrakenFuturesCandle }
      if (!m.feed?.startsWith('candles_trade') || !m.candle) return
      const c = m.candle
      const candle = toCandle({
        time: c.time != null ? Math.floor(Number(c.time) / 1000) : NaN,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume
      })
      if (candle) cb(candle)
    }
  )
}

// ---------------------------------------------------------------------------
// Connect-time verification.
// ---------------------------------------------------------------------------

export const kraken: MarketProvider = {
  id: 'kraken',
  name: 'Kraken',
  description:
    'Spot + Futures crypto candles, account and trading via the Kraken REST + WebSocket API. Public data is keyless; trading needs an API key.',
  spec: {
    symbolFormat: 'spot concatenated (Bitcoin is XBT; BTC accepted); Futures are PI_/PF_/FI_/FF_-prefixed',
    symbolExamples: ['XBTUSD', 'ETHUSD', 'PF_XBTUSD', 'PI_ETHUSD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  // Data stays keyless (routed unsigned through the proxy); a key is only needed to
  // trade / read account data.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  // Spot is live-only; the demo network applies to Futures.
  environments: [
    { value: 'demo', label: 'Futures demo' },
    { value: 'live', label: 'Live' }
  ],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'demo' || meta.environment === 'practice' ? 'practice' : 'live'
    const spotSecret = meta.secret || ''
    const futApiKey = meta.futuresApiKey || apiKey
    const futSecret = meta.futuresSecret || spotSecret
    if (!spotSecret && !meta.futuresSecret) throw new Error('Kraken private (secret) key is required')

    // Discover which platforms the supplied keys reach. Spot has no demo, so it is
    // only probed on the live network.
    const accounts: { id: string; label: string; currency: string }[] = []
    let lastErr: unknown
    if (environment === 'live' && apiKey && spotSecret) {
      try {
        await krakenPrivate({ providerId: 'kraken', apiKey, meta: { secret: spotSecret } }, '/0/private/Balance')
        accounts.push({ id: 'spot', label: 'Spot', currency: 'USD' })
      } catch (e) {
        lastErr = e
      }
    }
    if (futApiKey && futSecret) {
      try {
        await krakenFuturesPrivate(
          { providerId: 'kraken', apiKey: futApiKey, meta: { futuresApiKey: futApiKey, futuresSecret: futSecret, environment } },
          '/derivatives/api/v3/accounts'
        )
        accounts.push({ id: 'futures', label: environment === 'live' ? 'Futures' : 'Futures (demo)', currency: 'USD' })
      } catch (e) {
        lastErr = e
      }
    }
    if (!accounts.length) {
      throw new Error(lastErr instanceof Error ? lastErr.message : 'Invalid Kraken API credentials')
    }
    return { environment, accounts }
  },
  fetchHistory: (params) =>
    krakenMarketForSymbol(params.symbol) === 'futures' ? krakenFuturesHistory(params) : krakenHistory(params),
  subscribe: (params, _conn, cb) =>
    krakenMarketForSymbol(params.symbol) === 'futures' ? krakenFuturesSubscribe(params, cb) : krakenSubscribe(params, cb),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Kraken to read account data')
    if (marketForAccount(conn.meta?.accountId) === 'futures') {
      const [acc, pos] = await Promise.all([
        krakenFuturesPrivate(conn, '/derivatives/api/v3/accounts') as Promise<{ accounts?: { flex?: KrakenFuturesFlexAccount } }>,
        krakenFuturesPrivate(conn, '/derivatives/api/v3/openpositions') as Promise<{ openPositions?: unknown[] }>
      ])
      const flex = acc.accounts?.flex ?? {}
      const open = (pos.openPositions ?? []).length
      return {
        provider: 'kraken',
        accountId: 'futures',
        currency: flex.currency || 'USD',
        balance: numOr(flex.balanceValue, 0),
        nav: numOr(flex.portfolioValue, 0),
        unrealizedPL: numOr(flex.totalUnrealized ?? flex.pnl, 0),
        realizedPL: 0,
        marginUsed: numOr(flex.initialMargin, 0),
        marginAvailable: numOr(flex.availableMargin, 0),
        openPositionCount: open,
        openTradeCount: open
      }
    }
    // Spot: TradeBalance gives the USD-equivalent portfolio value + margin; Balance
    // gives the per-asset breakdown for the cash total and held-asset count.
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
    if (marketForAccount(conn.meta?.accountId) === 'futures') {
      const res = (await krakenFuturesPrivate(conn, '/derivatives/api/v3/openpositions')) as {
        openPositions?: KrakenFuturesPosition[]
      }
      return (res.openPositions ?? [])
        .map((p) => {
          const size = numOr(p.size, 0)
          const units = p.side === 'short' ? -size : size
          return {
            provider: 'kraken',
            symbol: krakenFuturesSymbol(p.symbol ?? ''),
            units,
            side: (units > 0 ? 'long' : units < 0 ? 'short' : 'flat') as Position['side'],
            averagePrice: numOr(p.price, 0),
            unrealizedPL: 0,
            realizedPL: 0,
            marginUsed: 0
          }
        })
        .filter((p) => p.units !== 0)
    }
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
    if (krakenTradingMarket(params.symbol, conn.meta?.accountId) === 'futures') {
      const res = (await krakenFuturesPrivate(conn, '/derivatives/api/v3/sendorder', {
        method: 'POST',
        query: krakenFuturesOrderParams(params)
      })) as KrakenFuturesSendResponse
      return mapKrakenFuturesOrderResult(res, params)
    }
    const res = (await krakenPrivate(conn, '/0/private/AddOrder', krakenOrderParams(params))) as KrakenAddOrderResponse
    return mapKrakenOrderResult(res, params)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Kraken to trade')
    if (krakenTradingMarket(params.symbol, conn.meta?.accountId) === 'futures') {
      // Flatten by sending a reduce-only order opposite the open position.
      const symbol = krakenFuturesSymbol(params.symbol)
      const res = (await krakenFuturesPrivate(conn, '/derivatives/api/v3/openpositions')) as {
        openPositions?: KrakenFuturesPosition[]
      }
      const pos = (res.openPositions ?? []).find((p) => krakenFuturesSymbol(p.symbol ?? '') === symbol && numOr(p.size, 0) > 0)
      if (!pos) throw new Error(`No open Kraken Futures position for ${symbol}`)
      const size = numOr(pos.size, 0)
      const sent = (await krakenFuturesPrivate(conn, '/derivatives/api/v3/sendorder', {
        method: 'POST',
        query: {
          orderType: 'mkt',
          symbol,
          side: pos.side === 'short' ? 'buy' : 'sell',
          size: String(size),
          reduceOnly: 'true'
        }
      })) as KrakenFuturesSendResponse
      return mapKrakenFuturesOrderResult(sent, { symbol, units: pos.side === 'short' ? size : -size })
    }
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
