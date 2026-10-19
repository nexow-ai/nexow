// Deribit — crypto derivatives (options, perpetuals, dated futures), data + trading.
//
// Deribit speaks JSON-RPC 2.0 over both HTTP and WebSocket. Split by trust:
//  - PUBLIC market data is keyless and CORS-friendly, so candle history and the
//    live `chart.trades` stream are read straight from the browser (no proxy, no
//    key) — exactly like Binance/BitMEX public data. Charts always use LIVE data.
//  - PRIVATE calls (account / positions / orders) authenticate with OAuth2
//    client-credentials. The long-lived client secret is exchanged for a
//    short-lived bearer token, which we do SERVER-SIDE via the Nitro proxy at
//    /api/connections/deribit so the secret is never held in the browser to mint
//    tokens. (See server/api/connections/deribit.post.ts and DIRECT_BLOCKED_VENUES.)
//
// Quirks this adapter normalizes:
//  - Instrument names carry their own separators: `BTC-PERPETUAL`, `ETH-29MAR24`,
//    `BTC-29MAR24-50000-C` (option), `BTC_USDC` (spot). A bare currency like `btc`
//    is expanded to its perpetual (`BTC-PERPETUAL`).
//  - `resolution` is in minutes as a string (`1`,`5`,`60`,…) plus `1D` for daily.
//  - Position size is unsigned; the `direction` field ('buy'/'sell') carries the
//    sign, so we derive signed `units` from it.
//  - `currency` is the per-wallet account dimension (BTC/ETH/USDC/USDT) — Deribit
//    segregates margin/positions by settlement currency, like Binance's markets.
//
// The pure symbol/resolution/order mappers below are browser-safe and unit-tested.

