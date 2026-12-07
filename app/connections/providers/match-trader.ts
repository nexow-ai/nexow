// Match-Trader — white-label trading platform run by many forex prop firms
// (FundedNext, E8 Markets, FundingPips, Blue Guardian, …). Each firm hosts its
// own instance, so the connection needs the PLATFORM URL the trader logs in at,
// plus the login e-mail and password (and, rarely, the broker id — normally read
// from the platform automatically). Everything is exchanged for a session
// SERVER-SIDE in /api/connections/match-trader, behind an SSRF gate on the URL.
//
// Account-only and read-only: balance, equity, margin and open positions.
// Some firms disable the Platform API for their traders; login then fails with
// the firm's own error.

import type { AccountSummary, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { noCandles, proxyMessage, sideOf } from './lib/accountOnly'

export interface MatchTraderSnapshot {
  balance: Record<string, unknown>
  positions: Record<string, unknown>[]
}

/** /balance answers strings ("1010.00"); profit is the open P/L. */
export function mapMatchTraderAccount(id: string, snap: MatchTraderSnapshot): AccountSummary {
  const b = snap.balance
  const balance = numOr(b.balance, 0)
  const nav = numOr(b.equity, balance)
  const marginUsed = numOr(b.margin, 0)
  return {
    provider: 'match_trader',
    accountId: id,
    currency: typeof b.currency === 'string' && b.currency ? b.currency : 'USD',
    balance,
    nav,
    unrealizedPL: numOr(b.netProfit, numOr(b.profit, nav - balance)),
    realizedPL: 0,
    marginUsed,
    marginAvailable: numOr(b.freeMargin, nav - marginUsed),
    openPositionCount: snap.positions.length,
    openTradeCount: snap.positions.length
  }
}

/** Volume is in lots; side is 'BUY' | 'SELL'. */
export function mapMatchTraderPosition(p: Record<string, unknown>): Position {
  const lots = Math.abs(numOr(p.volume, 0))
  const units = String(p.side ?? '').toUpperCase() === 'SELL' ? -lots : lots
  return {
    provider: 'match_trader',
    symbol: String(p.alias || p.symbol || ''),
    units,
    side: sideOf(units),
    averagePrice: numOr(p.openPrice, 0),
    unrealizedPL: numOr(p.netProfit, numOr(p.profit, 0)),
    realizedPL: 0,
    marginUsed: 0
  }
}

function matchTraderFetch(conn: ProviderConnection, op: 'accounts' | 'snapshot', accountId?: string): Promise<unknown> {
  return $fetch<unknown>('/api/connections/match-trader', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      password: conn.meta?.password,
      platformUrl: conn.meta?.platformUrl,
      brokerId: conn.meta?.brokerId,
      op,
      accountId
    }
  })
}

async function snapshot(conn: ProviderConnection): Promise<MatchTraderSnapshot> {
  const id = conn.meta?.accountId
  if (!id) throw new Error('Match-Trader account not resolved — reconnect the provider')
  return (await matchTraderFetch(conn, 'snapshot', id)) as MatchTraderSnapshot
}

export const matchTrader: MarketProvider = {
  id: 'match_trader',
  name: 'Match-Trader',
  description:
    'Match-Trader accounts at forex prop firms and brokers (FundedNext, E8 Markets, FundingPips…): live balance, equity and open positions with your platform login. Read-only.',
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    if (!apiKey || !meta.password || !meta.platformUrl) {
      throw new Error('Match-Trader platform URL, e-mail and password are required')
    }
    let rows: { tradingAccountId?: string; name?: string; currency?: string; demo?: boolean }[]
    try {
      rows = (await matchTraderFetch({ providerId: 'match_trader', apiKey, meta }, 'accounts')) as typeof rows
    } catch (e) {
      throw new Error(proxyMessage(e, 'Invalid Match-Trader credentials'), { cause: e })
    }
    const accounts: ConnectionAccount[] = (Array.isArray(rows) ? rows : [])
      .filter((a) => a.tradingAccountId)
      .map((a) => ({
        id: String(a.tradingAccountId),
        label: `${a.tradingAccountId}${a.name ? ` · ${a.name}` : ''}${a.demo ? ' (demo)' : ''}`,
        currency: a.currency
      }))
    if (!accounts.length) throw new Error('No Match-Trader trading accounts found for this login')
    return { accounts }
  },
  ...noCandles('Match-Trader'),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Match-Trader to read account data')
    return mapMatchTraderAccount(String(conn.meta?.accountId ?? ''), await snapshot(conn))
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Match-Trader to read positions')
    return (await snapshot(conn)).positions.map(mapMatchTraderPosition)
  }
}
