// TradeStation — US equities, options and listed futures, data + trading via the
// v3 API.
//
// TradeStation authenticates with OAuth2. A connection holds three secrets: the
// API key (OAuth client id), the API secret (client secret) and a long-lived
// refresh token (minted once via the authorization-code flow with the
// `offline_access` scope). The refresh token is exchanged for a short-lived
// (20-minute) access token on every call — which we do SERVER-SIDE via the Nitro
// proxy at /api/connections/tradestation so the long-lived secret + refresh token
// are never held in the browser to mint tokens. That is exactly Deribit's posture
// (OAuth secret exchanged for a bearer token), so TradeStation is proxy-only too
// even though its REST API is CORS-friendly (see DIRECT_BLOCKED_VENUES).
//
// The pure symbol/interval/order mappers below are browser-safe and unit-tested;
// anything that needs the network or a token lives behind the proxy.

import type { AccountSummary, Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Pure mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** Canonical TradeStation symbol — uppercased + trimmed. TradeStation symbols are
 *  plain tickers (`MSFT`), futures roots (`@ES`) or option strings
 *  (`MSFT 240119C400`), so we only normalize case/whitespace and keep them whole. */
export function tradestationSymbol(symbol: string): string {
  return (symbol || 'MSFT').trim().toUpperCase()
}

/** TradeStation bars are addressed by a numeric `interval` plus a `unit`. */
export interface TradeStationBarUnit {
  interval: string
  unit: 'Minute' | 'Daily' | 'Weekly' | 'Monthly'
}

/** Common interval string -> TradeStation { interval, unit }. Daily/Weekly/Monthly
 *  always carry interval 1 (the API requires it). Unmapped -> 1h (60 Minute). */
const BAR_UNIT_MAP: Record<string, TradeStationBarUnit> = {
  '1m': { interval: '1', unit: 'Minute' },
  '5m': { interval: '5', unit: 'Minute' },
  '15m': { interval: '15', unit: 'Minute' },
  '30m': { interval: '30', unit: 'Minute' },
  '1h': { interval: '60', unit: 'Minute' },
  '2h': { interval: '120', unit: 'Minute' },
  '4h': { interval: '240', unit: 'Minute' },
  '1d': { interval: '1', unit: 'Daily' },
  '1w': { interval: '1', unit: 'Weekly' },
  '1M': { interval: '1', unit: 'Monthly' }
}

export function tradestationBarUnit(interval?: string): TradeStationBarUnit {
  return BAR_UNIT_MAP[(interval || '1h').trim()] ?? { interval: '60', unit: 'Minute' }
}

/** Rough poll cadence (ms) for live candles, by interval. Intraday polls faster. */
export function tradestationPollMs(interval?: string): number {
  const { interval: n, unit } = tradestationBarUnit(interval)
  if (unit !== 'Minute') return 30_000
  const mins = Number(n) || 60
  if (mins <= 1) return 3000
  if (mins <= 15) return 10_000
  return 20_000
}

/** One bar from GET /v3/marketdata/barcharts/{symbol}. OHLC come as strings. */
interface TradeStationBar {
  TimeStamp?: string
  Open?: string | number
  High?: string | number
  Low?: string | number
  Close?: string | number
  TotalVolume?: string | number
}

/** Map TradeStation bars (ISO `TimeStamp` -> unix seconds) to ascending Candles,
 *  dropping any row with a non-finite field. */
export function mapTradeStationBars(bars: TradeStationBar[] | undefined): Candle[] {
  return (bars ?? [])
    .map((b) =>
      toCandle({
        time: b.TimeStamp ? Math.floor(Date.parse(b.TimeStamp) / 1000) : Number.NaN,
        open: b.Open,
        high: b.High,
        low: b.Low,
        close: b.Close,
        volume: b.TotalVolume
      })
    )
    .filter((c): c is Candle => c !== null)
}

/** TradeStation TimeInForce durations we accept (mapped from the widget's tif). */
const TIF_MAP: Record<string, string> = {
  DAY: 'DAY',
  GTC: 'GTC',
  GTD: 'GTD',
  IOC: 'IOC',
  FOK: 'FOK',
  OPG: 'OPG',
  CLO: 'CLO'
}

/** Futures symbols are @-prefixed roots (`@ES`) — see `spec.symbolFormat`. The
 *  distinction matters for TradeAction: futures accept only BUY/SELL, while
 *  equities have the separate SELLSHORT/BUYTOCOVER pair. */
export function tradestationIsFutures(symbol: string): boolean {
  return tradestationSymbol(symbol).startsWith('@')
}

/**
 * Resolve the TradeStation `TradeAction` for a signed order.
 *
 * THE BUG THIS REPLACES. This was `units > 0 ? 'BUY' : 'SELL'`, so a negative
 * order on an equity ALWAYS submitted SELL — and on TradeStation, SELL can only
 * dispose of shares you already hold. Opening a short requires SELLSHORT, so
 * `ctx.data.order({ symbol: 'AAPL', units: -10 })` on a flat account could never
 * open a short: TradeStation rejected it. (`closePosition` was already correct,
 * using BUYTOCOVER — only the OPEN path was broken.)
 *
 * `existingLongUnits` is the long quantity currently held; a SELL may only
 * reduce that, and anything beyond it has to be a SELLSHORT.
 */
export function tradestationTradeAction(units: number, symbol: string, existingLongUnits = 0): string {
  if (units > 0) return 'BUY'
  // Futures have no short-specific action — SELL both opens and closes.
  if (tradestationIsFutures(symbol)) return 'SELL'
  return existingLongUnits >= Math.abs(units) ? 'SELL' : 'SELLSHORT'
}

/** Build a TradeStation order-execution request from the widget's OrderParams.
 *  `Quantity` is the absolute size (a string); direction rides in `TradeAction`,
 *  resolved by `tradestationTradeAction` (pass `existingLongUnits` so a sell
 *  that isn't covered by a held long becomes SELLSHORT rather than a rejected
 *  SELL). Throws on zero units or a priceless limit. */
export function tradestationOrderRequest(
  params: OrderParams,
  accountId: string,
  existingLongUnits = 0
): Record<string, unknown> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const order: Record<string, unknown> = {
    AccountID: accountId,
    Symbol: tradestationSymbol(params.symbol),
    Quantity: String(Math.abs(Math.trunc(params.units))),
    OrderType: isLimit ? 'Limit' : 'Market',
    TradeAction: tradestationTradeAction(params.units, params.symbol, existingLongUnits),
    TimeInForce: { Duration: TIF_MAP[(params.tif || (isLimit ? 'GTC' : 'DAY')).toUpperCase()] ?? (isLimit ? 'GTC' : 'DAY') },
    Route: 'Intelligent'
  }
  if (isLimit) order.LimitPrice = String(params.price)
  return order
}

