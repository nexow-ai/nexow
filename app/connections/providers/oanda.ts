// OANDA — forex / metals / CFDs via the v20 API.
//
// By default every OANDA call goes through the Nitro proxy (the key transits our
// server, never persisted). As a flag-gated EXPERIMENT we can instead hit OANDA
// straight from the browser: its v20 endpoints reflect the page origin and
// whitelist Authorization/Content-Type/Accept-Datetime-Format in the CORS
// preflight, so no proxy is needed for cross-origin reads OR writes. The proxy
// stays the default and the fallback — flip nexow:oanda-direct on (see
// connectionDirectEnabled) only to verify that browser-direct works.
// Trade-off when on: the bearer token rides browser→OANDA directly instead of
// browser→our server→OANDA. The token already lives in browser IndexedDB (BYOK,
// the user's own key), so this doesn't change where the secret is exposed.

import type { Candle, DataParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { connectionDirectEnabled } from './lib/direct'
import type { MarketProvider, ProviderConnection } from './lib/types'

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

const OANDA_HOSTS: Record<'practice' | 'live', string> = {
  practice: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com'
}

function fetchStatus(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e?.status ?? e?.statusCode ?? e?.response?.status
}

function readableOandaAuthError(environment: 'practice' | 'live'): Error {
  const label = environment === 'live' ? 'live (fxtrade)' : 'practice (fxpractice)'
  return new Error(
    `OANDA rejected these ${label} credentials (401). Check that the token was created for the same environment, then reconnect OANDA so the account list is refreshed.`
  )
}

/** Reach OANDA either browser-direct (flag on) or via the Nitro proxy (default).
 *  Both modes resolve to the SAME OANDA JSON, so every caller stays unchanged. */
async function oandaFetch(
  auth: { apiKey: string; environment: 'practice' | 'live' },
  opts: { method?: 'GET' | 'POST' | 'PUT'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  const method = opts.method ?? 'GET'
  try {
    if (connectionDirectEnabled('oanda')) {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(opts.query ?? {})) qs.set(k, String(v))
      const url = `${OANDA_HOSTS[auth.environment]}${opts.path}${qs.toString() ? `?${qs}` : ''}`
      return await $fetch<unknown>(url, {
        method,
        headers: {
          Authorization: `Bearer ${auth.apiKey}`,
          'Content-Type': 'application/json',
          'Accept-Datetime-Format': 'RFC3339'
        },
        body: method === 'GET' ? undefined : (opts.body ?? {})
      })
    }
    // Default: forward through the stateless Nitro proxy (it adds the headers).
    return await $fetch<unknown>('/api/connections/oanda', {
      method: 'POST',
      body: { apiKey: auth.apiKey, environment: auth.environment, path: opts.path, query: opts.query, method, body: opts.body }
    })
  } catch (err) {
    if (fetchStatus(err) === 401) throw readableOandaAuthError(auth.environment)
    throw err
  }
}

/** A connection's OANDA auth (env already normalized to practice/live upstream). */
function oandaAuth(conn: ProviderConnection): { apiKey: string; environment: 'practice' | 'live' } {
  return { apiKey: conn.apiKey, environment: conn.meta?.environment === 'live' ? 'live' : 'practice' }
}

/** Read from OANDA (GET) — candles, account, positions. */
async function oandaProxy(
  conn: ProviderConnection,
  path: string,
  query: Record<string, string | number>
): Promise<unknown> {
  return oandaFetch(oandaAuth(conn), { path, query })
}

/** Write (POST/PUT) to OANDA — orders, position close, etc. */
async function oandaWrite(
  conn: ProviderConnection,
  method: 'POST' | 'PUT',
  path: string,
  reqBody: unknown
): Promise<Record<string, unknown>> {
  return oandaFetch(oandaAuth(conn), { method, path, body: reqBody }) as Promise<Record<string, unknown>>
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
      units: numOr(fill.units, 0),
      price: num(fill.price)
    }
  }
  if (cancel) {
    return {
      provider: 'oanda',
      status: 'cancelled',
      orderId: create?.id,
      instrument: String(create?.instrument ?? ''),
      units: numOr(create?.units, 0),
      reason: cancel.reason
    }
  }
  // Order accepted but not yet filled (e.g. a resting limit order).
  return {
    provider: 'oanda',
    status: create ? 'pending' : 'unknown',
    orderId: create?.id,
    instrument: String(create?.instrument ?? ''),
    units: numOr(create?.units, 0)
  }
}

function mapOandaCandles(candles: OandaCandle[]): Candle[] {
  return candles
    .filter((c) => c.mid)
    .map((c) =>
      toCandle({
        time: Math.floor(Date.parse(c.time) / 1000),
        open: c.mid!.o,
        high: c.mid!.h,
        low: c.mid!.l,
        close: c.mid!.c,
        volume: c.volume
      })
    )
    .filter((c): c is Candle => c !== null)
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

export const oanda: MarketProvider = {
  id: 'oanda',
  name: 'OANDA',
  description: 'Forex, metals and CFD candles via the OANDA v20 API.',
  spec: {
    symbolFormat: 'underscored pairs',
    symbolExamples: ['EUR_USD', 'GBP_JPY', 'XAU_USD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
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
    const res = (await oandaFetch(
      { apiKey, environment },
      { path: '/v3/accounts', query: {} }
    )) as { accounts?: { id: string }[] }
    const ids = (res.accounts ?? []).map((a) => a.id).filter(Boolean)
    if (!ids.length) throw new Error('No OANDA accounts found for this token')
    // Enrich each with its alias/currency from /summary so accounts are
    // recognizable in the UI. Tolerate a per-account failure (fall back to id).
    const accounts: ConnectionAccount[] = await Promise.all(
      ids.map(async (id) => {
        try {
          const sum = (await oandaFetch(
            { apiKey, environment },
            { path: `/v3/accounts/${id}/summary`, query: {} }
          )) as { account?: { alias?: string; currency?: string } }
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
      balance: numOr(a.balance, 0),
      nav: numOr(a.NAV, 0),
      unrealizedPL: numOr(a.unrealizedPL, 0),
      realizedPL: numOr(a.pl, 0),
      marginUsed: numOr(a.marginUsed, 0),
      marginAvailable: numOr(a.marginAvailable, 0),
      openPositionCount: numOr(a.openPositionCount, 0),
      openTradeCount: numOr(a.openTradeCount, 0)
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
      const longUnits = numOr(p.long?.units, 0)
      const shortUnits = numOr(p.short?.units, 0) // negative for shorts
      const units = longUnits + shortUnits
      const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
      const averagePrice =
        units > 0 ? numOr(p.long?.averagePrice, 0) : units < 0 ? numOr(p.short?.averagePrice, 0) : 0
      return {
        provider: 'oanda',
        symbol: p.instrument,
        units,
        side,
        averagePrice,
        unrealizedPL: numOr(p.unrealizedPL, 0),
        realizedPL: numOr(p.pl, 0),
        marginUsed: numOr(p.marginUsed, 0)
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
      units: numOr(fill?.units, 0),
      price: num(fill?.price)
    }
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect OANDA to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await oandaCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: oandaPollMs(params.interval),
      onError
    })
  }
}
