// The connector abstraction: each market-data provider maps its own API to the
// common Candle / DataParams shape so widgets can request data the same way from
// any connector — and mix providers in one widget to cross-reference markets.
//
// Provider methods run HOST-SIDE (never inside the widget iframe). The host holds
// the keys. Binance public data is keyless and CORS-friendly, so it calls the
// exchange directly; OANDA has no browser CORS, so it routes through the Nitro
// proxy at /api/connectors/oanda while the key still originates in the browser.

import type {
  AccountSummary,
  Candle,
  ClosePositionParams,
  DataParams,
  OrderParams,
  OrderResult,
  Position
} from './widgetContract'
import { fetchHistory as binanceHistory, subscribe as binanceSubscribe } from './marketData'
import type { ConnectionAccount, ConnectionScope } from './connectionTypes'

/** What a venue's `validate` resolves: the normalized environment plus every
 *  account the credential can reach (auto-discovered — never collapsed to one). */
export interface ValidateResult {
  environment?: 'practice' | 'live'
  accounts?: ConnectionAccount[]
}

/** A stored connection: the user's key + provider-specific metadata. */
export interface ProviderConnection {
  providerId: string
  apiKey: string
  meta?: Record<string, string>
}

/** A field the connect form should collect besides the API key. */
export interface ConnectField {
  key: string
  label: string
  type?: 'text' | 'select'
  placeholder?: string
  optional?: boolean
  options?: { label: string; value: string }[]
}

export interface MarketProvider {
  id: string
  name: string
  description: string
  /** Whether an API key is required before the provider can serve data. */
  requiresKey: boolean
  /** Extra fields (besides the API key) the connect form collects. */
  fields: ConnectField[]
  /** What a connection to this venue can do. First entry is the default scope. */
  scopes: ConnectionScope[]
  /** Demo/live environments this venue supports, if any. */
  environments?: { value: 'demo' | 'live'; label: string }[]
  /** Whether the venue supports holding multiple accounts. */
  multiAccount?: boolean
  /** Validate the key and discover what it can reach (environment + accounts).
   *  Throws with a human-readable message on invalid input. */
  validate?: (input: { apiKey: string; meta: Record<string, string> }) => Promise<ValidateResult>
  fetchHistory: (params: DataParams, conn: ProviderConnection | null) => Promise<Candle[]>
  subscribe: (params: DataParams, conn: ProviderConnection | null, cb: (c: Candle) => void) => () => void
  /** Account summary (balance/NAV/margin/P&L). Present only for brokers that expose it. */
  fetchAccount?: (conn: ProviderConnection | null) => Promise<AccountSummary>
  /** Open positions. Present only for brokers that expose it. */
  fetchPositions?: (conn: ProviderConnection | null) => Promise<Position[]>
  /** Place a real order. Present only for brokers that support trading. */
  placeOrder?: (params: OrderParams, conn: ProviderConnection | null) => Promise<OrderResult>
  /** Close an open position. Present only for brokers that support trading. */
  closePosition?: (params: ClosePositionParams, conn: ProviderConnection | null) => Promise<OrderResult>
}

// ---------------------------------------------------------------------------
// Binance — crypto, public market data (no key). Reuses the Phase-1 source.
// ---------------------------------------------------------------------------

const binance: MarketProvider = {
  id: 'binance',
  name: 'Binance',
  description: 'Crypto spot market data (public, no key required).',
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  fetchHistory: (params) => binanceHistory(params),
  subscribe: (params, _conn, cb) => binanceSubscribe(params, cb)
}

// ---------------------------------------------------------------------------
// OANDA — forex / metals / CFDs. Routed through the Nitro proxy for CORS.
// ---------------------------------------------------------------------------

/** EUR/USD, eurusd, EUR-USD -> EUR_USD ; passes through already-underscored. */
function oandaInstrument(symbol: string): string {
  const s = (symbol || 'EUR_USD').trim().toUpperCase()
  if (s.includes('_')) return s.replace(/[\/\-\s]/g, '_')
  const cleaned = s.replace(/[\/\-\s]/g, '')
  if (cleaned.length === 6) return `${cleaned.slice(0, 3)}_${cleaned.slice(3)}`
  return cleaned
}

/** Common interval string -> OANDA CandlestickGranularity. */
function oandaGranularity(interval?: string): string {
  const map: Record<string, string> = {
    '1m': 'M1',
    '2m': 'M2',
    '5m': 'M5',
    '10m': 'M10',
    '15m': 'M15',
    '30m': 'M30',
    '1h': 'H1',
    '2h': 'H2',
    '4h': 'H4',
    '6h': 'H6',
    '8h': 'H8',
    '12h': 'H12',
    '1d': 'D',
    '1w': 'W',
    '1M': 'M'
  }
  return map[(interval || '1h').trim()] ?? 'H1'
}

