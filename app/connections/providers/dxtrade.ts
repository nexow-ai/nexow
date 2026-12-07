// DXtrade — Devexperts' white-label platform, offered by FTMO, Alpha Capital and
// other prop firms and brokers. Each firm runs its own server, so the
// connection needs the SERVER URL the trader logs in at, the username, the
// domain (almost always "default") and the password; they are exchanged for a
// session SERVER-SIDE in /api/connections/dxtrade behind an SSRF gate.
//
// Account-only and read-only, from DXtrade's account metrics: balance, equity,
// open P/L, margin and per-position metrics. REST access is the FIRM's switch:
// where it is off, login fails with the firm's error.

import type { AccountSummary, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { noCandles, proxyMessage, sideOf } from './lib/accountOnly'

export interface DxtradeMetrics {
  account?: string
  baseCurrency?: string
  balance?: number
  equity?: number
  openPl?: number
  dayClosedPl?: number
  initialMargin?: number
  availableFunds?: number
  openPositionsCount?: number
  positions?: { symbol?: string; quantity?: number; avgOpenPrice?: number; openPl?: number; dayClosedPl?: number; initialMargin?: number }[]
}

export function mapDxtradeAccount(id: string, m: DxtradeMetrics, currency?: string): AccountSummary {
  const balance = numOr(m.balance, 0)
  const unrealizedPL = numOr(m.openPl, 0)
  const nav = numOr(m.equity, balance + unrealizedPL)
  const marginUsed = numOr(m.initialMargin, 0)
  const count = numOr(m.openPositionsCount, m.positions?.length ?? 0)
  return {
    provider: 'dxtrade',
    accountId: id,
    currency: currency || 'USD',
    balance,
    nav,
    unrealizedPL,
    realizedPL: numOr(m.dayClosedPl, 0),
    marginUsed,
    marginAvailable: numOr(m.availableFunds, nav - marginUsed),
    openPositionCount: count,
    openTradeCount: count
  }
}

/** Position metrics carry a SIGNED quantity in units (not lots). */
export function mapDxtradePosition(p: NonNullable<DxtradeMetrics['positions']>[number]): Position {
  const units = numOr(p.quantity, 0)
  return {
    provider: 'dxtrade',
    symbol: p.symbol ?? '',
    units,
    side: sideOf(units),
    averagePrice: numOr(p.avgOpenPrice, 0),
    unrealizedPL: numOr(p.openPl, 0),
    realizedPL: numOr(p.dayClosedPl, 0),
    marginUsed: numOr(p.initialMargin, 0)
  }
}

function dxtradeFetch(conn: ProviderConnection, op: 'accounts' | 'metrics', account?: string): Promise<unknown> {
  return $fetch<unknown>('/api/connections/dxtrade', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      password: conn.meta?.password,
      domain: conn.meta?.domain,
      serverUrl: conn.meta?.serverUrl,
      op,
      account
    }
  })
}

async function metrics(conn: ProviderConnection): Promise<DxtradeMetrics> {
  const account = conn.meta?.accountId
  if (!account) throw new Error('DXtrade account not resolved — reconnect the provider')
  return ((await dxtradeFetch(conn, 'metrics', account)) as DxtradeMetrics) ?? {}
}

export const dxtrade: MarketProvider = {
  id: 'dxtrade',
  name: 'DXtrade',
  description:
    'DXtrade accounts at prop firms and brokers (FTMO, Alpha Capital…): balance, equity, open P/L and positions from the account metrics, with your platform login. Read-only; the firm must allow REST access.',
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    if (!apiKey || !meta.password || !meta.serverUrl) {
      throw new Error('DXtrade server URL, username and password are required')
    }
    let rows: { account?: string; baseCurrency?: string; accountStatus?: string }[]
    try {
      rows = (await dxtradeFetch({ providerId: 'dxtrade', apiKey, meta }, 'accounts')) as typeof rows
    } catch (e) {
      throw new Error(proxyMessage(e, 'Invalid DXtrade credentials (or REST access is disabled by your firm)'), { cause: e })
    }
    const accounts: ConnectionAccount[] = (Array.isArray(rows) ? rows : [])
      .filter((a) => a.account && a.accountStatus !== 'TERMINATED')
      .map((a) => ({
        id: String(a.account),
        label: a.accountStatus && a.accountStatus !== 'FULL_TRADING' ? `${a.account} (${a.accountStatus})` : String(a.account),
        currency: a.baseCurrency
      }))
    if (!accounts.length) throw new Error('No DXtrade accounts found for this login')
    return { accounts }
  },
  ...noCandles('DXtrade'),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect DXtrade to read account data')
    const m = await metrics(conn)
    return mapDxtradeAccount(String(conn.meta?.accountId ?? ''), m, m.baseCurrency)
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect DXtrade to read positions')
    return ((await metrics(conn)).positions ?? []).map(mapDxtradePosition)
  }
}
