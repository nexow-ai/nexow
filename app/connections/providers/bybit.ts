// Bybit — crypto spot + derivatives on the V5 unified API, data + trading.
//
// Public market data is keyless and CORS-open for GET (verified: /v5/market
// echoes our origin in Access-Control-Allow-Origin), so candle history is
// fetched straight from the browser (api.bybit.com, falling back to
// api.bytick.com on 403/451) and live candles stream over the public spot
// WebSocket — exactly like Binance. Account/trading endpoints are SIGNED
// (HMAC-SHA256 hex over timestamp + apiKey + recvWindow + payload) and routed
// through the Nitro proxy at /api/connections/bybit so the secret never signs in
// the browser. Demo trading is a separate host (api-demo.bybit.com) with its own
// keys, selected by the connection's environment.
//
// Quirks this adapter normalizes:
//  - Symbols are concatenated (`BTCUSDT`); USDC perpetuals are `BTCPERP`, which
//    routes chart data to the linear category (USDT symbols chart as spot, like
//    Binance's spot-first charts).
//  - Interval tokens are minutes as bare numbers plus `D`/`W`/`M` — the same
//    token names the WS topic (`kline.60.BTCUSDT`).
//  - /market/kline returns NEWEST-first arrays of strings
//    `[start(ms), o, h, l, c, vol, turnover]` — reversed into ascending candles.
//  - Spot MARKET orders size in the QUOTE currency by default; we pass
//    `marketUnit: 'baseCoin'` so `units` always means base size, like every venue.
//  - One credential reaches one UNIFIED account (balances + linear positions).
//
// The pure symbol/interval/order mappers below are browser-safe and unit-tested.
// Anything that needs the secret (HMAC signing) or the demo host lives
// server-side in `server/utils/bybit.ts` — never import that here.

import type { Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Pure symbol / interval / order mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** BTC/USDT, btc-usdt, BTCUSDT -> BTCUSDT (Bybit symbols carry no separator). */
export function bybitSymbol(symbol: string): string {
  return (symbol || 'BTCUSDT').replace(/[/\-_\s]/g, '').toUpperCase()
}

/** Which kline category a symbol charts from: USDC perpetuals (`BTCPERP`) only
 *  exist as linear contracts; everything else charts as spot (Binance parity —
 *  USDT perp symbols are identical to their spot pair, and spot is the honest
 *  keyless default). */
export function bybitCategoryForSymbol(symbol: string): 'spot' | 'linear' {
  return /PERP$/.test(bybitSymbol(symbol)) ? 'linear' : 'spot'
}

// Interval string -> Bybit V5 interval token (minutes as bare numbers, plus
// D/W/M). The same token names the WS kline topic.
const INTERVAL_MAP: Record<string, string> = {
  '1m': '1',
  '3m': '3',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '2h': '120',
  '4h': '240',
  '6h': '360',
  '12h': '720',
  '1d': 'D',
  '1w': 'W',
  '1M': 'M'
}

/** Resolve an interval string to Bybit's token (defaults to 60 = 1h). */
export function bybitInterval(interval?: string): string {
  return INTERVAL_MAP[(interval || '1h').trim()] ?? '60'
}

/** One /market/kline row: `[start(ms), o, h, l, c, vol, turnover]`, all strings,
 *  NEWEST first. */
export type BybitKlineRow = unknown[]

/** Map Bybit kline rows to ascending normalized candles (start ms -> unix
 *  seconds), dropping any non-finite row rather than charting a NaN. */
export function mapBybitKlines(rows: BybitKlineRow[] | undefined): Candle[] {
  return (rows ?? [])
    .map((r) =>
      toCandle({ time: Math.floor(Number(r[0]) / 1000), open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] })
    )
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time)
}