/** The order-execution response shape (success carries Orders[]; a rejection
 *  carries an Error/Message on the order or a top-level Errors[]). */
export interface TradeStationOrderResponse {
  Orders?: { OrderID?: string; Message?: string; Error?: string }[]
  Errors?: { Message?: string; Error?: string }[]
}

/** Map an order-execution response to the normalized OrderResult. An OrderID with
 *  no error => accepted (pending — TradeStation fills asynchronously); otherwise
 *  rejected with the venue's message. `units` is the signed quantity submitted. */
export function mapTradeStationOrder(res: TradeStationOrderResponse, symbol: string, units: number): OrderResult {
  const o = res.Orders?.[0]
  if (o?.OrderID && !o.Error) {
    return { provider: 'tradestation', status: 'pending', orderId: o.OrderID, instrument: symbol, units }
  }
  const reason = res.Errors?.[0]?.Message || o?.Message || o?.Error || 'Order rejected'
  return { provider: 'tradestation', status: 'rejected', instrument: symbol, units, reason }
}

// ---------------------------------------------------------------------------
// Transport — everything goes through the Nitro proxy (it mints the token).
// ---------------------------------------------------------------------------

/** A connection's TradeStation auth (env normalized to practice/live upstream). */
function tradestationAuth(conn: ProviderConnection): {
  apiKey: string
  secret?: string
  refreshToken?: string
  environment: 'practice' | 'live'
} {
  return {
    apiKey: conn.apiKey,
    secret: conn.meta?.secret,
    refreshToken: conn.meta?.refreshToken,
    environment: conn.meta?.environment === 'live' ? 'live' : 'practice'
  }
}

