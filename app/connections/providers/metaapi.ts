// MetaApi — reaches MetaTrader 4 / MetaTrader 5 accounts through metaapi.cloud,
// the route for nearly every forex/CFD prop firm (FTMO, FundedNext, The5ers,
// FundingPips, Alpha Capital, FXIFY, …): MetaTrader has no client REST API, so
// MetaApi logs a cloud terminal into the account and serves its state.
//
// Setup is the user's: add each MT account at app.metaapi.cloud (login, the
// read-only INVESTOR password is enough, broker server name) and copy an API
// token. Nexow then lists every account of that token and reads balance/equity
// and positions through the /api/connections/metaapi proxy. MetaApi is a paid
// service on its side (per-account hosting); see its pricing.
//
// Account ids are stored as "<region>|<metaapi id>": the client API lives on
// the account's REGION host, so the region is needed for every read.

import type { AccountSummary, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { noCandles, proxyMessage, sideOf } from './lib/accountOnly'

export interface MetaapiAccountRow {
  _id?: string
  name?: string
  login?: string
  server?: string
  region?: string
  state?: string
  connectionStatus?: string
  version?: number
  baseCurrency?: string
}

export interface MetaapiAccountInformation {
  currency?: string
  balance?: number
  equity?: number
  margin?: number
  freeMargin?: number
  login?: number
  server?: string
}

export interface MetaapiPosition {
  symbol?: string
  type?: string
  volume?: number
  openPrice?: number
  profit?: number
  unrealizedProfit?: number
  realizedProfit?: number
}

/** "<region>|<id>" ↔ parts. */
export function metaapiAccountKey(row: MetaapiAccountRow): string {
  return `${row.region ?? ''}|${row._id ?? ''}`
}

export function parseMetaapiAccountKey(key: string | undefined): { region: string; accountId: string } {
  const [region = '', accountId = ''] = String(key ?? '').split('|')
  if (!region || !accountId) throw new Error('MetaApi account not resolved — reconnect the provider')
  return { region, accountId }
}

export function mapMetaapiAccount(id: string, info: MetaapiAccountInformation, positions: number): AccountSummary {
  const balance = numOr(info.balance, 0)
  const nav = numOr(info.equity, balance)
  const marginUsed = numOr(info.margin, 0)
  return {
    provider: 'metaapi',
    accountId: id,
    currency: info.currency || 'USD',
    balance,
    nav,
    unrealizedPL: nav - balance,
    realizedPL: 0,
    marginUsed,
    marginAvailable: numOr(info.freeMargin, nav - marginUsed),
    openPositionCount: positions,
    openTradeCount: positions
  }
}

/** Volume is in LOTS (MetaTrader's unit), signed by direction. */
export function mapMetaapiPosition(p: MetaapiPosition): Position {
  const lots = Math.abs(numOr(p.volume, 0))
  const units = p.type === 'POSITION_TYPE_SELL' ? -lots : lots
  return {
    provider: 'metaapi',
    symbol: p.symbol ?? '',
    units,
    side: sideOf(units),
    averagePrice: numOr(p.openPrice, 0),
    unrealizedPL: numOr(p.unrealizedProfit, numOr(p.profit, 0)),
    realizedPL: numOr(p.realizedProfit, 0),
    marginUsed: 0
  }
}

function metaapiFetch(conn: ProviderConnection, op: string, ref?: { region: string; accountId: string }): Promise<unknown> {
  return $fetch<unknown>('/api/connections/metaapi', {
    method: 'POST',
    body: { apiKey: conn.apiKey, op, ...ref }
  })
}

function notDeployedHint(err: unknown): string {
  const msg = proxyMessage(err, 'MetaApi request failed')
  return /not found|not provisioned/i.test(msg)
    ? 'MetaApi has not deployed this account yet — deploy it at app.metaapi.cloud and retry'
    : msg
}

export const metaapi: MarketProvider = {
  id: 'metaapi',
  name: 'MetaApi (MT4/MT5)',
  description:
    'MetaTrader 4/5 accounts — the platform of most forex prop firms (FTMO, FundedNext, The5ers…) — via the MetaApi cloud: live balance, equity, margin and open positions. Read-only.',
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  multiAccount: true,
  async validate({ apiKey }) {
    if (!apiKey) throw new Error('A MetaApi API token is required — create one at app.metaapi.cloud → API access')
    let rows: MetaapiAccountRow[]
    try {
      rows = (await metaapiFetch({ providerId: 'metaapi', apiKey }, 'accounts')) as MetaapiAccountRow[]
    } catch (e) {
      throw new Error(proxyMessage(e, 'Invalid MetaApi token'), { cause: e })
    }
    const accounts: ConnectionAccount[] = (Array.isArray(rows) ? rows : [])
      .filter((a) => a._id && a.region)
      .map((a) => ({
        id: metaapiAccountKey(a),
        label: `${a.name || a.login} · ${a.server ?? ''} (MT${a.version ?? '?'})${a.state === 'DEPLOYED' ? '' : ' — not deployed'}`,
        currency: a.baseCurrency
      }))
    if (!accounts.length) {
      throw new Error('This MetaApi token has no MetaTrader accounts yet — add them at app.metaapi.cloud first')
    }
    return { accounts }
  },
  ...noCandles('MetaApi'),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect MetaApi to read account data')
    const ref = parseMetaapiAccountKey(conn.meta?.accountId)
    try {
      const [info, positions] = await Promise.all([
        metaapiFetch(conn, 'account-information', ref) as Promise<MetaapiAccountInformation>,
        metaapiFetch(conn, 'positions', ref) as Promise<MetaapiPosition[]>
      ])
      return mapMetaapiAccount(ref.accountId, info ?? {}, Array.isArray(positions) ? positions.length : 0)
    } catch (e) {
      throw new Error(notDeployedHint(e), { cause: e })
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect MetaApi to read positions')
    const ref = parseMetaapiAccountKey(conn.meta?.accountId)
    try {
      const rows = (await metaapiFetch(conn, 'positions', ref)) as MetaapiPosition[]
      return (Array.isArray(rows) ? rows : []).map(mapMetaapiPosition)
    } catch (e) {
      throw new Error(notDeployedHint(e), { cause: e })
    }
  }
}