/** Build Bybit order params from a widget OrderParams. `category` follows the
 *  same symbol-based routing as charts (`bybitCategoryForSymbol`) so a `PERP`
 *  symbol opens a linear position instead of silently trading spot. Signed
 *  `units` -> side + absolute qty; spot market orders carry `marketUnit:
 *  'baseCoin'` (Bybit sizes spot market buys in the quote currency by
 *  default — `marketUnit` is spot-only, linear `qty` is unambiguous), limit
 *  orders carry price + TIF. Throws on zero units or a limit order without a
 *  price. */
export function bybitOrderParams(params: OrderParams): Record<string, string> {
  if (!Number.isFinite(params.units) || params.units === 0) {
    throw new Error('Order units must be non-zero')
  }
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const symbol = bybitSymbol(params.symbol)
  const category = bybitCategoryForSymbol(symbol)
  const out: Record<string, string> = {
    category,
    symbol,
    side: params.units > 0 ? 'Buy' : 'Sell',
    orderType: isLimit ? 'Limit' : 'Market',
    qty: String(Math.abs(params.units))
  }
  if (isLimit) {
    out.price = String(params.price)
    out.timeInForce = params.tif || 'GTC'
  } else if (category === 'spot') {
    out.marketUnit = 'baseCoin'
  }
  return out
}

/** The fields we read off a /order/create result. */
export interface BybitOrderAck {
  orderId?: string
  orderLinkId?: string
}

/** Map a Bybit order-create ack to the normalized OrderResult. Bybit acks with
 *  just the order id (no fill detail), so instrument/units come from the request
 *  and status is 'pending', mirroring Kraken/Coinbase. */
export function mapBybitOrderResult(ack: BybitOrderAck | undefined, req: { symbol: string; units: number }): OrderResult {
  return {
    provider: 'bybit',
    status: 'pending',
    orderId: ack?.orderId || undefined,
    instrument: bybitSymbol(req.symbol),
    units: req.units
  }
}

/** The fields we read off one /position/list element. */
export interface BybitRawPosition {
  symbol?: string
  /** 'Buy' (long) | 'Sell' (short) | 'None'. */
  side?: string
  size?: string | number
  avgPrice?: string | number
  unrealisedPnl?: string | number
  curRealisedPnl?: string | number
  positionIM?: string | number
  /** 0 one-way, 1/2 hedge-mode legs — echoed back when closing. */
  positionIdx?: number
}

/** Map a Bybit linear position to the normalized shape. `size` is unsigned; the
 *  `side` ('Buy'/'Sell') carries the sign. */
export function mapBybitPosition(p: BybitRawPosition): Position {
  const mag = Math.abs(numOr(p.size, 0))
  const units = p.side === 'Sell' ? -mag : mag
  return {
    provider: 'bybit',
    symbol: String(p.symbol ?? ''),
    units,
    side: units > 0 ? 'long' : units < 0 ? 'short' : 'flat',
    averagePrice: numOr(p.avgPrice, 0),
    unrealizedPL: numOr(p.unrealisedPnl, 0),
    realizedPL: numOr(p.curRealisedPnl, 0),
    marginUsed: numOr(p.positionIM, 0)
  }
}

// ---------------------------------------------------------------------------
// Public market data — keyless, browser-direct (CORS-friendly for GET).
// ---------------------------------------------------------------------------

/** Public REST hosts, preferred first. `api.bybit.com` returns HTTP 403 from
 *  some cloud / US egress (GitHub-hosted runners); `api.bytick.com` is Bybit's
 *  documented alternate domain and serves the same V5 payload. */
export const BYBIT_PUBLIC_REST_HOSTS = ['https://api.bybit.com', 'https://api.bytick.com'] as const

const PUBLIC_WS_SPOT = 'wss://stream.bybit.com/v5/public/spot'
const PUBLIC_WS_LINEAR = 'wss://stream.bybit.com/v5/public/linear'

/** Build a keyless /v5/market/kline URL. `host` defaults to the preferred
 *  public REST host; callers that walk BYBIT_PUBLIC_REST_HOSTS pass each one. */
export function bybitKlineUrl(
  symbol: string,
  category: string,
  interval: string,
  limit: number,
  host: string = BYBIT_PUBLIC_REST_HOSTS[0]
): string {
  return `${host}/v5/market/kline?category=${category}&symbol=${symbol}&interval=${interval}&limit=${limit}`
}

