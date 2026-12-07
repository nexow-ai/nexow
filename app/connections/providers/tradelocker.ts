// TradeLocker — web trading platform used by brokers and forex prop firms
// (Blue Guardian, Alpha Capital, FXIFY and others offer it). Public REST API at
// demo|live.tradelocker.com/backend-api.
//
// Auth is the trader's own login: e-mail, password and the SERVER name shown on
// the TradeLocker login screen (the firm's server). They are exchanged for a JWT
// SERVER-SIDE in /api/connections/tradelocker — proxy-only; the password never
// sits in browser JS. Account-only and read-only: balance, equity, P/L and open
// positions. Field names come from TradeLocker's /trade/config, zipped on the
// server, so the keys below are TradeLocker's own column ids.

import type { AccountSummary, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { noCandles, proxyMessage, sideOf } from './lib/accountOnly'

export interface TradelockerSnapshot {
  account: { id: string; name?: string; currency?: string }
  state: Record<string, unknown>
  positions: (Record<string, unknown> & { symbol?: string })[]
}

/** Map the zipped account state to the AccountSummary. `projectedBalance` is
 *  TradeLocker's equity (balance + open P/L). */
export function mapTradelockerAccount(snap: TradelockerSnapshot): AccountSummary {
  const s = snap.state
  const balance = numOr(s.balance, 0)
  const unrealizedPL = numOr(s.openNetPnL, numOr(s.openGrossPnL, 0))
  const nav = numOr(s.projectedBalance, balance + unrealizedPL)
  const count = numOr(s.positionsCount, snap.positions.length)
  return {
    provider: 'tradelocker',
    accountId: snap.account.id,
    currency: snap.account.currency || 'USD',
    balance,
    nav,
    unrealizedPL,
    realizedPL: numOr(s.todayNet, 0),
    marginUsed: numOr(s.initialMarginReq, 0),
    marginAvailable: numOr(s.availableFunds, nav),
    openPositionCount: count,
    openTradeCount: count
  }
}

/** Positions carry `side` ('buy'|'sell') and an unsigned `qty` in lots. */
export function mapTradelockerPosition(p: Record<string, unknown> & { symbol?: string }): Position {
  const qty = Math.abs(numOr(p.qty, 0))
  const units = String(p.side ?? '').toLowerCase() === 'sell' ? -qty : qty
  return {
    provider: 'tradelocker',
    symbol: p.symbol || String(p.tradableInstrumentId ?? ''),
    units,
    side: sideOf(units),
    averagePrice: numOr(p.avgPrice, 0),
    unrealizedPL: numOr(p.unrealizedPl, 0),
    realizedPL: 0,
    marginUsed: 0
  }
}

function environment(meta: Record<string, string> | undefined): 'practice' | 'live' {
  return meta?.environment === 'live' ? 'live' : 'practice'
}

function tradelockerFetch(conn: ProviderConnection, op: 'accounts' | 'snapshot', accountId?: string): Promise<unknown> {
  return $fetch<unknown>('/api/connections/tradelocker', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      password: conn.meta?.password,
      server: conn.meta?.server,
      environment: environment(conn.meta),
      op,
      accountId
    }
  })
}

async function snapshot(conn: ProviderConnection): Promise<TradelockerSnapshot> {
  const id = conn.meta?.accountId
  if (!id) throw new Error('TradeLocker account not resolved — reconnect the provider')
  return (await tradelockerFetch(conn, 'snapshot', id)) as TradelockerSnapshot
}

export const tradelocker: MarketProvider = {
  id: 'tradelocker',
  name: 'TradeLocker',
  description:
    'TradeLocker accounts (brokers and forex prop firms): live balance, equity, P/L and open positions with your platform login. Read-only.',
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Demo' },
    { value: 'live', label: 'Live' }
  ],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    if (!apiKey || !meta.password || !meta.server) {
      throw new Error('TradeLocker e-mail, password and server name are required')
    }
    const env = environment(meta)
    let rows: { id?: string | number; name?: string; currency?: string; status?: string }[]
    try {
      rows = (await tradelockerFetch({ providerId: 'tradelocker', apiKey, meta }, 'accounts')) as typeof rows
    } catch (e) {
      throw new Error(proxyMessage(e, 'Invalid TradeLocker credentials'), { cause: e })
    }
    const accounts: ConnectionAccount[] = (Array.isArray(rows) ? rows : [])
      .filter((a) => a.id != null)
      .map((a) => ({ id: String(a.id), label: a.name ? `${a.name} (#${a.id})` : `#${a.id}`, currency: a.currency }))
    if (!accounts.length) throw new Error('No TradeLocker accounts found for this login')
    return { environment: env, accounts }
  },
  ...noCandles('TradeLocker'),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect TradeLocker to read account data')
    return mapTradelockerAccount(await snapshot(conn))
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect TradeLocker to read positions')
    return (await snapshot(conn)).positions.map(mapTradelockerPosition)
  }
}
