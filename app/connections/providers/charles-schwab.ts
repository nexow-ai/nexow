// Charles Schwab — US equities/ETFs via the Schwab Trader API
// (developer.schwab.com): price history, account balances, positions and
// equity order routing.
//
// Schwab authenticates with OAuth2 on famously short leases: access tokens
// live 30 MINUTES and refresh tokens live 7 DAYS. A connection holds three
// secrets — the app key (OAuth client id), the app secret, and a refresh token
// the user mints once by running their app's LMS callback flow on
// developer.schwab.com. The refresh token is exchanged for an access token on
// demand — SERVER-SIDE via the Nitro proxy at /api/connections/charles-schwab
// (with a ~25-minute token cache), exactly TradeStation's posture, so the
// long-lived secrets are never held in the browser to mint tokens. Proxy-only
// (see DIRECT_BLOCKED_VENUES recommendation).
//
// Schwab addresses accounts two ways: the plain account NUMBER (display only)
// and an opaque HASH that every /trader/v1 path requires. validate() resolves
// both and stores the hash as the account id, keeping the number in the label.
//
// The trading surface is the honest subset: market + limit EQUITY orders
// (BUY/SELL; closePosition routes SELL or BUY_TO_COVER from the live
// position). Options, shorts-on-open and multi-leg strategies are out of scope.

import type { AccountSummary, Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Pure mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** Canonical Schwab symbol — plain US tickers, uppercased + trimmed. */
export function schwabSymbol(symbol: string): string {
  return (symbol || 'AAPL').trim().toUpperCase()
}

/** The pricehistory addressing tuple: periodType/period select the window,
 *  frequencyType/frequency the bar size. Only certain combinations are legal. */
export interface SchwabHistoryQuery {
  periodType: 'day' | 'year'
  period: number
  frequencyType: 'minute' | 'daily' | 'weekly' | 'monthly'
  frequency: number
}

/** Intraday intervals ride periodType=day (max 10 days); the bars-per-day count
 *  (~6.5h regular session) sizes the window needed to honour `limit`. */
const MINUTE_MAP: Record<string, { frequency: number; barsPerDay: number }> = {
  '1m': { frequency: 1, barsPerDay: 390 },
  '5m': { frequency: 5, barsPerDay: 78 },
  '15m': { frequency: 15, barsPerDay: 26 },
  '30m': { frequency: 30, barsPerDay: 13 }
}

/** Day-and-up intervals ride periodType=year; Schwab only accepts these period values. */
const YEAR_PERIODS = [1, 2, 3, 5, 10, 15, 20]
const DAILY_MAP: Record<string, { frequencyType: 'daily' | 'weekly' | 'monthly'; barsPerYear: number }> = {
  '1d': { frequencyType: 'daily', barsPerYear: 252 },
  '1w': { frequencyType: 'weekly', barsPerYear: 52 },
  '1M': { frequencyType: 'monthly', barsPerYear: 12 }
}

/** Map a common interval + wanted candle count to a legal pricehistory query,
 *  sizing the window to cover `limit` bars (the caller slices the tail).
 *  Unmapped intervals fall back to daily bars. */
export function schwabHistoryQuery(interval: string | undefined, limit: number): SchwabHistoryQuery {
  const key = (interval || '1d').trim()
  const minute = MINUTE_MAP[key]
  if (minute) {
    const days = Math.min(Math.max(Math.ceil(limit / minute.barsPerDay), 1), 10)
    return { periodType: 'day', period: days, frequencyType: 'minute', frequency: minute.frequency }
  }
  const daily = DAILY_MAP[key] ?? DAILY_MAP['1d']!
  const needed = Math.max(Math.ceil(limit / daily.barsPerYear), 1)
  const period = YEAR_PERIODS.find((y) => y >= needed) ?? 20
  return { periodType: 'year', period, frequencyType: daily.frequencyType, frequency: 1 }
}

/** Rough poll cadence (ms) for live candles, by interval. Conservative — Schwab
 *  rate-limits per app (120 req/min shared across all users of the app key). */
export function schwabPollMs(interval?: string): number {
  const key = (interval || '1d').trim()
  if (key === '1m') return 5000
  if (MINUTE_MAP[key]) return 15_000
  return 30_000
}

/** One bar from GET /marketdata/v1/pricehistory (datetime is epoch ms). */
interface SchwabCandle {
  datetime?: number
  open?: number | string
  high?: number | string
  low?: number | string
  close?: number | string
  volume?: number | string
}

/** Map pricehistory candles (epoch-ms datetime → unix seconds), dropping any
 *  row with a non-finite field. */
export function mapSchwabCandles(candles: SchwabCandle[] | undefined): Candle[] {
  return (candles ?? [])
    .map((c) =>
      toCandle({
        time: c.datetime !== undefined ? Math.floor(c.datetime / 1000) : Number.NaN,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume
      })
    )
    .filter((c): c is Candle => c !== null)
}

/** Build a Schwab equity order (the honest subset: single-leg market/limit,
 *  BUY for positive units / SELL for negative — closePosition handles
 *  BUY_TO_COVER). Throws on zero units or a priceless limit. */
export function schwabOrderBody(params: OrderParams, instruction?: 'BUY' | 'SELL' | 'BUY_TO_COVER' | 'SELL_SHORT'): Record<string, unknown> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const body: Record<string, unknown> = {
    orderType: isLimit ? 'LIMIT' : 'MARKET',
    session: 'NORMAL',
    duration: (params.tif || (isLimit ? 'GTC' : 'DAY')).toUpperCase() === 'GTC' ? 'GOOD_TILL_CANCEL' : 'DAY',
    orderStrategyType: 'SINGLE',
    orderLegCollection: [
      {
        instruction: instruction ?? (params.units > 0 ? 'BUY' : 'SELL'),
        quantity: Math.abs(Math.trunc(params.units)),
        instrument: { symbol: schwabSymbol(params.symbol), assetType: 'EQUITY' }
      }
    ]
  }
  if (isLimit) body.price = String(params.price)
  return body
}