/** HTTP statuses that mean "this egress is refused", not "the venue is down". */
export function isBybitRestrictedStatus(status: number): boolean {
  return status === 403 || status === 451
}

interface BybitKlineEnvelope {
  retCode?: number
  retMsg?: string
  result?: { list?: BybitKlineRow[] }
}

async function bybitHistory(params: DataParams): Promise<Candle[]> {
  const symbol = bybitSymbol(params.symbol)
  const category = bybitCategoryForSymbol(symbol)
  const interval = bybitInterval(params.interval)
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
  let lastStatus = 0
  for (const host of BYBIT_PUBLIC_REST_HOSTS) {
    const res = await fetch(bybitKlineUrl(symbol, category, interval, limit, host))
    lastStatus = res.status
    if (!res.ok) {
      if (isBybitRestrictedStatus(res.status)) continue
      throw new Error(`Bybit market data error ${res.status} for ${symbol}`)
    }
    const json = (await res.json()) as BybitKlineEnvelope
    if (json.retCode !== 0) throw new Error(json.retMsg || `Bybit error ${json.retCode} for ${symbol}`)
    return mapBybitKlines(json.result?.list)
  }
  throw new Error(`Bybit market data error ${lastStatus} for ${symbol}`)
}

interface BybitWsKline {
  start?: number
  open?: string | number
  high?: string | number
  low?: string | number
  close?: string | number
  volume?: string | number
}

/** Live candle stream over Bybit's public WebSocket — browser-direct, no key.
 *  Subscribes to `kline.{interval}.{symbol}`; Bybit pushes the forming candle on
 *  each update. Like the Binance/OKX streams we reconnect on close/error with
 *  capped exponential backoff (reset on a clean open) and a `stopped` flag so
 *  teardown halts it. */
function bybitSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const symbol = bybitSymbol(params.symbol)
  const topic = `kline.${bybitInterval(params.interval)}.${symbol}`
  const url = bybitCategoryForSymbol(symbol) === 'linear' ? PUBLIC_WS_LINEAR : PUBLIC_WS_SPOT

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
        const msg = JSON.parse(ev.data) as { topic?: string; data?: BybitWsKline[] }
        if (msg?.topic !== topic) return
        for (const k of msg.data ?? []) {
          const candle = toCandle({
            time: k.start != null ? Math.floor(Number(k.start) / 1000) : NaN,
            open: k.open,
            high: k.high,
            low: k.low,
            close: k.close,
            volume: k.volume
          })
          if (candle) cb(candle)
        }
      } catch {
        // ignore malformed / non-data frames (subscribe ack, pong, …)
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
// Signed account / trading endpoints — routed through the Nitro proxy.
// ---------------------------------------------------------------------------

interface BybitWalletBalance {
  totalEquity?: string | number
  totalWalletBalance?: string | number
  totalAvailableBalance?: string | number
  totalPerpUPL?: string | number
  totalInitialMargin?: string | number
}

/** Call the Nitro Bybit proxy (it signs with the secret key). */
async function bybitProxy(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  // Explicit <unknown>: see okxProxy — inference over Nitro's route table overflows.
  const res = (await $fetch<unknown>('/api/connections/bybit', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      secret: conn.meta?.secret || '',
      environment: conn.meta?.environment === 'live' ? 'live' : 'practice',
      method: opts.method ?? 'GET',
      path: opts.path,
      query: opts.query ?? {},
      body: opts.body
    }
  })) as { result?: unknown }
  return res.result
}

/** Read the unified wallet balance (doubles as the credential check). */
async function bybitWalletBalance(conn: ProviderConnection): Promise<BybitWalletBalance> {
  const res = (await bybitProxy(conn, {
    path: '/v5/account/wallet-balance',
    query: { accountType: 'UNIFIED' }
  })) as { list?: BybitWalletBalance[] }
  return res?.list?.[0] ?? {}
}