/** Call the TradeStation v3 API through the proxy (which exchanges the refresh
 *  token for a bearer token, then forwards the request). */
async function tradestationFetch(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  const auth = tradestationAuth(conn)
  return $fetch<unknown>('/api/connections/tradestation', {
    method: 'POST',
    body: {
      apiKey: auth.apiKey,
      secret: auth.secret,
      refreshToken: auth.refreshToken,
      environment: auth.environment,
      path: opts.path,
      query: opts.query,
      method: opts.method ?? 'GET',
      body: opts.body
    }
  })
}

/** The selected account id for a connection, or throw a clear reconnect hint. */
function tradestationAccountId(conn: ProviderConnection): string {
  const id = conn.meta?.accountId
  if (!id) throw new Error('TradeStation account not resolved — reconnect the provider')
  return id
}

async function tradestationBars(conn: ProviderConnection, params: DataParams, barsback: number): Promise<Candle[]> {
  const { interval, unit } = tradestationBarUnit(params.interval)
  const symbol = tradestationSymbol(params.symbol)
  const res = (await tradestationFetch(conn, {
    path: `/v3/marketdata/barcharts/${encodeURIComponent(symbol)}`,
    query: { interval, unit, barsback }
  })) as { Bars?: TradeStationBar[] }
  return mapTradeStationBars(res.Bars)
}

interface TradeStationAccount {
  AccountID?: string
  AccountType?: string
  Currency?: string
}

interface TradeStationBalance {
  AccountID?: string
  CashBalance?: string | number
  Equity?: string | number
  MarketValue?: string | number
  BuyingPower?: string | number
  BalanceDetail?: {
    UnrealizedProfitLoss?: string | number
    RealizedProfitLoss?: string | number
    MarginRequirement?: string | number
  }
}

interface TradeStationPosition {
  Symbol?: string
  Quantity?: string | number
  LongShort?: 'Long' | 'Short'
  AveragePrice?: string | number
  MarketValue?: string | number
  UnrealizedProfitLoss?: string | number
  TodaysProfitLoss?: string | number
  InitialRequirement?: string | number
}