/** A successful order POST answers 201 + empty body + `Location:
 *  .../accounts/{hash}/orders/{orderId}` — the proxy surfaces that header as
 *  `{ location }`; the order id is its last path segment. */
export function schwabOrderIdFromLocation(location: string | undefined): string | undefined {
  if (!location) return undefined
  const tail = location.split('?')[0]!.split('/').filter(Boolean).at(-1)
  return tail || undefined
}

/** Map the proxy's order response ({ location? }) to the normalized OrderResult.
 *  Schwab accepts orders asynchronously, so an id means pending, never filled. */
export function mapSchwabOrder(res: { location?: string } | undefined, symbol: string, units: number): OrderResult {
  const orderId = schwabOrderIdFromLocation(res?.location)
  return { provider: 'charles_schwab', status: orderId ? 'pending' : 'unknown', orderId, instrument: symbol, units }
}

/** One position from GET /trader/v1/accounts/{hash}?fields=positions. */
export interface SchwabRawPosition {
  shortQuantity?: number | string
  longQuantity?: number | string
  averagePrice?: number | string
  marketValue?: number | string
  longOpenProfitLoss?: number | string
  shortOpenProfitLoss?: number | string
  currentDayProfitLoss?: number | string
  maintenanceRequirement?: number | string
  instrument?: { symbol?: string; assetType?: string }
}

/** Map a Schwab position to the normalized Position. Net units = long − short;
 *  unrealized P/L prefers Schwab's own open-P/L fields, falling back to
 *  marketValue − cost when they're absent. Realized P/L is not exposed per
 *  position, so it stays 0 (honest) rather than borrowing the day-P/L. */