export const bybit: MarketProvider = {
  id: 'bybit',
  name: 'Bybit',
  description:
    'Crypto spot + derivatives on the unified V5 API. Public market data is keyless; account data and trading need an API key, with a demo trading environment.',
  spec: {
    symbolFormat: 'concatenated, no separator (USDC perpetuals end in PERP)',
    symbolExamples: ['BTCUSDT', 'ETHUSDT', 'BTCPERP'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  // Data stays keyless; a key is only needed to trade / read account data.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Demo trading' },
    { value: 'live', label: 'Live' }
  ],
  // One Bybit credential reaches one UNIFIED account.
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const secret = meta.secret || ''
    if (!apiKey || !secret) throw new Error('Bybit API key and secret are required')
    const conn: ProviderConnection = { providerId: 'bybit', apiKey, meta: { secret, environment } }
    try {
      await bybitWalletBalance(conn)
    } catch (e) {
      const msg = (e as { data?: { message?: string }; statusMessage?: string }).data?.message
      throw new Error(msg || (e as { statusMessage?: string }).statusMessage || 'Invalid Bybit API credentials')
    }
    const accounts: ConnectionAccount[] = [{ id: 'unified', label: 'Unified account', currency: 'USD' }]
    return { environment, accounts }
  },
  fetchHistory: (params) => bybitHistory(params),
  subscribe: (params, _conn, cb) => bybitSubscribe(params, cb),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Bybit to read account data')
    const [b, positions] = await Promise.all([
      bybitWalletBalance(conn),
      bybitProxy(conn, { path: '/v5/position/list', query: { category: 'linear', settleCoin: 'USDT' } }) as Promise<{
        list?: BybitRawPosition[]
      }>
    ])
    const open = (positions?.list ?? []).filter((p) => numOr(p.size, 0) !== 0).length
    return {
      provider: 'bybit',
      accountId: 'unified',
      currency: 'USD',
      balance: numOr(b.totalWalletBalance, 0),
      nav: numOr(b.totalEquity, 0),
      unrealizedPL: numOr(b.totalPerpUPL, 0),
      realizedPL: 0,
      marginUsed: numOr(b.totalInitialMargin, 0),
      marginAvailable: numOr(b.totalAvailableBalance, 0),
      openPositionCount: open,
      openTradeCount: open
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Bybit to read positions')
    const res = (await bybitProxy(conn, {
      path: '/v5/position/list',
      query: { category: 'linear', settleCoin: 'USDT' }
    })) as { list?: BybitRawPosition[] }
    return (res?.list ?? []).map(mapBybitPosition).filter((p) => p.units !== 0)
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Bybit to trade')
    const order = bybitOrderParams(params)
    const res = (await bybitProxy(conn, { method: 'POST', path: '/v5/order/create', body: order })) as BybitOrderAck
    return mapBybitOrderResult(res, params)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Bybit to trade')
    // Flatten the linear position with a reduce-only market order opposite its
    // side (positionIdx echoed back so hedge-mode legs close correctly).
    const symbol = bybitSymbol(params.symbol)
    const res = (await bybitProxy(conn, {
      path: '/v5/position/list',
      query: { category: 'linear', symbol }
    })) as { list?: BybitRawPosition[] }
    const pos = (res?.list ?? []).find((p) => numOr(p.size, 0) !== 0)
    if (!pos) throw new Error(`No open Bybit position for ${symbol}`)
    const size = Math.abs(numOr(pos.size, 0))
    const ack = (await bybitProxy(conn, {
      method: 'POST',
      path: '/v5/order/create',
      body: {
        category: 'linear',
        symbol,
        side: pos.side === 'Sell' ? 'Buy' : 'Sell',
        orderType: 'Market',
        qty: String(size),
        reduceOnly: true,
        positionIdx: pos.positionIdx ?? 0
      }
    })) as BybitOrderAck
    return mapBybitOrderResult(ack, { symbol, units: pos.side === 'Sell' ? size : -size })
  }
}
