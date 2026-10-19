// Kalshi — CFTC-regulated event-contract exchange (prediction markets). Binary
// YES/NO contracts on real-world outcomes (elections, econ prints, sports, crypto
// levels), each priced 1–99 ¢ — the price IS the market-implied probability, so a
// candle's OHLC is in cents (0–100) and volume is the contract count.
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/kalshi. Kalshi's REST sends no CORS headers for our origin, so
// even keyless public market data (markets, candlesticks) is proxied; signed
// portfolio/trading calls add the RSA-PSS signature server-side so the private key
// stays off the wire to anyone but Kalshi (this is why there is no browser-direct
// toggle — see DIRECT_BLOCKED_VENUES). Public data needs no key; trading + account
// need an API key id + its RSA private key.
//
// Live updates are POLLED off the same keyless candlesticks endpoint (Kalshi's
// WebSocket requires a signed auth handshake even for public channels, so polling
// keeps charts working with no key). The mappers below are pure and unit-tested;
// anything that needs the private key lives server-side in server/utils/kalshi.ts —
// never import that here.

import type { AccountSummary, Candle, ClosePositionParams, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

const KALSHI_PATH_PREFIX = '/trade-api/v2'

// ---------------------------------------------------------------------------
// Symbol / interval mappers (pure, browser-safe — no key material).
// ---------------------------------------------------------------------------

/** Normalize a market ticker to Kalshi's upper-case form (e.g. `kxbtcd-…` → `KXBTCD-…`). */
export function kalshiTicker(symbol?: string): string {
  return (symbol || '').trim().toUpperCase()
}

/** Derive the series ticker from a market ticker: the prefix before the first dash
 *  (`KXBTCD-25JUN3017-T100000` → `KXBTCD`). The candlesticks endpoint is addressed
 *  by series AND market ticker, but a widget only ever passes the market ticker. */
export function kalshiSeriesTicker(symbol?: string): string {
  return kalshiTicker(symbol).split('-')[0] || ''
}

// Kalshi candlesticks accept only three period_interval values, in MINUTES.
const PERIOD_INTERVALS: Record<string, number> = {
  '1m': 1,
  '1h': 60,
  '1d': 1440
}

/** Resolve an interval string to a Kalshi period_interval (minutes). Anything other
 *  than the three supported granularities snaps to the nearest (defaults to 1h). */
export function kalshiPeriodInterval(interval?: string): number {
  const key = (interval || '1h').trim()
  if (PERIOD_INTERVALS[key]) return PERIOD_INTERVALS[key]
  // Snap unsupported intervals (5m/15m/30m/4h/1w) to the nearest supported bucket.
  const mins = parseIntervalMinutes(key)
  if (mins <= 1) return 1
  if (mins >= 1440) return 1440
  return 60
}

/** Best-effort minutes for an interval string like '5m' / '4h' / '1d'. */
function parseIntervalMinutes(interval: string): number {
  const m = interval.match(/^(\d+)\s*([mhdw])$/i)
  if (!m) return 60
  const n = Number(m[1])
  const unit = m[2]!.toLowerCase()
  return n * (unit === 'm' ? 1 : unit === 'h' ? 60 : unit === 'd' ? 1440 : 10080)
}

// ---------------------------------------------------------------------------
// Candlestick mapping. Prices are in CENTS (1–99). Each candle carries a `price`
// sub-object (last-traded OHLC, null in periods with no trades) plus `yes_bid` /
// `yes_ask` sub-objects — so a quiet period still has a quote to chart. We prefer
// the traded price and fall back to the bid/ask midpoint per OHLC field.
// ---------------------------------------------------------------------------

interface KalshiOhlc {
  open?: number | null
  high?: number | null
  low?: number | null
  close?: number | null
  // 2026 payload: the integer-cent fields were replaced by dollar STRINGS
  // ("0.4400"); the mapper reads either shape and normalizes to cents.
  open_dollars?: string | null
  high_dollars?: string | null
  low_dollars?: string | null
  close_dollars?: string | null
}
interface KalshiCandle {
  end_period_ts?: number
  price?: KalshiOhlc | null
  yes_bid?: KalshiOhlc | null
  yes_ask?: KalshiOhlc | null
  volume?: number | null
  /** 2026 payload: floating-point contract volume as a string ("14455.58"). */
  volume_fp?: string | number | null
}

type OhlcField = 'open' | 'high' | 'low' | 'close'

/** One OHLC value from a Kalshi sub-object in CENTS, whichever era the payload
 *  is from: the 2026 API serves dollar strings under `*_dollars` (×100 here) and
 *  no longer sends the legacy integer-cent fields, which older payloads carry. */
function ohlcCents(o: KalshiOhlc | null | undefined, field: OhlcField): number | undefined {
  const dollars = num(o?.[`${field}_dollars`])
  if (dollars !== undefined) return dollars * 100
  return num(o?.[field])
}

/** Resolve one OHLC field for a candle: the traded price if present, else the
 *  yes bid/ask midpoint (or whichever side exists). Undefined when nothing quotes. */
function candleField(c: KalshiCandle, field: OhlcField): number | undefined {
  const traded = ohlcCents(c.price, field)
  if (traded !== undefined) return traded
  const bid = ohlcCents(c.yes_bid, field)
  const ask = ohlcCents(c.yes_ask, field)
  if (bid !== undefined && ask !== undefined) return (bid + ask) / 2
  return bid ?? ask
}

/** Map Kalshi candlesticks (cents) to normalized candles, dropping any period with
 *  no price AND no quote on either side. `end_period_ts` is unix seconds. Volume
 *  prefers the 2026 `volume_fp` string over the legacy integer `volume`. */
export function mapKalshiCandles(rows: KalshiCandle[] | undefined): Candle[] {
  return (rows ?? [])
    .map((c) =>
      toCandle({
        time: c.end_period_ts,
        open: candleField(c, 'open'),
        high: candleField(c, 'high'),
        low: candleField(c, 'low'),
        close: candleField(c, 'close'),
        volume: num(c.volume_fp) ?? c.volume
      })
    )
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time)
}