/** Rough poll cadence (ms) for live candles, by granularity. */
function oandaPollMs(interval?: string): number {
  const g = oandaGranularity(interval)
  if (g.startsWith('S') || g === 'M1' || g === 'M2') return 2000
  if (g.startsWith('M')) return 5000
  return 15000
}

interface OandaCandle {
  time: string
  mid?: { o: string; h: string; l: string; c: string }
  volume?: number
  complete?: boolean
}

interface OandaPositionSide {
  units?: string
  averagePrice?: string
}

interface OandaPosition {
  instrument: string
  pl?: string
  unrealizedPL?: string
  marginUsed?: string
  long?: OandaPositionSide
  short?: OandaPositionSide
}

/** Call the Nitro OANDA proxy with the user's key (key transits, not stored server-side). */
async function oandaProxy(
  conn: ProviderConnection,
  path: string,
  query: Record<string, string | number>
): Promise<unknown> {
  return $fetch('/api/connectors/oanda', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      environment: conn.meta?.environment || 'practice',
      path,
      query
    }
  })
}

/** Write (POST/PUT) to OANDA via the proxy — orders, position close, etc. */
async function oandaWrite(
  conn: ProviderConnection,
  method: 'POST' | 'PUT',
  path: string,
  reqBody: unknown
): Promise<Record<string, unknown>> {
  return $fetch('/api/connectors/oanda', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      environment: conn.meta?.environment || 'practice',
      method,
      path,
      body: reqBody
    }
  }) as Promise<Record<string, unknown>>
}

interface OandaTxn {
  id?: string
  instrument?: string
  units?: string
  price?: string
  reason?: string
  tradeOpened?: { tradeID?: string }
}

function mapOandaOrderResult(res: Record<string, unknown>): OrderResult {
  const fill = res.orderFillTransaction as OandaTxn | undefined
  const cancel = res.orderCancelTransaction as OandaTxn | undefined
  const create = res.orderCreateTransaction as OandaTxn | undefined
  if (fill) {
    return {
      provider: 'oanda',
      status: 'filled',
      orderId: create?.id,
      tradeId: fill.tradeOpened?.tradeID,
      instrument: String(fill.instrument ?? create?.instrument ?? ''),
      units: Number(fill.units ?? 0),
      price: fill.price != null ? Number(fill.price) : undefined
    }
  }
  if (cancel) {
    return {
      provider: 'oanda',
      status: 'cancelled',
      orderId: create?.id,
      instrument: String(create?.instrument ?? ''),
      units: Number(create?.units ?? 0),
      reason: cancel.reason
    }
  }
  // Order accepted but not yet filled (e.g. a resting limit order).
  return {
    provider: 'oanda',
    status: create ? 'pending' : 'unknown',
    orderId: create?.id,
    instrument: String(create?.instrument ?? ''),
    units: Number(create?.units ?? 0)
  }
}

function mapOandaCandles(candles: OandaCandle[]): Candle[] {
  return candles
    .filter((c) => c.mid)
    .map((c) => ({
      time: Math.floor(Date.parse(c.time) / 1000),
      open: Number(c.mid!.o),
      high: Number(c.mid!.h),
      low: Number(c.mid!.l),
      close: Number(c.mid!.c),
      volume: Number(c.volume ?? 0)
    }))
}

async function oandaCandles(conn: ProviderConnection, params: DataParams, count: number): Promise<Candle[]> {
  const accountId = conn.meta?.accountId
  if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
  const instrument = oandaInstrument(params.symbol)
  const res = (await oandaProxy(conn, `/v3/accounts/${accountId}/instruments/${instrument}/candles`, {
    granularity: oandaGranularity(params.interval),
    count,
    price: 'M'
  })) as { candles?: OandaCandle[] }
  return mapOandaCandles(res.candles ?? [])
}