import type { AccountSummary, Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { resolveInterval } from './lib/intervals'

// ---------------------------------------------------------------------------
// Pure mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** Settlement currencies Deribit segregates margin + positions by. Each is exposed
 *  as a connection "account" the widget targets via the `account` selector. */
export const DERIBIT_CURRENCIES = ['BTC', 'ETH', 'USDC', 'USDT'] as const

/** Canonical Deribit instrument name. Deribit names already carry their own
 *  separators, so we only uppercase + trim and expand a bare currency to its
 *  perpetual: `btc` -> `BTC-PERPETUAL`; `BTC-PERPETUAL`, `BTC-29MAR24-50000-C` and
 *  `BTC_USDC` pass through unchanged. */
export function deribitInstrument(symbol: string): string {
  const s = (symbol || 'BTC-PERPETUAL').trim().toUpperCase().replace(/\s+/g, '')
  if (!s) return 'BTC-PERPETUAL'
  // No instrument separator => a bare currency; default to its perpetual swap.
  if (!s.includes('-') && !s.includes('_')) return `${s}-PERPETUAL`
  return s
}

/** Common interval string -> Deribit chart resolution (minutes as a string, or
 *  `1D` for daily). Anything unmapped falls back to 60 (1h). */
const RESOLUTION_MAP: Record<string, string> = {
  '1m': '1',
  '3m': '3',
  '5m': '5',
  '10m': '10',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '2h': '120',
  '3h': '180',
  '6h': '360',
  '12h': '720',
  '1d': '1D'
}

export function deribitResolution(interval?: string): string {
  // Unsupported intervals used to silently become 60 (1h) — see lib/intervals.
  return resolveInterval(interval, RESOLUTION_MAP, '1h', 'Deribit')
}

/** Duration of a Deribit resolution in seconds (used to span the history window). */
export function deribitResolutionSeconds(resolution: string): number {
  return (resolution === '1D' ? 1440 : Number(resolution) || 60) * 60
}

/** A connection's selected settlement currency (the `account` it targets), guarded
 *  to a supported currency. Defaults to BTC. */
export function deribitCurrency(conn: ProviderConnection | null): string {
  const c = (conn?.meta?.accountId || 'BTC').toUpperCase()
  return (DERIBIT_CURRENCIES as readonly string[]).includes(c) ? c : 'BTC'
}

/** Map the widget's time-in-force onto Deribit's vocabulary; default GTC. */
const TIF_MAP: Record<string, string> = {
  GTC: 'good_til_cancelled',
  GTD: 'good_til_day',
  IOC: 'immediate_or_cancel',
  FOK: 'fill_or_kill'
}

/** Build Deribit order params (the `private/buy`|`private/sell` distinction is the
 *  caller's, from the sign of `units`). `amount` is the absolute size — in USD for
 *  inverse/perpetual futures, in the base coin for options/linear (see the brief).
 *  `post_only:false` so a normal taker order isn't silently rejected. Throws on
 *  zero units or a limit order without a price. */
export function deribitOrderParams(params: OrderParams): Record<string, string | number | boolean> {
  if (!Number.isFinite(params.units) || params.units === 0) {
    throw new Error('Order units must be non-zero')
  }
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const out: Record<string, string | number | boolean> = {
    instrument_name: deribitInstrument(params.symbol),
    amount: Math.abs(params.units),
    type: isLimit ? 'limit' : 'market',
    post_only: false
  }
  if (isLimit) {
    out.price = params.price as number
    out.time_in_force = TIF_MAP[(params.tif || 'GTC').toUpperCase()] ?? 'good_til_cancelled'
  }
  return out
}

// Deribit order_state -> the normalized OrderResult status.
const STATUS_MAP: Record<string, OrderResult['status']> = {
  filled: 'filled',
  open: 'pending',
  untriggered: 'pending',
  triggered: 'pending',
  rejected: 'rejected',
  cancelled: 'cancelled'
}

/** The fields we read off a Deribit order object (private/buy|sell|close_position). */
export interface DeribitOrder {
  order_id?: string
  order_state?: string
  instrument_name?: string
  direction?: 'buy' | 'sell'
  amount?: number
  filled_amount?: number
  average_price?: number
  price?: number | string
}

/** Map a Deribit order object to the normalized OrderResult. `units` are signed by
 *  direction (buy positive, sell negative); filled amount preferred over ordered. */
export function mapDeribitOrder(o: DeribitOrder): OrderResult {
  const qty = numOr(o.filled_amount, 0) || numOr(o.amount, 0)
  const signed = o.direction === 'sell' ? -qty : qty
  // average_price is 0 until a fill; fall back to the (limit) price, else undefined.
  const avg = numOr(o.average_price, 0)
  const price = avg > 0 ? avg : o.price != null ? num(o.price) : undefined
  return {
    provider: 'deribit',
    status: STATUS_MAP[String(o.order_state ?? '')] ?? 'unknown',
    orderId: o.order_id != null ? String(o.order_id) : undefined,
    instrument: String(o.instrument_name ?? ''),
    units: signed,
    price
  }
}

/** Deribit returns candles as parallel arrays keyed by `ticks` (ms). Zip them into
 *  ascending Candles, dropping any non-finite row. `status:'no_data'` yields []. */
interface DeribitChart {
  status?: string
  ticks?: number[]
  open?: number[]
  high?: number[]
  low?: number[]
  close?: number[]
  volume?: number[]
}

export function mapDeribitChart(r: DeribitChart | undefined): Candle[] {
  const ticks = r?.ticks ?? []
  if (!Array.isArray(ticks) || !ticks.length) return []
  return ticks
    .map((t, i) =>
      toCandle({
        time: Math.floor(t / 1000),
        open: r!.open?.[i],
        high: r!.high?.[i],
        low: r!.low?.[i],
        close: r!.close?.[i],
        volume: r!.volume?.[i]
      })
    )
    .filter((c): c is Candle => c !== null)
}

// ---------------------------------------------------------------------------
// Transport.
// ---------------------------------------------------------------------------

/** Public market data is read from LIVE Deribit (charts want deep history; testnet
 *  candles are too thin) — the WS straight from the browser, candle history via the
 *  proxy with `environment: 'live'` pinned. Private calls route through the proxy
 *  too, which picks the host from the connection's environment. */
const PUBLIC_WS = 'wss://www.deribit.com/ws/api/v2'

/** A connection's Deribit auth (client id + secret; env normalized practice/live). */
function deribitAuth(conn: ProviderConnection | null): {
  apiKey?: string
  secret?: string
  environment: 'practice' | 'live'
} {
  return {
    apiKey: conn?.apiKey,
    secret: conn?.meta?.secret,
    environment: conn?.meta?.environment === 'live' ? 'live' : 'practice'
  }
}

/** Call a private Deribit method through the Nitro proxy (it mints the token). */
async function deribitPrivate(
  conn: ProviderConnection,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const auth = deribitAuth(conn)
  return $fetch<unknown>('/api/connections/deribit', {
    method: 'POST',
    body: { apiKey: auth.apiKey, secret: auth.secret, environment: auth.environment, method, params }
  })
}

// ---------------------------------------------------------------------------
// Public market data — keyless. The live chart WebSocket is browser-direct, but
// candle HISTORY is not: `public/get_tradingview_chart_data` answers 200 with no
// `Access-Control-Allow-Origin` (verified 2026-07-29; sibling public methods like
// get_time do reflect the origin), so a browser gets the bytes and refuses to let
// JS read them. It therefore rides the Nitro proxy's keyless passthrough — no
// credentials are involved on that path.
// ---------------------------------------------------------------------------

async function deribitHistory(params: DataParams): Promise<Candle[]> {
  const instrument = deribitInstrument(params.symbol)
  const resolution = deribitResolution(params.interval)
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
  // get_tradingview_chart_data is windowed by start/end (ms); span `limit` bars
  // back from now (a little padding so the forming bar is included).
  const end = Date.now()
  const start = end - (limit + 1) * deribitResolutionSeconds(resolution) * 1000
  const result = (await $fetch<unknown>('/api/connections/deribit', {
    method: 'POST',
    body: {
      // Pin LIVE explicitly: the proxy picks its host from `environment` and
      // defaults to practice, but charts want live's deep history (see below).
      environment: 'live',
      method: 'public/get_tradingview_chart_data',
      params: {
        instrument_name: instrument,
        start_timestamp: start,
        end_timestamp: end,
        resolution
      }
    }
  })) as DeribitChart | undefined
  return mapDeribitChart(result)
}

interface DeribitTick {
  tick?: number
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
}

/** Live candle stream over Deribit's public WebSocket — browser-direct, no key.
 *
 *  Subscribes to `chart.trades.{instrument}.{resolution}` via JSON-RPC
 *  `public/subscribe`; Deribit pushes the forming candle on each update. Like the
 *  Binance/BitMEX streams we reconnect on close/error with capped exponential
 *  backoff (reset on a clean open) and a `stopped` flag so teardown halts it. */
function deribitSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const instrument = deribitInstrument(params.symbol)
  const resolution = deribitResolution(params.interval)
  const channel = `chart.trades.${instrument}.${resolution}`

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
    ws = new WebSocket(PUBLIC_WS)
    ws.onopen = () => {
      retries = 0
      ws?.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'public/subscribe', params: { channels: [channel] } }))
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        // Subscription notifications carry the channel + the forming candle.
        if (msg?.method !== 'subscription' || msg?.params?.channel !== channel) return
        const d = msg.params.data as DeribitTick
        const candle = toCandle({
          time: Math.floor(numOr(d.tick, 0) / 1000),
          open: d.open,
          high: d.high,
          low: d.low,
          close: d.close,
          volume: d.volume
        })
        if (candle) cb(candle)
      } catch {
        // ignore malformed / non-data frames (subscribe ack, heartbeat, …)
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
// Private account / position / trading endpoints — through the Nitro proxy.
// ---------------------------------------------------------------------------

interface DeribitAccountSummary {
  currency?: string
  balance?: number
  equity?: number
  available_funds?: number
  initial_margin?: number
  maintenance_margin?: number
  session_upl?: number
  session_rpl?: number
}

interface DeribitPosition {
  instrument_name?: string
  direction?: 'buy' | 'sell' | 'zero'
  size?: number
  average_price?: number
  floating_profit_loss?: number
  realized_profit_loss?: number
  maintenance_margin?: number
}

export const deribit: MarketProvider = {
  id: 'deribit',
  name: 'Deribit',
  description:
    'Crypto derivatives — options, perpetual swaps and dated futures. Public market data is keyless; account data and trading need an API key, with a full Testnet demo.',
  spec: {
    symbolFormat: 'instrument names with own separators: {CCY}-PERPETUAL, {CCY}-DDMMMYY (future), {CCY}-DDMMMYY-STRIKE-C|P (option), BASE_QUOTE (spot)',
    symbolExamples: ['BTC-PERPETUAL', 'ETH-PERPETUAL', 'BTC_USDC'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '2h', '6h', '12h', '1d']
  },
  // Public market data is keyless; a key is only needed to trade / read account.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Testnet (demo)' },
    { value: 'live', label: 'Live' }
  ],
  // Settlement currency (BTC/ETH/USDC/USDT) is the per-wallet account dimension.
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const secret = meta.secret || ''
    if (!apiKey || !secret) throw new Error('Deribit client ID and client secret are required')
    // get_account_summary doubles as the credential check (the proxy mints a token
    // from the client credentials first; an invalid pair fails auth here).
    try {
      await deribitPrivate({ providerId: 'deribit', apiKey, meta: { secret, environment } }, 'private/get_account_summary', {
        currency: 'BTC'
      })
    } catch (e) {
      const msg = (e as { data?: { message?: string }; statusMessage?: string }).data?.message
      throw new Error(msg || (e as { statusMessage?: string }).statusMessage || 'Invalid Deribit API credentials')
    }
    // Deribit segregates margin/positions by settlement currency; expose each as a
    // targetable account (the call above proves the key, no per-currency probing).
    const accounts: ConnectionAccount[] = DERIBIT_CURRENCIES.map((c) => ({ id: c, label: `${c} wallet`, currency: c }))
    return { environment, accounts }
  },
  fetchHistory: (params) => deribitHistory(params),
  subscribe: (params, _conn, cb) => deribitSubscribe(params, cb),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Deribit to read account data')
    const currency = deribitCurrency(conn)
    const a = (await deribitPrivate(conn, 'private/get_account_summary', { currency })) as DeribitAccountSummary
    return {
      provider: 'deribit',
      accountId: currency,
      currency: String(a.currency ?? currency),
      balance: numOr(a.balance, 0),
      nav: numOr(a.equity, 0),
      unrealizedPL: numOr(a.session_upl, 0),
      realizedPL: numOr(a.session_rpl, 0),
      marginUsed: numOr(a.initial_margin, 0),
      marginAvailable: numOr(a.available_funds, 0),
      openPositionCount: 0,
      openTradeCount: 0
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Deribit to read positions')
    const currency = deribitCurrency(conn)
    const res = (await deribitPrivate(conn, 'private/get_positions', { currency })) as DeribitPosition[]
    return (Array.isArray(res) ? res : [])
      .filter((p) => numOr(p.size, 0) !== 0)
      .map((p) => {
        // Position size is unsigned; `direction` ('buy'/'sell') carries the sign.
        const mag = Math.abs(numOr(p.size, 0))
        const side: Position['side'] = p.direction === 'buy' ? 'long' : p.direction === 'sell' ? 'short' : 'flat'
        return {
          provider: 'deribit',
          symbol: String(p.instrument_name ?? ''),
          units: side === 'short' ? -mag : mag,
          side,
          averagePrice: numOr(p.average_price, 0),
          unrealizedPL: numOr(p.floating_profit_loss, 0),
          realizedPL: numOr(p.realized_profit_loss, 0),
          marginUsed: numOr(p.maintenance_margin, 0)
        }
      })
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Deribit to trade')
    const order = deribitOrderParams(params)
    const method = params.units > 0 ? 'private/buy' : 'private/sell'
    const res = (await deribitPrivate(conn, method, order)) as { order?: DeribitOrder }
    return mapDeribitOrder(res.order ?? {})
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Deribit to trade')
    // close_position flattens the whole position for the instrument (reduce-only);
    // a Deribit position is one-sided, so params.side needs no handling.
    const res = (await deribitPrivate(conn, 'private/close_position', {
      instrument_name: deribitInstrument(params.symbol),
      type: 'market'
    })) as { order?: DeribitOrder }
    return mapDeribitOrder(res.order ?? {})
  }
}