// ---------------------------------------------------------------------------
// Order mapping. The generic signed `units` maps onto Kalshi's YES/NO model:
//   units > 0  →  buy YES contracts (long the outcome)
//   units < 0  →  buy NO  contracts (short the outcome)
// A limit `price` is in cents and lands on yes_price / no_price by the chosen side.
// ---------------------------------------------------------------------------

/** Side a signed order quantity targets: positive → YES, negative → NO. */
export function kalshiOrderSide(units: number): 'yes' | 'no' {
  return units >= 0 ? 'yes' : 'no'
}

interface KalshiOrderBody {
  ticker: string
  action: 'buy' | 'sell'
  side: 'yes' | 'no'
  count: number
  type: 'market' | 'limit'
  client_order_id: string
  yes_price?: number
  no_price?: number
}

/** Build a Kalshi create-order body from a widget OrderParams. Count is the absolute
 *  contract quantity; a limit price (cents) lands on yes_price/no_price by side.
 *  Throws on a zero count or a limit order without a price. */
export function kalshiOrderBody(params: OrderParams, clientOrderId: string): KalshiOrderBody {
  const count = Math.round(Math.abs(params.units))
  if (!Number.isFinite(params.units) || count === 0) throw new Error('Order count must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price (in cents)')
  const side = kalshiOrderSide(params.units)
  const body: KalshiOrderBody = {
    ticker: kalshiTicker(params.symbol),
    action: 'buy',
    side,
    count,
    type: isLimit ? 'limit' : 'market',
    client_order_id: clientOrderId
  }
  if (isLimit) {
    const price = Math.round(params.price!)
    if (side === 'yes') body.yes_price = price
    else body.no_price = price
  }
  return body
}

// Kalshi order status -> normalized OrderResult status.
const ORDER_STATUS: Record<string, OrderResult['status']> = {
  resting: 'pending',
  pending: 'pending',
  executed: 'filled',
  canceled: 'cancelled',
  cancelled: 'cancelled'
}

interface KalshiOrderResponse {
  order?: { order_id?: string; status?: string }
}

/** Map a Kalshi create-order response to a normalized OrderResult. Units are signed
 *  by the request; an unknown status maps to 'unknown' (refused → 'rejected'). */
export function mapKalshiOrderResult(res: KalshiOrderResponse, req: { symbol: string; units: number }): OrderResult {
  const order = res?.order ?? {}
  const raw = String(order.status ?? '')
  return {
    provider: 'kalshi',
    status: ORDER_STATUS[raw] ?? (raw ? 'rejected' : 'unknown'),
    orderId: order.order_id,
    instrument: kalshiTicker(req.symbol),
    units: req.units
  }
}