export const tradestation: MarketProvider = {
  id: 'tradestation',
  name: 'TradeStation',
  description:
    'US equities, options and listed futures — charts, balances, positions and order routing via the TradeStation v3 API, with a full simulated (paper) environment.',
  spec: {
    symbolFormat: 'plain tickers (equities), @-prefixed roots (futures), option strings; uppercased',
    symbolExamples: ['MSFT', 'AAPL', '@ES'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Simulator (paper)' },
    { value: 'live', label: 'Live' }
  ],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const secret = meta.secret || ''
    const refreshToken = meta.refreshToken || ''
    if (!apiKey || !secret || !refreshToken) {
      throw new Error('TradeStation API key, API secret and refresh token are required')
    }
    // GET /v3/brokerage/accounts lists every account the credential reaches and
    // doubles as the credential check (the proxy mints a token first; bad
    // credentials fail there).
    let res: { Accounts?: TradeStationAccount[] }
    try {
      res = (await tradestationFetch(
        { providerId: 'tradestation', apiKey, meta: { secret, refreshToken, environment } },
        { path: '/v3/brokerage/accounts' }
      )) as { Accounts?: TradeStationAccount[] }
    } catch (e) {
      const msg = (e as { data?: { message?: string }; statusMessage?: string }).statusMessage
      throw new Error(msg || 'Invalid TradeStation credentials')
    }
    const accounts: ConnectionAccount[] = (res.Accounts ?? [])
      .filter((a) => a.AccountID)
      .map((a) => ({
        id: String(a.AccountID),
        label: a.AccountType ? `${a.AccountID} (${a.AccountType})` : String(a.AccountID),
        currency: a.Currency
      }))
    if (!accounts.length) throw new Error('No TradeStation accounts found for these credentials')
    return { environment, accounts }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect TradeStation to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 57_600)
    return tradestationBars(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect TradeStation to read account data')
    const accountId = tradestationAccountId(conn)
    const res = (await tradestationFetch(conn, { path: `/v3/brokerage/accounts/${accountId}/balances` })) as {
      Balances?: TradeStationBalance[]
    }
    const b = res.Balances?.[0] ?? {}
    const d = b.BalanceDetail ?? {}
    return {
      provider: 'tradestation',
      accountId: String(b.AccountID ?? accountId),
      currency: conn.meta?.currency || 'USD',
      balance: numOr(b.CashBalance, 0),
      nav: numOr(b.Equity, 0),
      unrealizedPL: numOr(d.UnrealizedProfitLoss, 0),
      realizedPL: numOr(d.RealizedProfitLoss, 0),
      marginUsed: numOr(d.MarginRequirement, 0),
      marginAvailable: numOr(b.BuyingPower, 0),
      openPositionCount: 0,
      openTradeCount: 0
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect TradeStation to read positions')
    const accountId = tradestationAccountId(conn)
    const res = (await tradestationFetch(conn, { path: `/v3/brokerage/accounts/${accountId}/positions` })) as {
      Positions?: TradeStationPosition[]
    }
    return (res.Positions ?? []).map((p) => {
      const mag = Math.abs(numOr(p.Quantity, 0))
      const side: Position['side'] = p.LongShort === 'Short' ? 'short' : mag === 0 ? 'flat' : 'long'
      return {
        provider: 'tradestation',
        symbol: String(p.Symbol ?? ''),
        units: side === 'short' ? -mag : mag,
        side,
        averagePrice: numOr(p.AveragePrice, 0),
        unrealizedPL: numOr(p.UnrealizedProfitLoss, 0),
        realizedPL: numOr(p.TodaysProfitLoss, 0),
        marginUsed: numOr(p.InitialRequirement, 0)
      }
    })
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect TradeStation to trade')
    const accountId = tradestationAccountId(conn)
    // A negative EQUITY order is SELL only insofar as it disposes of a long we
    // actually hold; beyond that it is a SELLSHORT (see tradestationTradeAction).
    // Only that case needs the position read — buys and futures never do.
    let existingLongUnits = 0
    if (params.units < 0 && !tradestationIsFutures(params.symbol)) {
      const symbol = tradestationSymbol(params.symbol)
      const positions = await this.fetchPositions!(conn)
      const long = positions.find((p) => p.symbol === symbol && p.units > 0)
      existingLongUnits = long ? long.units : 0
    }
    const order = tradestationOrderRequest(params, accountId, existingLongUnits)
    const res = (await tradestationFetch(conn, {
      method: 'POST',
      path: '/v3/orderexecution/orders',
      body: order
    })) as TradeStationOrderResponse
    return mapTradeStationOrder(res, tradestationSymbol(params.symbol), Math.trunc(params.units))
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect TradeStation to trade')
    const accountId = tradestationAccountId(conn)
    const symbol = tradestationSymbol(params.symbol)
    // TradeStation has no flatten endpoint — close by routing the opposing order
    // for the held quantity. Look up the live position so we know the size + side
    // (SELL to close a long, BUYTOCOVER to close a short).
    const positions = await this.fetchPositions!(conn)
    const pos = positions.find((p) => p.symbol === symbol && (!params.side || p.side === params.side))
    if (!pos || pos.units === 0) {
      return { provider: 'tradestation', status: 'unknown', instrument: symbol, units: 0, reason: 'No open position to close' }
    }
    const qty = Math.abs(pos.units)
    const order: Record<string, unknown> = {
      AccountID: accountId,
      Symbol: symbol,
      Quantity: String(qty),
      OrderType: 'Market',
      TradeAction: pos.side === 'short' ? 'BUYTOCOVER' : 'SELL',
      TimeInForce: { Duration: 'DAY' },
      Route: 'Intelligent'
    }
    const res = (await tradestationFetch(conn, {
      method: 'POST',
      path: '/v3/orderexecution/orders',
      body: order
    })) as TradeStationOrderResponse
    // Signed by the closing direction: selling a long is negative, covering a short positive.
    return mapTradeStationOrder(res, symbol, pos.side === 'short' ? qty : -qty)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect TradeStation to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await tradestationBars(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: tradestationPollMs(params.interval),
      onError
    })
  }
}
