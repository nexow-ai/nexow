// BitMEX — crypto SPOT pairs, data and trading. (Derivatives until 2026-09.)
//
// THE DERIVATIVES ARE GONE. Re-probed 2026-09-17 against /api/v1/instrument:
// 489 Settled, 7 Delisted, and exactly FOUR instruments still `state: Open` —
// XBT_USDT, ETH_USDT, SOL_USDT, BMEX_USDT (plus XRP/RLUSD/XAUT_USDT in
// /instrument/active), all `typ: IFXXXP`, i.e. SPOT. XBTUSD — the perpetual this
// adapter was written around and still named in its examples — is Settled, and its
// last trade printed 2026-09-16T12:00Z. A chart of it is a flat line at the
// settlement price, which is what took the live suite red.
//
// The visible consequence is the SYMBOL SHAPE: settled derivatives were
// concatenated (XBTUSD), the live spot pairs carry an UNDERSCORE (XBT_USDT). So
// bitmexSymbol can no longer strip separators unconditionally — that is exactly
// the character the venue now needs. See the function for the split.
//
// BitMEX serves NO CORS headers for our origin, so every REST call routes through
// the Nitro proxy at /api/connections/bitmex — public market data (unsigned) and
// signed account/position/order calls alike. The one browser-direct path is the
// PUBLIC WebSocket (`wss://www.bitmex.com/realtime`), which has no CORS preflight:
// live candles stream straight from the browser with no key on the wire. Signing
// (HMAC over the raw secret) stays server-side in the proxy — see
// docs/browser-direct-connectors.md for why REST-blocked venues are proxy-only.
//
// Quirks this adapter normalizes:
//  - Bitcoin is `XBT`, not BTC (XBT_USDT). `bitmexSymbol` maps BTC -> XBT.
//  - Bucketed candle timestamps mark the END of the period; charts want the start,
//    so we shift each candle back one bin (`bitmexBucketStart`).
//  - XBT-settled amounts (wallet, margin, P/L) come in satoshis — scaled to XBT.
//  - `orderQty` is the quantity in the INSTRUMENT'S own unit — base currency on a
//    spot pair (it was contracts on the settled swaps, 1 = 1 USD on XBTUSD) — so
//    `units` maps straight to a signed orderQty either way.
//
// The pure symbol/bin/order mappers below are browser-safe and unit-tested.
// Anything needing the secret (request signing) lives server-side in
// server/utils/bitmex.ts — never import that here.

import type { AccountSummary, Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { resolveInterval } from './lib/intervals'

// ---------------------------------------------------------------------------
// Pure mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** 1 XBT = 100,000,000 satoshis. BitMEX returns XBT-settled amounts in satoshis. */
const SATOSHI = 1e8

/** The only BitMEX instruments still open are spot, and spot pairs are underscored. */
export const BITMEX_DEFAULT_SYMBOL = 'XBT_USDT'

/**
 * Canonical BitMEX symbol: uppercase, Bitcoin's BTC -> XBT, and a PAIR written with
 * any separator normalised to BitMEX's underscored spot form.
 *
 *   BTC/USDT -> XBT_USDT      btc-usdt -> XBT_USDT      XBT_USDT -> XBT_USDT
 *   XBTUSD   -> XBTUSD        ETHUSD   -> ETHUSD        XBTZ26   -> XBTZ26
 *
 * The split is on whether the caller WROTE a separator, and it is doing real work:
 * stripping one (the old behaviour) turned every pair into a concatenated symbol,
 * which is the shape of the now-settled derivatives — `BTC/USDT` charted `XBTUSDT`,
 * a dead contract, instead of the live `XBT_USDT` spot pair. An already-concatenated
 * symbol still passes through untouched: a settled contract remains queryable for
 * HISTORY, and a relisting must not need a code change.
 */
export function bitmexSymbol(symbol: string): string {
  const raw = (symbol || BITMEX_DEFAULT_SYMBOL).trim().toUpperCase().replace(/BTC/g, 'XBT')
  if (!raw) return BITMEX_DEFAULT_SYMBOL
  // Collapse whatever separator was written (/, -, _, space) to BitMEX's underscore;
  // a symbol with none is left exactly as the caller typed it.
  return raw.replace(/[\/\-_\s]+/g, '_')
}

/** Bucket sizes BitMEX's `/trade/bucketed` (and the `tradeBin*` WS topics) accept,
 *  with each one's duration in seconds. Other intervals fall back to 1m. */
const BIN_SECONDS: Record<string, number> = { '1m': 60, '5m': 300, '1h': 3600, '1d': 86400 }

/** Common interval string -> a supported BitMEX bin size (1m | 5m | 1h | 1d). */
export function bitmexBinSize(interval?: string): string {
  // BitMEX offers only 1m/5m/1h/1d. An unsupported interval used to silently
  // become '1m', so a "4h chart" rendered 1-minute bars — see lib/intervals.
  resolveInterval(interval, BIN_SECONDS, '1m', 'BitMEX')
  return (interval || '1m').trim() || '1m'
}

/** Bucket START time (unix seconds) from BitMEX's period-END timestamp. BitMEX
 *  stamps a bucket with the instant it CLOSED, but charts key candles by their
 *  open, so shift back one bin. Returns NaN for an unparseable timestamp (toCandle
 *  then drops the row). */
export function bitmexBucketStart(timestamp: string, interval?: string): number {
  const end = Date.parse(timestamp)
  if (!Number.isFinite(end)) return NaN
  return Math.floor(end / 1000) - BIN_SECONDS[bitmexBinSize(interval)]!
}

interface BitmexBucket {
  timestamp: string
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
}

/** Map BitMEX bucketed rows to ascending Candles, dropping any non-finite row.
 *  `/trade/bucketed?reverse=true` returns newest-first, so we sort by time. */
function mapBitmexBuckets(rows: BitmexBucket[], interval?: string): Candle[] {
  return (Array.isArray(rows) ? rows : [])
    .map((b) =>
      toCandle({
        time: bitmexBucketStart(b.timestamp, interval),
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume
      })
    )
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time)
}

