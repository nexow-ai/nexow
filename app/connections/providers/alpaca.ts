// Alpaca — US equities + crypto, data and trading. Routed through the Nitro proxy
// by default (no browser CORS). Two-secret auth: the key id rides as apiKey, the
// secret rides in meta.apiSecret (toRuntimeConn funnels every non-apiKey
// credential into meta). Trading is single-account, so no accountId in paths.
//
// Browser-direct is the same flag-gated experiment as OANDA (see ./direct and
// connectionDirectEnabled / nexow:alpaca-direct): with the flag on, calls go
// straight to Alpaca from the browser, which serves `ACAO: *` and whitelists the
// two APCA auth headers on both its data and trading hosts (verified live).
// Note vs OANDA: the DATA host's preflight does NOT allow Content-Type, so we
// send it ONLY on writes (which hit the trading host, where it is allowed) —
// adding it to a data-host GET would fail the preflight.

import type { Candle, DataParams, OrderResult, Position } from '~/connections/contract'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { connectionDirectEnabled } from './lib/direct'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** Crypto symbols carry a separator (BTC/USD, BTC-USD); equities do not (AAPL). */
function isCryptoSymbol(symbol: string): boolean {
  return /[/-]/.test(symbol || '')
}

/** Canonical Alpaca symbol: BTC-USD -> BTC/USD for crypto; AAPL passes through. */
function alpacaSymbol(symbol: string): string {
  const s = (symbol || '').trim().toUpperCase()
  return isCryptoSymbol(s) ? s.replace(/-/g, '/') : s
}

/** Common interval string -> Alpaca bar timeframe (1Min..1Month). */
function alpacaTimeframe(interval?: string): string {
  const map: Record<string, string> = {
    '1m': '1Min',
    '2m': '2Min',
    '5m': '5Min',
    '10m': '10Min',
    '15m': '15Min',
    '30m': '30Min',
    '1h': '1Hour',
    '2h': '2Hour',
    '4h': '4Hour',
    '6h': '6Hour',
    '8h': '8Hour',
    '12h': '12Hour',
    '1d': '1Day',
    '1w': '1Week',
    '1M': '1Month'
  }
  return map[(interval || '1m').trim()] ?? '1Min'
}

/** Rough poll cadence (ms) for live candles, by timeframe. */
function alpacaPollMs(interval?: string): number {
  const tf = alpacaTimeframe(interval)
  if (/Min$/.test(tf)) return parseInt(tf, 10) <= 2 ? 2000 : 5000
  return 15000
}

interface AlpacaBar {
  t: string
  o: number
  h: number
  l: number
  c: number
  v?: number
}

function mapAlpacaBars(bars: AlpacaBar[]): Candle[] {
  return bars
    .map((b) =>
      toCandle({ time: Math.floor(Date.parse(b.t) / 1000), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })
    )
    .filter((c): c is Candle => c !== null)
}

const ALPACA_DATA_BASE = 'https://data.alpaca.markets'
const ALPACA_TRADING_BASE: Record<'practice' | 'live', string> = {
  practice: 'https://paper-api.alpaca.markets',
  live: 'https://api.alpaca.markets'
}

/** Reach Alpaca either browser-direct (flag on) or via the Nitro proxy (default).
 *  Both modes resolve to the SAME Alpaca JSON, so every caller stays unchanged. */
async function alpacaFetch(
  auth: { apiKey: string; apiSecret?: string; environment: 'practice' | 'live' },
  opts: {
    service: 'data' | 'trading'
    method?: 'GET' | 'POST' | 'DELETE'
    path: string
    query?: Record<string, string | number>
    body?: unknown
  }
): Promise<unknown> {
  const method = opts.method ?? 'GET'
  if (connectionDirectEnabled('alpaca')) {
    const base = opts.service === 'data' ? ALPACA_DATA_BASE : ALPACA_TRADING_BASE[auth.environment]
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(opts.query ?? {})) qs.set(k, String(v))
    const url = `${base}${opts.path}${qs.toString() ? `?${qs}` : ''}`
    const headers: Record<string, string> = {
      'APCA-API-KEY-ID': auth.apiKey,
      'APCA-API-SECRET-KEY': auth.apiSecret ?? '',
      Accept: 'application/json'
    }
    // Content-Type is only allowed on the trading host's preflight; attach it
    // solely when we actually send a body (writes never target the data host).
    if (method !== 'GET') headers['Content-Type'] = 'application/json'
    return $fetch<unknown>(url, {
      method,
      headers,
      body: method === 'GET' ? undefined : (opts.body ?? {})
    })
  }
  // Default: forward through the stateless Nitro proxy (it adds the headers).
  return $fetch<unknown>('/api/connections/alpaca', {
    method: 'POST',
    body: {
      apiKey: auth.apiKey,
      apiSecret: auth.apiSecret,
      environment: auth.environment,
      service: opts.service,
      method,
      path: opts.path,
      query: opts.query,
      body: opts.body
    }
  })
}