export function mapSchwabPosition(p: SchwabRawPosition): Position {
  const units = numOr(p.longQuantity, 0) - numOr(p.shortQuantity, 0)
  const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
  const averagePrice = numOr(p.averagePrice, 0)
  const openPL = num(p.longOpenProfitLoss) ?? num(p.shortOpenProfitLoss)
  const mv = num(p.marketValue)
  const unrealizedPL = openPL ?? (mv !== undefined ? mv - averagePrice * units : 0)
  return {
    provider: 'charles_schwab',
    symbol: String(p.instrument?.symbol ?? ''),
    units,
    side,
    averagePrice,
    unrealizedPL,
    realizedPL: 0,
    marginUsed: numOr(p.maintenanceRequirement, 0)
  }
}

// ---------------------------------------------------------------------------
// Transport — everything goes through the Nitro proxy (it mints the token).
// ---------------------------------------------------------------------------

async function schwabFetch(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  return $fetch<unknown>('/api/connections/charles-schwab', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      secret: conn.meta?.secret,
      refreshToken: conn.meta?.refreshToken,
      path: opts.path,
      query: opts.query,
      method: opts.method ?? 'GET',
      body: opts.body
    }
  })
}

/** The selected account HASH for a connection, or throw a clear reconnect hint. */
function schwabAccountHash(conn: ProviderConnection): string {
  const id = conn.meta?.accountId
  if (!id) throw new Error('Schwab account not resolved — reconnect the provider')
  return id
}

interface SchwabSecuritiesAccount {
  accountNumber?: string
  type?: string
  positions?: SchwabRawPosition[]
  currentBalances?: Record<string, number | string>
}

/** GET the selected account (with positions) and unwrap the envelope. */
async function schwabAccount(conn: ProviderConnection): Promise<SchwabSecuritiesAccount> {
  const res = (await schwabFetch(conn, {
    path: `/trader/v1/accounts/${encodeURIComponent(schwabAccountHash(conn))}`,
    query: { fields: 'positions' }
  })) as { securitiesAccount?: SchwabSecuritiesAccount }
  return res?.securitiesAccount ?? (res as SchwabSecuritiesAccount)
}

async function schwabBars(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const q = schwabHistoryQuery(params.interval, limit)
  const res = (await schwabFetch(conn, {
    path: '/marketdata/v1/pricehistory',
    query: {
      symbol: schwabSymbol(params.symbol),
      periodType: q.periodType,
      period: q.period,
      frequencyType: q.frequencyType,
      frequency: q.frequency,
      needExtendedHoursData: 'false'
    }
  })) as { candles?: SchwabCandle[] }
  return mapSchwabCandles(res.candles).slice(-limit)
}