const oanda: MarketProvider = {
  id: 'oanda',
  name: 'OANDA',
  description: 'Forex, metals and CFD candles via the OANDA v20 API.',
  requiresKey: true,
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Practice (fxpractice)' },
    { value: 'live', label: 'Live (fxtrade)' }
  ],
  multiAccount: true,
  fields: [
    {
      key: 'environment',
      label: 'Environment',
      type: 'select',
      options: [
        { label: 'Practice (fxpractice)', value: 'practice' },
        { label: 'Live (fxtrade)', value: 'live' }
      ]
    }
  ],
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    // A single OANDA token can reach MANY accounts; GET /v3/accounts lists them
    // all (and doubles as the token check). We auto-attach every one.
    const res = (await $fetch('/api/connectors/oanda', {
      method: 'POST',
      body: { apiKey, environment, path: '/v3/accounts', query: {} }
    })) as { accounts?: { id: string }[] }
    const ids = (res.accounts ?? []).map((a) => a.id).filter(Boolean)
    if (!ids.length) throw new Error('No OANDA accounts found for this token')
    // Enrich each with its alias/currency from /summary so accounts are
    // recognizable in the UI. Tolerate a per-account failure (fall back to id).
    const accounts: ConnectionAccount[] = await Promise.all(
      ids.map(async (id) => {
        try {
          const sum = (await $fetch('/api/connectors/oanda', {
            method: 'POST',
            body: { apiKey, environment, path: `/v3/accounts/${id}/summary`, query: {} }
          })) as { account?: { alias?: string; currency?: string } }
          const a = sum.account
          return { id, label: a?.alias || id, currency: a?.currency }
        } catch {
          return { id, label: id }
        }
      })
    )
    return { environment, accounts }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect OANDA to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return oandaCandles(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect OANDA to read account data')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
    const res = (await oandaProxy(conn, `/v3/accounts/${accountId}/summary`, {})) as {
      account: Record<string, string | number>
    }
    const a = res.account
    return {
      provider: 'oanda',
      accountId: String(a.id),
      currency: String(a.currency),
      balance: Number(a.balance),
      nav: Number(a.NAV),
      unrealizedPL: Number(a.unrealizedPL),
      realizedPL: Number(a.pl),
      marginUsed: Number(a.marginUsed ?? 0),
      marginAvailable: Number(a.marginAvailable ?? 0),
      openPositionCount: Number(a.openPositionCount ?? 0),
      openTradeCount: Number(a.openTradeCount ?? 0)
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect OANDA to read positions')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
    const res = (await oandaProxy(conn, `/v3/accounts/${accountId}/openPositions`, {})) as {
      positions?: OandaPosition[]
    }
    return (res.positions ?? []).map((p) => {
      const longUnits = Number(p.long?.units ?? 0)
      const shortUnits = Number(p.short?.units ?? 0) // negative for shorts
      const units = longUnits + shortUnits
      const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
      const averagePrice =
        units > 0 ? Number(p.long?.averagePrice ?? 0) : units < 0 ? Number(p.short?.averagePrice ?? 0) : 0
      return {
        provider: 'oanda',
        symbol: p.instrument,
        units,
        side,
        averagePrice,
        unrealizedPL: Number(p.unrealizedPL ?? 0),
        realizedPL: Number(p.pl ?? 0),
        marginUsed: Number(p.marginUsed ?? 0)
      }
    })
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect OANDA to trade')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
    if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
    const isLimit = params.type === 'limit'
    if (isLimit && !params.price) throw new Error('Limit orders require a price')
    const order: Record<string, unknown> = {
      type: isLimit ? 'LIMIT' : 'MARKET',
      instrument: oandaInstrument(params.symbol),
      units: String(Math.trunc(params.units)),
      timeInForce: params.tif || (isLimit ? 'GTC' : 'FOK'),
      positionFill: 'DEFAULT'
    }
    if (isLimit) order.price = String(params.price)
    if (params.takeProfit) order.takeProfitOnFill = { price: String(params.takeProfit) }
    if (params.stopLoss) order.stopLossOnFill = { price: String(params.stopLoss) }
    const res = await oandaWrite(conn, 'POST', `/v3/accounts/${accountId}/orders`, { order })
    return mapOandaOrderResult(res)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect OANDA to trade')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
    const instrument = oandaInstrument(params.symbol)
    const reqBody: Record<string, string> = {}
    if (!params.side || params.side === 'long') reqBody.longUnits = 'ALL'
    if (!params.side || params.side === 'short') reqBody.shortUnits = 'ALL'
    const res = await oandaWrite(conn, 'PUT', `/v3/accounts/${accountId}/positions/${instrument}/close`, reqBody)
    // Close responses carry long/short order-fill transactions; surface the first fill.
    const fill = (res.longOrderFillTransaction || res.shortOrderFillTransaction) as OandaTxn | undefined
    return {
      provider: 'oanda',
      status: fill ? 'filled' : 'unknown',
      tradeId: fill?.tradeOpened?.tradeID,
      instrument,
      units: Number(fill?.units ?? 0),
      price: fill?.price != null ? Number(fill.price) : undefined
    }
  },
  subscribe(params, conn, cb) {
    if (!conn) throw new Error('Connect OANDA to use this data')
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const poll = async () => {
      if (stopped) return
      try {
        const candles = await oandaCandles(conn, params, 2)
        const last = candles[candles.length - 1]
        if (last && !stopped) cb(last)
      } catch {
        // transient poll error — keep trying
      }
      if (!stopped) timer = setTimeout(poll, oandaPollMs(params.interval))
    }
    void poll()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }
}

// ---------------------------------------------------------------------------
// Registry. UI order lists OANDA first (per product order); binance is the
// keyless default data source.
// ---------------------------------------------------------------------------

export const PROVIDERS: Record<string, MarketProvider> = { oanda, binance }
export const PROVIDER_LIST: MarketProvider[] = [oanda, binance]

/** Resolve which provider a data request targets when none is specified. */
export function defaultProviderFor(symbol: string): string {
  // Binance symbols are never underscored; OANDA instruments conventionally are.
  return /_/.test(symbol || '') ? 'oanda' : 'binance'
}
