// cTrader — Spotware's platform, offered by FTMO, FundedNext, FundingPips, The
// Trading Pit and many other prop firms and brokers. Reached through the cTrader
// Open API (JSON over WebSocket, server-side in /api/connections/ctrader).
//
// Auth is OAuth 2.0 with the user's OWN Open API application (free, created at
// openapi.ctrader.com → Applications): its Client ID + Secret go in the form,
// the app must list `<this site>/oauth/ctrader` as a redirect URI, and
// "Authorize with cTrader" opens cTrader's consent page (cTID login) to grant
// the accounts. Only the read-only `accounts` scope is requested. The resulting
// access token lasts ~30 days; after that the user authorizes again.
//
// Account-only: balance, equity (balance + open net P/L), used margin and open
// positions. Account ids are stored as "<ctidTraderAccountId>|<1 live / 0 demo>"
// because live and demo accounts live on different hosts.

import type { AccountSummary, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { noCandles, proxyMessage, sideOf } from './lib/accountOnly'
import { oauthRedirectUri, openOAuthPopup } from './lib/oauthPopup'

export interface CtraderSnapshot {
  trader: Record<string, unknown>
  currency: string
  positions: Record<string, unknown>[]
  pnl: { positionId?: number; netUnrealizedPnL?: number; grossUnrealizedPnL?: number }[]
  pnlMoneyDigits?: number
  symbols: Record<string, string>
}

/** Scale an int64 money value by 10^moneyDigits (cTrader's monetary encoding). */
export function ctraderScale(value: unknown, digits: unknown): number {
  const d = Number(digits)
  return numOr(value, 0) / 10 ** (Number.isFinite(d) && d >= 0 && d <= 12 ? d : 2)
}

export function ctraderAccountKey(id: number | string, isLive: boolean): string {
  return `${id}|${isLive ? 1 : 0}`
}

export function parseCtraderAccountKey(key: string | undefined): { accountId: number; isLive: boolean } {
  const [id = '', live = ''] = String(key ?? '').split('|')
  const accountId = Number(id)
  if (!Number.isSafeInteger(accountId) || accountId <= 0) throw new Error('cTrader account not resolved — reconnect the provider')
  return { accountId, isLive: live === '1' }
}

function netPnlOf(snap: CtraderSnapshot, positionId: unknown): number {
  const row = snap.pnl.find((r) => String(r.positionId) === String(positionId))
  return row ? ctraderScale(row.netUnrealizedPnL, snap.pnlMoneyDigits) : 0
}

/** Positions: volume is in CENTS of units (1000 → 10.00), tradeSide 1 buy / 2 sell. */
export function mapCtraderPositions(snap: CtraderSnapshot): Position[] {
  return snap.positions.map((p) => {
    const td = (p.tradeData ?? {}) as { symbolId?: number; volume?: number; tradeSide?: number }
    const size = Math.abs(numOr(td.volume, 0)) / 100
    const units = td.tradeSide === 2 ? -size : size
    return {
      provider: 'ctrader',
      symbol: snap.symbols[String(td.symbolId)] ?? String(td.symbolId ?? ''),
      units,
      side: sideOf(units),
      averagePrice: numOr(p.price, 0),
      unrealizedPL: netPnlOf(snap, p.positionId),
      realizedPL: 0,
      marginUsed: ctraderScale(p.usedMargin, p.moneyDigits)
    }
  })
}

export function mapCtraderAccount(id: string, snap: CtraderSnapshot): AccountSummary {
  const balance = ctraderScale(snap.trader.balance, snap.trader.moneyDigits)
  const unrealizedPL = snap.pnl.reduce((sum, r) => sum + ctraderScale(r.netUnrealizedPnL, snap.pnlMoneyDigits), 0)
  const marginUsed = snap.positions.reduce((sum, p) => sum + ctraderScale(p.usedMargin, p.moneyDigits), 0)
  const nav = balance + unrealizedPL
  return {
    provider: 'ctrader',
    accountId: id,
    currency: snap.currency || 'USD',
    balance,
    nav,
    unrealizedPL,
    realizedPL: 0,
    marginUsed,
    marginAvailable: nav - marginUsed,
    openPositionCount: snap.positions.length,
    openTradeCount: snap.positions.length
  }
}

/** cTrader's consent page. scope=accounts is the read-only grant. */
export function ctraderAuthorizeUrl(clientId: string, redirectUri: string): string {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope: 'accounts', product: 'web' })
  return `https://id.ctrader.com/my/settings/openapi/grantingaccess/?${q.toString()}`
}

