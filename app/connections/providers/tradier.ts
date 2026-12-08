// Tradier — US stocks and options broker with a REST API and a free sandbox.
// Connected with an access token (Bearer), READ-ONLY: account balances,
// positions valued at the latest quote, and market data through
// ctx.data.venueGet. Order endpoints are POST/PUT/DELETE and the proxy
// (server/utils/serviceRest.ts, SERVICE_REST.tradier) allows none of them.
//   GET /v1/user/profile               → the accounts this token can read
//   GET /v1/accounts/{id}/balances     → equity, cash, open/closed P/L
//   GET /v1/accounts/{id}/positions    → symbol, quantity, cost_basis
//   GET /v1/markets/quotes?symbols=…   → last price, to value positions
// Tradier answers a single item as an object and several as an array, and an
// empty list as the string "null"; the mappers accept all three.

import type { AccountSummary, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { proxyMessage, sideOf } from './lib/accountOnly'
import { callService, serviceRestProvider } from './lib/serviceRest'

/** Object | array | "null" | undefined → array. */
export function tradierList<T>(v: T | T[] | string | null | undefined): T[] {
  if (Array.isArray(v)) return v
  if (v && typeof v === 'object') return [v]
  return []
}

export interface TradierProfile {
  profile?: { account?: TradierProfileAccount | TradierProfileAccount[] }
}
export interface TradierProfileAccount {
  account_number?: string
  type?: string
  status?: string
  classification?: string
}

export function mapTradierAccounts(p: TradierProfile): ConnectionAccount[] {
  return tradierList(p?.profile?.account)
    .filter((a) => a.account_number && (a.status ?? 'active') !== 'closed')
    .map((a) => ({
      id: String(a.account_number),
      label: [a.account_number, a.type, a.classification].filter(Boolean).join(' · '),
      currency: 'USD'
    }))
}

export interface TradierBalances {
  balances?: {
    account_number?: string
    total_equity?: number
    total_cash?: number
    open_pl?: number
    close_pl?: number
    market_value?: number
    account_type?: string
    margin?: { stock_buying_power?: number; maintenance_call?: number }
    cash?: { cash_available?: number }
    pdt?: { stock_buying_power?: number }
  }
}

export function mapTradierAccount(id: string, b: TradierBalances, positionCount: number): AccountSummary {
  const x = b?.balances ?? {}
  const cash = numOr(x.total_cash, 0)
  const unrealizedPL = numOr(x.open_pl, 0)
  const buyingPower = x.margin?.stock_buying_power ?? x.pdt?.stock_buying_power ?? x.cash?.cash_available
  return {
    provider: 'tradier',
    accountId: id,
    currency: 'USD',
    balance: cash,
    nav: numOr(x.total_equity, cash + numOr(x.market_value, 0)),
    unrealizedPL,
    realizedPL: numOr(x.close_pl, 0),
    marginUsed: 0,
    marginAvailable: numOr(buyingPower, cash),
    openPositionCount: positionCount,
    openTradeCount: positionCount
  }
}

export interface TradierPosition {
  symbol?: string
  quantity?: number
  cost_basis?: number
}
export interface TradierQuote {
  symbol?: string
  last?: number | null
  close?: number | null
  prevclose?: number | null
  /** Options are quoted per share; a contract is 100 shares. */
  type?: string
  contract_size?: number
}

/** A position valued at its latest quote. Without a quote it keeps its cost
 *  (P/L 0) rather than inventing a price. Quantity is signed (shorts < 0). */
export function mapTradierPosition(p: TradierPosition, quote: TradierQuote | undefined): Position {
  const units = numOr(p.quantity, 0)
  const cost = numOr(p.cost_basis, 0)
  const multiplier = quote?.type === 'option' ? numOr(quote.contract_size, 100) : 1
  const last = numOr(quote?.last ?? quote?.close ?? quote?.prevclose, NaN)
  const value = Number.isFinite(last) ? units * last * multiplier : cost
  return {
    provider: 'tradier',
    symbol: p.symbol ?? '',
    units,
    side: sideOf(units),
    averagePrice: units ? cost / (units * multiplier) : 0,
    unrealizedPL: value - cost,
    realizedPL: 0,
    marginUsed: Math.abs(value)
  }
}

function accountOf(conn: ProviderConnection | null): { conn: ProviderConnection; id: string } {
  if (!conn) throw new Error('Connect Tradier to read account data')
  const id = conn.meta?.accountId
  if (!id) throw new Error('Tradier account not resolved — reconnect the provider')
  return { conn, id: encodeURIComponent(id) }
}

async function positionsWithQuotes(conn: ProviderConnection, id: string): Promise<Position[]> {
  const raw = (await callService('tradier', conn.apiKey, conn.meta, `/v1/accounts/${id}/positions`)) as {
    positions?: { position?: TradierPosition | TradierPosition[] } | string
  }
  const rows = tradierList(typeof raw?.positions === 'object' ? raw.positions?.position : undefined)
  if (!rows.length) return []
  const symbols = [...new Set(rows.map((r) => r.symbol).filter(Boolean))] as string[]
  const quotes = new Map<string, TradierQuote>()
  try {
    const q = (await callService('tradier', conn.apiKey, conn.meta, '/v1/markets/quotes', { symbols: symbols.join(',') })) as {
      quotes?: { quote?: TradierQuote | TradierQuote[] }
    }
    for (const quote of tradierList(q?.quotes?.quote)) if (quote.symbol) quotes.set(quote.symbol, quote)
  } catch {
    // Quotes are a valuation nicety: positions still render at cost.
  }
  return rows.map((r) => mapTradierPosition(r, quotes.get(r.symbol ?? '')))
}

const rest = serviceRestProvider({
  id: 'tradier',
  name: 'Tradier',
  description:
    "Tradier brokerage (US stocks and options), read-only with an access token; live or sandbox. ctx.data.account() / ctx.data.positions() give balances and positions valued at the latest quote. Market data via ctx.data.venueGet({ provider: 'tradier', path: '/v1/markets/quotes', params: { symbols: 'AAPL,SPY' } }), '/v1/markets/history' ({ symbol, interval: 'daily', start, end }), '/v1/markets/options/chains' ({ symbol, expiration, greeks: true }). Orders are never placed.",
  ping: { path: '/v1/user/profile' }
})

export const tradier: MarketProvider = {
  ...rest,
  scopes: ['both'],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    let profile: TradierProfile
    try {
      profile = (await callService('tradier', apiKey, meta, '/v1/user/profile')) as TradierProfile
    } catch (e) {
      throw new Error(proxyMessage(e, 'Invalid Tradier access token (check live vs sandbox)'), { cause: e })
    }
    const accounts = mapTradierAccounts(profile)
    if (!accounts.length) throw new Error('No open Tradier accounts found for this token')
    return { accounts }
  },
  async fetchAccount(c) {
    const { conn, id } = accountOf(c)
    const [balances, positions] = await Promise.all([
      callService('tradier', conn.apiKey, conn.meta, `/v1/accounts/${id}/balances`) as Promise<TradierBalances>,
      positionsWithQuotes(conn, id)
    ])
    return mapTradierAccount(String(conn.meta?.accountId), balances, positions.length)
  },
  async fetchPositions(c) {
    const { conn, id } = accountOf(c)
    return positionsWithQuotes(conn, id)
  }
}