// ---------------------------------------------------------------------------
// Position mapping. A market_position's `position` is net contracts, signed:
// positive = long YES, negative = long NO. `market_exposure` and `realized_pnl`
// are in cents.
// ---------------------------------------------------------------------------

interface KalshiMarketPosition {
  ticker?: string
  position?: number
  market_exposure?: number
  realized_pnl?: number
}

/** Map Kalshi market positions to normalized positions, dropping flat lines. Price
 *  is in cents: averagePrice = exposure / |contracts|; P&L converts cents → dollars. */
export function mapKalshiPositions(rows: KalshiMarketPosition[] | undefined): Position[] {
  return (rows ?? [])
    .map((p) => {
      const units = numOr(p.position, 0)
      const exposure = numOr(p.market_exposure, 0)
      return {
        provider: 'kalshi',
        symbol: kalshiTicker(p.ticker),
        units,
        side: (units > 0 ? 'long' : units < 0 ? 'short' : 'flat') as Position['side'],
        averagePrice: units !== 0 ? exposure / Math.abs(units) : 0,
        unrealizedPL: 0,
        realizedPL: numOr(p.realized_pnl, 0) / 100,
        marginUsed: exposure / 100
      }
    })
    .filter((p) => p.units !== 0)
}

interface KalshiBalanceResponse {
  balance?: number
}
interface KalshiPositionsResponse {
  market_positions?: KalshiMarketPosition[]
}

/** Map a Kalshi balance (cents) + positions into a normalized account summary. */
export function mapKalshiAccount(bal: KalshiBalanceResponse, pos: KalshiPositionsResponse): AccountSummary {
  const cash = numOr(bal.balance, 0) / 100
  const positions = mapKalshiPositions(pos.market_positions)
  const exposure = positions.reduce((s, p) => s + p.marginUsed, 0)
  const realized = positions.reduce((s, p) => s + p.realizedPL, 0)
  return {
    provider: 'kalshi',
    accountId: 'kalshi',
    currency: 'USD',
    balance: cash,
    nav: cash + exposure,
    unrealizedPL: 0,
    realizedPL: realized,
    marginUsed: exposure,
    marginAvailable: cash,
    openPositionCount: positions.length,
    openTradeCount: 0
  }
}

// ---------------------------------------------------------------------------
// Proxy transport — every call routes through the Nitro proxy (no browser-direct).
// ---------------------------------------------------------------------------

function envOf(conn: ProviderConnection | null): string {
  return conn?.meta?.environment === 'demo' || conn?.meta?.environment === 'practice' ? 'demo' : 'live'
}

async function kalshiPublic(
  environment: string,
  path: string,
  query: Record<string, string | number> = {}
): Promise<Record<string, unknown>> {
  return (await $fetch<unknown>('/api/connections/kalshi', {
    method: 'POST',
    body: { environment, path: `${KALSHI_PATH_PREFIX}${path}`, query, signed: false }
  })) as Record<string, unknown>
}

async function kalshiPrivate(
  conn: ProviderConnection,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  opts: { query?: Record<string, string | number>; body?: unknown } = {}
): Promise<Record<string, unknown>> {
  return (await $fetch<unknown>('/api/connections/kalshi', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      secret: conn.meta?.secret || '',
      environment: envOf(conn),
      method,
      path: `${KALSHI_PATH_PREFIX}${path}`,
      query: opts.query,
      body: opts.body,
      signed: true
    }
  })) as Record<string, unknown>
}

async function kalshiHistory(params: DataParams, conn: ProviderConnection | null): Promise<Candle[]> {
  const ticker = kalshiTicker(params.symbol)
  const series = kalshiSeriesTicker(params.symbol)
  if (!series) throw new Error('A Kalshi market ticker is required (e.g. KXBTCD-25JUN3017-T100000)')
  const periodMinutes = kalshiPeriodInterval(params.interval)
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
  const end = Math.floor(Date.now() / 1000)
  // Generous lookback so `limit` candles exist despite quiet (untraded) periods.
  const start = end - periodMinutes * 60 * limit
  const res = (await kalshiPublic(envOf(conn), `/series/${encodeURIComponent(series)}/markets/${encodeURIComponent(ticker)}/candlesticks`, {
    start_ts: start,
    end_ts: end,
    period_interval: periodMinutes
  })) as { candlesticks?: KalshiCandle[] }
  return mapKalshiCandles(res.candlesticks).slice(-limit)
}