// Map the widget's time-in-force onto BitMEX's vocabulary; default GoodTillCancel.
const TIF_MAP: Record<string, string> = {
  GTC: 'GoodTillCancel',
  IOC: 'ImmediateOrCancel',
  FOK: 'FillOrKill',
  DAY: 'Day'
}

/** Build BitMEX order params (pre-signature) from a widget OrderParams. BitMEX
 *  takes a SIGNED `orderQty` in contracts (positive buy, negative sell); limit
 *  orders carry `price` + `timeInForce`. Throws on zero units or a limit order
 *  without a price. */
export function bitmexOrderParams(params: OrderParams): Record<string, string | number> {
  if (!Number.isFinite(params.units) || params.units === 0) {
    throw new Error('Order units must be non-zero')
  }
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const out: Record<string, string | number> = {
    symbol: bitmexSymbol(params.symbol),
    orderQty: params.units,
    ordType: isLimit ? 'Limit' : 'Market'
  }
  if (isLimit) {
    out.price = params.price as number
    out.timeInForce = TIF_MAP[(params.tif || 'GTC').toUpperCase()] ?? 'GoodTillCancel'
  }
  return out
}

// BitMEX order status -> the normalized OrderResult status.
const STATUS_MAP: Record<string, OrderResult['status']> = {
  Filled: 'filled',
  New: 'pending',
  PartiallyFilled: 'pending',
  Canceled: 'cancelled',
  Rejected: 'rejected'
}

/** The fields we read off a BitMEX order / cancel / close response. */
export interface BitmexOrderResponse {
  orderID?: string
  symbol?: string
  side?: string
  orderQty?: number
  cumQty?: number
  avgPx?: number | string | null
  ordStatus?: string
  ordRejReason?: string
  text?: string
}

/** Map a BitMEX order response to the normalized OrderResult. Units are signed by
 *  side (Buy positive, Sell negative); filled quantity preferred over the order's. */
export function mapBitmexOrderResult(res: BitmexOrderResponse): OrderResult {
  const qty = numOr(res.cumQty, 0) || numOr(res.orderQty, 0)
  const signed = res.side === 'Sell' ? -qty : qty
  return {
    provider: 'bitmex',
    status: STATUS_MAP[String(res.ordStatus ?? '')] ?? 'unknown',
    orderId: res.orderID != null ? String(res.orderID) : undefined,
    instrument: String(res.symbol ?? ''),
    units: signed,
    // avgPx is null/0 until a fill; Number(null) is 0, so guard before coercing.
    price: res.avgPx ? num(res.avgPx) : undefined,
    reason: res.ordRejReason || undefined
  }
}