export const charlesSchwab: MarketProvider = {
  id: 'charles_schwab',
  name: 'Charles Schwab',
  description:
    'US equities and ETFs — price history, balances, positions and equity order routing via the Schwab Trader API (live accounts only; Schwab has no paper environment).',
  spec: {
    symbolFormat: 'plain US tickers, uppercased',
    symbolExamples: ['AAPL', 'MSFT', 'SPY'],
    intervals: ['1m', '5m', '15m', '30m', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const secret = meta.secret || ''
    const refreshToken = meta.refreshToken || ''
    if (!apiKey || !secret || !refreshToken) {
      throw new Error('Schwab app key, app secret and refresh token are required')
    }
    const conn: ProviderConnection = { providerId: 'charles_schwab', apiKey, meta: { secret, refreshToken } }
    // /accountNumbers resolves number→hash for every account the credential
    // reaches (and doubles as the credential check — the proxy mints a token
    // first, so an expired 7-day refresh token fails there with its own hint).
    let numbers: { accountNumber?: string; hashValue?: string }[]
    try {
      numbers = (await schwabFetch(conn, { path: '/trader/v1/accounts/accountNumbers' })) as {
        accountNumber?: string
        hashValue?: string
      }[]
    } catch (e) {
      const msg = (e as { data?: { message?: string }; statusMessage?: string }).statusMessage
      throw new Error(msg || 'Invalid Schwab credentials')
    }
    // Best-effort enrichment: account type (MARGIN/CASH) from /accounts.
    const typeByNumber = new Map<string, string>()
    try {
      const accounts = (await schwabFetch(conn, { path: '/trader/v1/accounts' })) as {
        securitiesAccount?: { accountNumber?: string; type?: string }
      }[]
      for (const a of accounts ?? []) {
        if (a.securitiesAccount?.accountNumber) {
          typeByNumber.set(String(a.securitiesAccount.accountNumber), String(a.securitiesAccount.type ?? ''))
        }
      }
    } catch {
      // labels fall back to the bare account number
    }
    const accounts: ConnectionAccount[] = (numbers ?? [])
      .filter((n) => n.hashValue && n.accountNumber)
      .map((n) => {
        const type = typeByNumber.get(String(n.accountNumber))
        return {
          id: String(n.hashValue),
          label: type ? `${n.accountNumber} (${type})` : String(n.accountNumber),
          currency: 'USD'
        }
      })
    if (!accounts.length) throw new Error('No Schwab accounts found for these credentials')
    return { accounts }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Charles Schwab to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 3900)
    return schwabBars(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Charles Schwab to read account data')
    const sa = await schwabAccount(conn)
    const b = sa.currentBalances ?? {}
    const positions = (sa.positions ?? []).map(mapSchwabPosition)
    return {
      provider: 'charles_schwab',
      accountId: String(sa.accountNumber ?? conn.meta?.accountId ?? ''),
      currency: 'USD',
      balance: numOr(b.cashBalance, 0),
      nav: numOr(b.liquidationValue, numOr(b.equity, 0)),
      unrealizedPL: positions.reduce((sum, p) => sum + p.unrealizedPL, 0),
      realizedPL: 0,
      marginUsed: numOr(b.maintenanceRequirement, numOr(b.marginBalance, 0)),
      // Margin accounts report buyingPower; cash accounts cashAvailableForTrading.
      marginAvailable: numOr(b.buyingPower, numOr(b.cashAvailableForTrading, numOr(b.availableFunds, 0))),
      openPositionCount: positions.filter((p) => p.units !== 0).length,
      openTradeCount: positions.filter((p) => p.units !== 0).length
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Charles Schwab to read positions')
    const sa = await schwabAccount(conn)
    return (sa.positions ?? []).map(mapSchwabPosition)
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Charles Schwab to trade')
    const hash = schwabAccountHash(conn)
    const res = (await schwabFetch(conn, {
      method: 'POST',
      path: `/trader/v1/accounts/${encodeURIComponent(hash)}/orders`,
      body: schwabOrderBody(params)
    })) as { location?: string }
    return mapSchwabOrder(res, schwabSymbol(params.symbol), Math.trunc(params.units))
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Charles Schwab to trade')
    const hash = schwabAccountHash(conn)
    const symbol = schwabSymbol(params.symbol)
    // Schwab has no flatten endpoint — close by routing the opposing market
    // order for the held quantity (SELL a long, BUY_TO_COVER a short).
    const positions = await this.fetchPositions!(conn)
    const pos = positions.find((p) => p.symbol === symbol && (!params.side || p.side === params.side))
    if (!pos || pos.units === 0) {
      return { provider: 'charles_schwab', status: 'unknown', instrument: symbol, units: 0, reason: 'No open position to close' }
    }
    const qty = Math.abs(pos.units)
    const res = (await schwabFetch(conn, {
      method: 'POST',
      path: `/trader/v1/accounts/${encodeURIComponent(hash)}/orders`,
      body: schwabOrderBody(
        { symbol, units: pos.side === 'short' ? qty : -qty },
        pos.side === 'short' ? 'BUY_TO_COVER' : 'SELL'
      )
    })) as { location?: string }
    // Signed by the closing direction: selling a long is negative, covering a short positive.
    return mapSchwabOrder(res, symbol, pos.side === 'short' ? qty : -qty)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Charles Schwab to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await schwabBars(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: schwabPollMs(params.interval),
      onError
    })
  }
}