function ctraderFetch(conn: ProviderConnection, body: Record<string, unknown>): Promise<unknown> {
  return $fetch<unknown>('/api/connections/ctrader', {
    method: 'POST',
    body: { apiKey: conn.apiKey, secret: conn.meta?.secret, accessToken: conn.meta?.accessToken, ...body }
  })
}

async function snapshot(conn: ProviderConnection): Promise<{ id: string; snap: CtraderSnapshot }> {
  const ref = parseCtraderAccountKey(conn.meta?.accountId)
  const snap = (await ctraderFetch(conn, { op: 'snapshot', accountId: ref.accountId, isLive: ref.isLive })) as CtraderSnapshot
  return { id: String(ref.accountId), snap }
}

export const ctrader: MarketProvider = {
  id: 'ctrader',
  name: 'cTrader',
  description:
    'cTrader accounts at prop firms and brokers (FTMO, FundedNext, FundingPips…) via the cTrader Open API: balance, equity and open positions. Read-only; uses your own free Open API app.',
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  multiAccount: true,
  async authorizeOAuth({ credentials }) {
    const clientId = (credentials.apiKey ?? '').trim()
    const secret = (credentials.secret ?? '').trim()
    if (!clientId || !secret) {
      throw new Error('Enter your cTrader Open API Client ID and Secret first — create an app at openapi.ctrader.com')
    }
    const redirectUri = oauthRedirectUri('ctrader')
    // cTrader's consent page does not document echoing a `state`, so the
    // popup's state check is off (''); the code is single-use, expires in one
    // minute and is only accepted together with this app's secret.
    const code = await openOAuthPopup({ venue: 'ctrader', url: ctraderAuthorizeUrl(clientId, redirectUri), state: '' })
    const res = (await ctraderFetch(
      { providerId: 'ctrader', apiKey: clientId, meta: { secret } },
      { op: 'exchange', code, redirectUri }
    )) as { accessToken?: string }
    if (!res?.accessToken) throw new Error('cTrader did not return an access token — try authorizing again')
    // Only the access token is kept: it is what every read uses, and the form
    // has no field for the refresh token (re-authorizing after ~30 days is the
    // documented path).
    return { accessToken: res.accessToken }
  },
  async validate({ apiKey, meta }) {
    if (!apiKey || !meta.secret) throw new Error('cTrader Open API Client ID and Secret are required')
    if (!meta.accessToken) throw new Error('Authorize with cTrader first to grant access to your accounts')
    let rows: { ctidTraderAccountId?: number; isLive?: boolean; traderLogin?: number; brokerTitleShort?: string }[]
    try {
      rows = (await ctraderFetch({ providerId: 'ctrader', apiKey, meta }, { op: 'accounts' })) as typeof rows
    } catch (e) {
      throw new Error(proxyMessage(e, 'cTrader rejected these credentials'), { cause: e })
    }
    const accounts: ConnectionAccount[] = (Array.isArray(rows) ? rows : [])
      .filter((a) => a.ctidTraderAccountId)
      .map((a) => ({
        id: ctraderAccountKey(a.ctidTraderAccountId as number, a.isLive === true),
        label: `${a.traderLogin ?? a.ctidTraderAccountId}${a.brokerTitleShort ? ` · ${a.brokerTitleShort}` : ''} (${a.isLive ? 'live' : 'demo'})`
      }))
    if (!accounts.length) throw new Error('No cTrader accounts were granted — authorize again and tick your accounts')
    return { accounts }
  },
  ...noCandles('cTrader'),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect cTrader to read account data')
    const { id, snap } = await snapshot(conn)
    return mapCtraderAccount(id, snap)
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect cTrader to read positions')
    return mapCtraderPositions((await snapshot(conn)).snap)
  }
}