// ---------------------------------------------------------------------------
// Transport — REST through the Nitro proxy (BitMEX has no REST CORS).
// ---------------------------------------------------------------------------

/** A connection's BitMEX auth (key + secret; env normalized to practice/live). */
function bitmexAuth(conn: ProviderConnection | null): { apiKey?: string; secret?: string; environment: 'practice' | 'live' } {
  return {
    apiKey: conn?.apiKey,
    secret: conn?.meta?.secret,
    environment: conn?.meta?.environment === 'live' ? 'live' : 'practice'
  }
}

/** Call the Nitro BitMEX proxy (it signs with the secret on signed requests). */
async function bitmexRest(
  auth: { apiKey?: string; secret?: string; environment: 'practice' | 'live' },
  opts: {
    method?: 'GET' | 'POST' | 'DELETE'
    path: string
    query?: Record<string, string | number>
    body?: unknown
    signed?: boolean
  }
): Promise<unknown> {
  return $fetch<unknown>('/api/connections/bitmex', {
    method: 'POST',
    body: {
      apiKey: auth.apiKey,
      secret: auth.secret,
      environment: auth.environment,
      method: opts.method ?? 'GET',
      path: opts.path,
      query: opts.query ?? {},
      body: opts.body,
      signed: opts.signed
    }
  })
}

// ---------------------------------------------------------------------------
// Public market data — unsigned REST (history) + browser-direct WS (live).
// Charts always use LIVE public data; testnet candles are too thin to chart.
// ---------------------------------------------------------------------------

async function bitmexHistory(params: DataParams): Promise<Candle[]> {
  const symbol = bitmexSymbol(params.symbol)
  const interval = params.interval || '1m'
  const binSize = bitmexBinSize(interval)
  // BitMEX caps /trade/bucketed at 1000 rows per page; `partial:true` includes the
  // still-forming current bucket so the chart shows an up-to-the-second last bar.
  const count = Math.min(Math.max(params.limit ?? 300, 1), 1000)
  const res = (await bitmexRest(
    { environment: 'live' },
    {
      path: '/api/v1/trade/bucketed',
      query: { binSize, symbol, count, reverse: 'true', partial: 'true' },
      signed: false
    }
  )) as BitmexBucket[]
  return mapBitmexBuckets(res, interval)
}

interface BitmexWsRow {
  timestamp: string
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
}

/** Live candle stream over BitMEX's PUBLIC WebSocket — browser-direct, no key.
 *
 *  Subscribes to `tradeBin<binSize>:<symbol>`; BitMEX emits one row per completed
 *  bucket. Like the Binance stream, we reconnect on close/error with capped
 *  exponential backoff (reset on a clean open) and a `stopped` flag so teardown
 *  halts reconnection. */
function bitmexSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const symbol = bitmexSymbol(params.symbol)
  const interval = params.interval || '1m'
  const topic = `tradeBin${bitmexBinSize(interval)}:${symbol}`
  const url = 'wss://www.bitmex.com/realtime'

  let ws: WebSocket | null = null
  let stopped = false
  let retries = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return
    // 1s, 2s, 4s, … capped at 30s, with jitter to avoid a thundering herd.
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
      ws?.send(JSON.stringify({ op: 'subscribe', args: [topic] }))
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        // tradeBin frames carry data rows on partial (snapshot) and insert (new bin).
        if (msg?.table !== `tradeBin${bitmexBinSize(interval)}` || !Array.isArray(msg.data)) return
        for (const row of msg.data as BitmexWsRow[]) {
          const candle = toCandle({
            time: bitmexBucketStart(row.timestamp, interval),
            open: row.open,
            high: row.high,
            low: row.low,
            close: row.close,
            volume: row.volume
          })
          if (candle) cb(candle)
        }
      } catch {
        // ignore malformed / non-data frames (welcome, subscribe ack, …)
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

// ---------------------------------------------------------------------------
// Signed account / position / trading endpoints — through the Nitro proxy.
// ---------------------------------------------------------------------------

interface BitmexMargin {
  account?: number
  currency?: string
  walletBalance?: number
  marginBalance?: number
  availableMargin?: number
  maintMargin?: number
  unrealisedPnl?: number
  realisedPnl?: number
}

interface BitmexPosition {
  symbol?: string
  currentQty?: number
  avgEntryPrice?: number | null
  unrealisedPnl?: number
  realisedPnl?: number
  maintMargin?: number
}

export const bitmex: MarketProvider = {
  id: 'bitmex',
  name: 'BitMEX',
  description: 'Crypto SPOT pairs (XBT_USDT, ETH_USDT, SOL_USDT…). BitMEX settled its perpetual swaps and futures in September 2026; those symbols still serve history but no longer trade. Public market data is keyless; trading needs an API key.',
  spec: {
    symbolFormat: 'underscored pair; Bitcoin is XBT (not BTC). A settled derivative symbol (XBTUSD) is concatenated and still charts its history.',
    symbolExamples: ['XBT_USDT', 'ETH_USDT', 'SOL_USDT'],
    intervals: ['1m', '5m', '1h', '1d']
  },
  // Public market data is keyless; a key is only needed to trade / read account.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Testnet (demo)' },
    { value: 'live', label: 'Live' }
  ],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const secret = meta.secret || ''
    if (!apiKey || !secret) throw new Error('BitMEX API key and secret are required')
    // GET /user/margin doubles as the credential check and surfaces the account id.
    let margin: BitmexMargin
    try {
      margin = (await bitmexRest({ apiKey, secret, environment }, { path: '/api/v1/user/margin' })) as BitmexMargin
    } catch {
      throw new Error('Invalid BitMEX API key or secret')
    }
    const id = margin.account != null ? String(margin.account) : ''
    if (!id) throw new Error('Could not read a BitMEX account for this key')
    return { environment, accounts: [{ id, label: `BitMEX ${id}`, currency: 'XBT' }] }
  },
  fetchHistory: (params) => bitmexHistory(params),
  subscribe: (params, _conn, cb) => bitmexSubscribe(params, cb),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect BitMEX to read account data')
    // XBT wallet margin. Amounts are in satoshis (XBT-settled) — scale to XBT.
    const m = (await bitmexRest(bitmexAuth(conn), { path: '/api/v1/user/margin' })) as BitmexMargin
    return {
      provider: 'bitmex',
      accountId: m.account != null ? String(m.account) : (conn.meta?.accountId ?? ''),
      currency: 'XBT',
      balance: numOr(m.walletBalance, 0) / SATOSHI,
      nav: numOr(m.marginBalance, 0) / SATOSHI,
      unrealizedPL: numOr(m.unrealisedPnl, 0) / SATOSHI,
      realizedPL: numOr(m.realisedPnl, 0) / SATOSHI,
      marginUsed: numOr(m.maintMargin, 0) / SATOSHI,
      marginAvailable: numOr(m.availableMargin, 0) / SATOSHI,
      openPositionCount: 0,
      openTradeCount: 0
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect BitMEX to read positions')
    // Only open rows (currentQty != 0); BitMEX keeps zeroed rows for traded symbols.
    const res = (await bitmexRest(bitmexAuth(conn), {
      path: '/api/v1/position',
      query: { filter: JSON.stringify({ isOpen: true }) }
    })) as BitmexPosition[]
    return (Array.isArray(res) ? res : [])
      .filter((p) => numOr(p.currentQty, 0) !== 0)
      .map((p) => {
        const units = numOr(p.currentQty, 0)
        const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
        return {
          provider: 'bitmex',
          symbol: String(p.symbol ?? ''),
          units,
          side,
          averagePrice: numOr(p.avgEntryPrice, 0),
          unrealizedPL: numOr(p.unrealisedPnl, 0) / SATOSHI,
          realizedPL: numOr(p.realisedPnl, 0) / SATOSHI,
          marginUsed: numOr(p.maintMargin, 0) / SATOSHI
        }
      })
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect BitMEX to trade')
    const order = bitmexOrderParams(params)
    const res = (await bitmexRest(bitmexAuth(conn), {
      method: 'POST',
      path: '/api/v1/order',
      body: order
    })) as BitmexOrderResponse
    return mapBitmexOrderResult(res)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect BitMEX to trade')
    // A market order with execInst 'Close' flattens the whole position for the
    // symbol (BitMEX sizes it from the open position; a position is one-sided, so
    // params.side needs no handling).
    const res = (await bitmexRest(bitmexAuth(conn), {
      method: 'POST',
      path: '/api/v1/order',
      body: { symbol: bitmexSymbol(params.symbol), ordType: 'Market', execInst: 'Close' }
    })) as BitmexOrderResponse
    return mapBitmexOrderResult(res)
  }
}