/** A connection's Alpaca auth (key id + secret; env normalized to practice/live). */
function alpacaAuth(conn: ProviderConnection): { apiKey: string; apiSecret?: string; environment: 'practice' | 'live' } {
  return {
    apiKey: conn.apiKey,
    apiSecret: conn.meta?.apiSecret,
    environment: conn.meta?.environment === 'live' ? 'live' : 'practice'
  }
}

/** Read from Alpaca (`service` picks data vs trading host). */
async function alpacaProxy(
  conn: ProviderConnection,
  service: 'data' | 'trading',
  path: string,
  query: Record<string, string | number>
): Promise<unknown> {
  return alpacaFetch(alpacaAuth(conn), { service, path, query })
}

/** Write (POST/DELETE) to the Alpaca Trading API — orders, close. */
async function alpacaWrite(
  conn: ProviderConnection,
  method: 'POST' | 'DELETE',
  path: string,
  reqBody?: unknown
): Promise<Record<string, unknown>> {
  return alpacaFetch(alpacaAuth(conn), { service: 'trading', method, path, body: reqBody }) as Promise<
    Record<string, unknown>
  >
}

/** Fetch `limit` bars for the symbol — stocks and crypto use different routes. */
async function alpacaBars(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const timeframe = alpacaTimeframe(params.interval)
  const symbol = alpacaSymbol(params.symbol)
  if (isCryptoSymbol(symbol)) {
    const res = (await alpacaProxy(conn, 'data', '/v1beta3/crypto/us/bars', {
      symbols: symbol,
      timeframe,
      limit
    })) as { bars?: Record<string, AlpacaBar[]> }
    return mapAlpacaBars(res.bars?.[symbol] ?? [])
  }
  // Free plans get IEX data; SIP needs a paid subscription, so default to iex.
  const res = (await alpacaProxy(conn, 'data', `/v2/stocks/${encodeURIComponent(symbol)}/bars`, {
    timeframe,
    limit,
    feed: 'iex'
  })) as { bars?: AlpacaBar[] }
  return mapAlpacaBars(res.bars ?? [])
}

interface AlpacaOrder {
  id?: string
  symbol?: string
  qty?: string
  filled_qty?: string
  filled_avg_price?: string
  side?: string
  status?: string
}

function mapAlpacaStatus(s?: string): OrderResult['status'] {
  switch (s) {
    case 'filled':
      return 'filled'
    case 'canceled':
    case 'expired':
      return 'cancelled'
    case 'rejected':
      return 'rejected'
    default:
      return 'pending' // new / accepted / pending_new / partially_filled / …
  }
}

function mapAlpacaOrderResult(res: Record<string, unknown>): OrderResult {
  const o = res as AlpacaOrder
  const qty = numOr(o.filled_qty || o.qty, 0)
  return {
    provider: 'alpaca',
    status: mapAlpacaStatus(o.status),
    orderId: o.id,
    instrument: String(o.symbol ?? ''),
    units: o.side === 'sell' ? -qty : qty,
    price: num(o.filled_avg_price)
  }
}

