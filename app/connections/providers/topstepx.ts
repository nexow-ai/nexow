// TopstepX — Topstep's futures platform, built on the ProjectX Gateway API
// (api.topstepx.com). Since February 2026 ProjectX is exclusive to Topstep, so
// this is the connector for Topstep Trading Combine / Express Funded / Live
// Funded accounts traded on TopstepX. (Topstep accounts on Tradovate/Rithmic/
// NinjaTrader go through those connectors instead.)
//
// Auth: the TopstepX platform USERNAME + an API key from TopstepX → Settings →
// API (needs the paid ProjectX API subscription). Both are exchanged for a 24 h
// session token SERVER-SIDE in /api/connections/topstepx — proxy-only.
//
// Account-only and read-only: balances and open positions. Account/search
// returns the balance as TopstepX reports it; the gateway exposes no open P/L
// per position over REST, so unrealized P/L stays 0 rather than guessed.

import type { AccountSummary, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { noCandles, proxyMessage, sideOf } from './lib/accountOnly'

export interface TopstepxAccountRow {
  id?: number
  name?: string
  balance?: number
  canTrade?: boolean
  isVisible?: boolean
  simulated?: boolean
}

export interface TopstepxPositionRow {
  id?: number
  accountId?: number
  contractId?: string
  contractDisplayName?: string
  /** 1 = Long, 2 = Short (PositionType enum in the gateway swagger). */
  type?: number
  size?: number
  averagePrice?: number
}

/** Map a gateway position to the normalized Position (size is unsigned; the
 *  direction rides in `type`). */
export function mapTopstepxPosition(p: TopstepxPositionRow): Position {
  const size = Math.abs(numOr(p.size, 0))
  const units = p.type === 2 ? -size : p.type === 1 ? size : 0
  return {
    provider: 'topstepx',
    symbol: p.contractDisplayName || p.contractId || '',
    units,
    side: sideOf(units),
    averagePrice: numOr(p.averagePrice, 0),
    unrealizedPL: 0,
    realizedPL: 0,
    marginUsed: 0
  }
}

/** Map an account row + its open-position count to the AccountSummary. */
export function mapTopstepxAccount(a: TopstepxAccountRow, openPositions: number): AccountSummary {
  const balance = numOr(a.balance, 0)
  return {
    provider: 'topstepx',
    accountId: String(a.id ?? ''),
    currency: 'USD',
    balance,
    nav: balance,
    unrealizedPL: 0,
    realizedPL: 0,
    marginUsed: 0,
    marginAvailable: balance,
    openPositionCount: openPositions,
    openTradeCount: openPositions
  }
}

function topstepxFetch(conn: ProviderConnection, path: string, body: Record<string, unknown>): Promise<unknown> {
  return $fetch<unknown>('/api/connections/topstepx', {
    method: 'POST',
    body: { apiKey: conn.apiKey, secret: conn.meta?.secret, path, body }
  })
}

async function listAccounts(conn: ProviderConnection, onlyActive: boolean): Promise<TopstepxAccountRow[]> {
  const res = (await topstepxFetch(conn, '/api/Account/search', { onlyActiveAccounts: onlyActive })) as {
    accounts?: TopstepxAccountRow[]
  }
  return Array.isArray(res?.accounts) ? res.accounts : []
}

function selectedAccountId(conn: ProviderConnection): number {
  const id = Number(conn.meta?.accountId)
  if (!Number.isSafeInteger(id)) throw new Error('TopstepX account not resolved — reconnect the provider')
  return id
}

async function openPositions(conn: ProviderConnection, accountId: number): Promise<TopstepxPositionRow[]> {
  const res = (await topstepxFetch(conn, '/api/Position/searchOpen', { accountId })) as {
    positions?: TopstepxPositionRow[]
  }
  return Array.isArray(res?.positions) ? res.positions : []
}

export const topstepx: MarketProvider = {
  id: 'topstepx',
  name: 'TopstepX',
  description:
    'Topstep accounts on TopstepX (ProjectX Gateway API): live balance and open positions of Trading Combine and funded accounts. Read-only; needs the ProjectX API add-on.',
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    if (!apiKey || !meta.secret) throw new Error('TopstepX username and API key are required')
    const conn: ProviderConnection = { providerId: 'topstepx', apiKey, meta }
    let rows: TopstepxAccountRow[]
    try {
      rows = await listAccounts(conn, true)
    } catch (e) {
      throw new Error(proxyMessage(e, 'Invalid TopstepX credentials'), { cause: e })
    }
    const accounts: ConnectionAccount[] = rows
      .filter((a) => a.id != null && a.isVisible !== false)
      .map((a) => ({ id: String(a.id), label: a.simulated ? `${a.name} (sim)` : String(a.name ?? a.id), currency: 'USD' }))
    if (!accounts.length) throw new Error('No active TopstepX accounts found for this user')
    return { accounts }
  },
  ...noCandles('TopstepX'),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect TopstepX to read account data')
    const id = selectedAccountId(conn)
    const [rows, positions] = await Promise.all([listAccounts(conn, false), openPositions(conn, id)])
    const row = rows.find((a) => a.id === id)
    if (!row) throw new Error('TopstepX account not found — it may have been closed; reconnect the provider')
    return mapTopstepxAccount(row, positions.length)
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect TopstepX to read positions')
    return (await openPositions(conn, selectedAccountId(conn))).map(mapTopstepxPosition)
  }
}