/** Generate a client order id (uuid where available, else a random hex string). */
function clientOrderId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `nx-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`
}

export const kalshi: MarketProvider = {
  id: 'kalshi',
  name: 'Kalshi',
  description:
    'CFTC-regulated event-contract exchange (prediction markets). Binary YES/NO contracts priced in cents (the implied probability); candles + live polling are keyless, trading needs an API key id + RSA private key.',
  spec: {
    symbolFormat:
      'Kalshi market ticker SERIES-EVENT-STRIKE; the series prefix (before the first dash) is derived automatically. Prices/candles are in cents (1–99 = implied probability %).',
    symbolExamples: ['KXBTCD-25JUN3017-T100000', 'KXNFLGAME-25OCT12CLEPIT-CLE', 'KXHIGHNY-25JUN30-B90'],
    intervals: ['1m', '1h', '1d']
  },
  // Public market data is keyless (routed unsigned through the proxy); a key is only
  // needed to trade / read account data.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Demo (mock funds)' },
    { value: 'live', label: 'Live' }
  ],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'demo' || meta.environment === 'practice' ? 'practice' : 'live'
    if (!apiKey) throw new Error('Kalshi API key id is required')
    if (!meta.secret) throw new Error('Kalshi RSA private key is required')
    // A cheap signed read proves the key id + private key + environment line up.
    await kalshiPrivate({ providerId: 'kalshi', apiKey, meta: { secret: meta.secret, environment } }, 'GET', '/portfolio/balance')
    return { environment, accounts: [{ id: 'kalshi', label: 'Kalshi', currency: 'USD' }] }
  },
  fetchHistory: (params, conn) => kalshiHistory(params, conn),
  subscribe(params, conn, cb, onError) {
    // Poll the latest candle off the keyless candlesticks endpoint. 1-minute candles
    // refresh fast; hourly/daily far less, so poll accordingly.
    const periodMinutes = kalshiPeriodInterval(params.interval)
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await kalshiHistory({ ...params, limit: 2 }, conn)).at(-1),
      onValue: cb,
      baseMs: periodMinutes <= 1 ? 15_000 : 60_000,
      onError
    })
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Kalshi to read account data')
    const [bal, pos] = await Promise.all([
      kalshiPrivate(conn, 'GET', '/portfolio/balance') as Promise<KalshiBalanceResponse>,
      kalshiPrivate(conn, 'GET', '/portfolio/positions') as Promise<KalshiPositionsResponse>
    ])
    return mapKalshiAccount(bal, pos)
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Kalshi to read positions')
    const res = (await kalshiPrivate(conn, 'GET', '/portfolio/positions')) as KalshiPositionsResponse
    return mapKalshiPositions(res.market_positions)
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Kalshi to trade')
    const body = kalshiOrderBody(params, clientOrderId())
    const res = (await kalshiPrivate(conn, 'POST', '/portfolio/orders', { body })) as KalshiOrderResponse
    return mapKalshiOrderResult(res, params)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Kalshi to trade')
    const ticker = kalshiTicker(params.symbol)
    const res = (await kalshiPrivate(conn, 'GET', '/portfolio/positions')) as KalshiPositionsResponse
    const pos = (res.market_positions ?? []).find((p) => kalshiTicker(p.ticker) === ticker && numOr(p.position, 0) !== 0)
    if (!pos) throw new Error(`No open Kalshi position for ${ticker}`)
    const units = numOr(pos.position, 0)
    // Flatten by SELLING the held side (yes if long, no if short).
    const body: KalshiOrderBody = {
      ticker,
      action: 'sell',
      side: units > 0 ? 'yes' : 'no',
      count: Math.abs(units),
      type: 'market',
      client_order_id: clientOrderId()
    }
    const sent = (await kalshiPrivate(conn, 'POST', '/portfolio/orders', { body })) as KalshiOrderResponse
    return mapKalshiOrderResult(sent, { symbol: ticker, units: -units })
  }
}