export const alpaca: MarketProvider = {
  id: 'alpaca',
  name: 'Alpaca',
  description: 'US equities and crypto candles, account and trading via the Alpaca API.',
  spec: {
    symbolFormat: 'plain ticker for equities, BASE/QUOTE for crypto',
    symbolExamples: ['AAPL', 'SPY', 'BTC/USD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  requiresKey: true,
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Paper trading' },
    { value: 'live', label: 'Live trading' }
  ],
  multiAccount: false,
  fields: [],
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const conn: ProviderConnection = { providerId: 'alpaca', apiKey, meta }
    // GET /v2/account doubles as the key+secret check and gives us the account
    // number/currency to show. One Alpaca key reaches exactly one account.
    let acct: { id?: string; account_number?: string; currency?: string }
    try {
      acct = (await alpacaProxy(conn, 'trading', '/v2/account', {})) as typeof acct
    } catch {
      throw new Error('Invalid Alpaca API key or secret')
    }
    const id = acct.account_number || acct.id
    if (!id) throw new Error('Could not read an Alpaca account for this key')
    return { environment, accounts: [{ id, label: acct.account_number || id, currency: acct.currency }] }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Alpaca to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return alpacaBars(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Alpaca to read account data')
    const res = (await alpacaProxy(conn, 'trading', '/v2/account', {})) as Record<string, string>
    const equity = numOr(res.equity, 0)
    // Alpaca exposes no aggregate unrealized P/L; the equity delta vs the prior
    // close is the closest single figure dashboards use for "today's P/L".
    return {
      provider: 'alpaca',
      accountId: String(res.account_number ?? res.id ?? ''),
      currency: String(res.currency ?? 'USD'),
      balance: numOr(res.cash, 0),
      nav: equity,
      unrealizedPL: equity - numOr(res.last_equity, equity),
      realizedPL: 0,
      marginUsed: numOr(res.maintenance_margin ?? res.initial_margin, 0),
      marginAvailable: numOr(res.buying_power, 0),
      openPositionCount: 0,
      openTradeCount: 0
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Alpaca to read positions')
    const res = (await alpacaProxy(conn, 'trading', '/v2/positions', {})) as {
      symbol: string
      qty?: string
      side?: string
      avg_entry_price?: string
      unrealized_pl?: string
    }[]
    return (Array.isArray(res) ? res : []).map((p) => {
      const units = numOr(p.qty, 0) // signed: negative for shorts
      const side: Position['side'] = p.side === 'short' || units < 0 ? 'short' : units > 0 ? 'long' : 'flat'
      return {
        provider: 'alpaca',
        symbol: p.symbol,
        units,
        side,
        averagePrice: numOr(p.avg_entry_price, 0),
        unrealizedPL: numOr(p.unrealized_pl, 0),
        realizedPL: 0,
        marginUsed: 0
      }
    })
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Alpaca to trade')
    if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
    const isLimit = params.type === 'limit'
    if (isLimit && !params.price) throw new Error('Limit orders require a price')
    const symbol = alpacaSymbol(params.symbol)
    const order: Record<string, unknown> = {
      symbol,
      qty: String(Math.abs(params.units)),
      side: params.units > 0 ? 'buy' : 'sell',
      type: isLimit ? 'limit' : 'market',
      time_in_force: params.tif?.toLowerCase() || (isCryptoSymbol(symbol) ? 'gtc' : 'day')
    }
    if (isLimit) order.limit_price = String(params.price)
    // Protective exits ride as bracket/OTO legs — equities only (crypto rejects them).
    if (!isCryptoSymbol(symbol) && (params.takeProfit || params.stopLoss)) {
      if (params.takeProfit) order.take_profit = { limit_price: String(params.takeProfit) }
      if (params.stopLoss) order.stop_loss = { stop_price: String(params.stopLoss) }
      order.order_class = params.takeProfit && params.stopLoss ? 'bracket' : 'oto'
    }
    const res = await alpacaWrite(conn, 'POST', '/v2/orders', order)
    return mapAlpacaOrderResult(res)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Alpaca to trade')
    // DELETE /v2/positions/{symbol} liquidates the whole position and returns the
    // closing order. A position is one-sided, so params.side needs no handling.
    const symbol = alpacaSymbol(params.symbol)
    const res = await alpacaWrite(conn, 'DELETE', `/v2/positions/${encodeURIComponent(symbol)}`)
    return mapAlpacaOrderResult(res)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Alpaca to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await alpacaBars(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: alpacaPollMs(params.interval),
      onError
    })
  }
}
