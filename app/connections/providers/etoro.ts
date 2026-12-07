// eToro — multi-asset social-trading broker, through its public API
// (public-api.etoro.com). Connected with the app's public API key (x-api-key)
// plus the account's user key (x-user-key), READ-ONLY: the proxy
// (server/utils/serviceRest.ts, SERVICE_REST.etoro) allows GETs under
// trading/info and market-data only, so nothing can be opened or closed.
//   GET /api/v1/trading/info/{real|demo}/aggregate-portfolio
//       → accountTotals (cash, total value, P/L, used margin) and one
//         instrumentAggregates row per held asset
//   GET /api/v1/market-data/instruments?instrumentIds=…
//       → instrumentDisplayDatas[] with symbolFull, to name those rows
// Copy-trading (mirror) money is part of the account totals; its positions
// are not listed as rows.

import type { AccountSummary, Position } from '~/connections/contract'
import { numOr } from '~/utils/num'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { proxyMessage, sideOf } from './lib/accountOnly'
import { callService, serviceRestProvider } from './lib/serviceRest'

export type EtoroEnvironment = 'real' | 'demo'

export function etoroEnvironment(meta?: Record<string, string> | null): EtoroEnvironment {
  return meta?.environment === 'demo' ? 'demo' : 'real'
}

export interface EtoroAggregate {
  cid?: number
  accountCurrency?: string
  accountTotals?: {
    accountAvailableCash?: number
    accountCurrentPnl?: number
    accountTotalValue?: number
    accountTotalUsedMargin?: number
    accountBalance?: number
  }
  instrumentAggregates?: EtoroInstrumentAggregate[]
}

export interface EtoroInstrumentAggregate {
  instrumentId?: number
  netUnits?: number
  netAvgOpenRate?: number
  accountCurrencyReturn?: number
  totalMarginAccountCurrency?: number
  netCurrentExposureAccountCurrency?: number
}

export function mapEtoroAccount(a: EtoroAggregate, accountId: string): AccountSummary {
  const t = a?.accountTotals ?? {}
  const cash = numOr(t.accountAvailableCash, numOr(t.accountBalance, 0))
  const count = a?.instrumentAggregates?.length ?? 0
  return {
    provider: 'etoro',
    accountId,
    currency: a?.accountCurrency || 'USD',
    balance: cash,
    nav: numOr(t.accountTotalValue, cash),
    unrealizedPL: numOr(t.accountCurrentPnl, 0),
    realizedPL: 0,
    marginUsed: numOr(t.accountTotalUsedMargin, 0),
    marginAvailable: cash,
    openPositionCount: count,
    openTradeCount: count
  }
}

/** One held asset. `symbols` maps instrumentId → eToro ticker (symbolFull); an
 *  unknown id is labelled `#<id>` rather than dropped. */
export function mapEtoroPosition(r: EtoroInstrumentAggregate, symbols: Map<number, string>): Position {
  const units = numOr(r.netUnits, 0)
  const id = numOr(r.instrumentId, 0)
  return {
    provider: 'etoro',
    symbol: symbols.get(id) ?? `#${id}`,
    units,
    side: sideOf(units),
    averagePrice: numOr(r.netAvgOpenRate, 0),
    unrealizedPL: numOr(r.accountCurrencyReturn, 0),
    realizedPL: 0,
    marginUsed: numOr(r.totalMarginAccountCurrency, 0)
  }
}

function connOf(conn: ProviderConnection | null): ProviderConnection {
  if (!conn) throw new Error('Connect eToro to read account data')
  return conn
}

function aggregate(conn: ProviderConnection): Promise<EtoroAggregate> {
  const env = etoroEnvironment(conn.meta)
  return callService('etoro', conn.apiKey, conn.meta, `/api/v1/trading/info/${env}/aggregate-portfolio`) as Promise<EtoroAggregate>
}

async function instrumentSymbols(conn: ProviderConnection, ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  if (!ids.length) return out
  try {
    const res = (await callService('etoro', conn.apiKey, conn.meta, '/api/v1/market-data/instruments', {
      instrumentIds: ids.join(',')
    })) as { instrumentDisplayDatas?: { instrumentID?: number; symbolFull?: string; instrumentDisplayName?: string }[] }
    for (const d of res?.instrumentDisplayDatas ?? []) {
      const name = d.symbolFull || d.instrumentDisplayName
      if (d.instrumentID != null && name) out.set(Number(d.instrumentID), name)
    }
  } catch {
    // Names are cosmetic: rows fall back to #<instrumentId>.
  }
  return out
}

const rest = serviceRestProvider({
  id: 'etoro',
  name: 'eToro',
  description:
    "eToro account through its public API, read-only (public API key + user key; real or demo). ctx.data.account() / ctx.data.positions() give cash, total value, P/L and held assets. Market data via ctx.data.venueGet({ provider: 'etoro', path: '/api/v1/market-data/search', params: { fields: 'instrumentId,internalSymbolFull,displayname', internalSymbolFull: 'AAPL' } }) → items[].instrumentId; then '/api/v1/market-data/instruments/rates' ({ instrumentIds: '1001,1002' }) or '/api/v1/market-data/instruments/<id>/history/candles/desc/OneDay/100' (interval OneMinute…OneWeek, up to 1000). Nothing is ever traded.",
  ping: { path: '/api/v1/market-data/instrument-types' }
})

export const etoro: MarketProvider = {
  ...rest,
  scopes: ['both'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    let a: EtoroAggregate
    try {
      a = (await callService('etoro', apiKey, meta, `/api/v1/trading/info/${etoroEnvironment(meta)}/aggregate-portfolio`)) as EtoroAggregate
    } catch (e) {
      throw new Error(proxyMessage(e, 'Invalid eToro keys (check the user key matches real vs demo)'), { cause: e })
    }
    const env = etoroEnvironment(meta)
    const id = a?.cid != null ? String(a.cid) : env
    return { accounts: [{ id, label: `eToro ${env}${a?.cid != null ? ` · ${a.cid}` : ''}`, currency: a?.accountCurrency || 'USD' }] }
  },
  async fetchAccount(c) {
    const conn = connOf(c)
    const a = await aggregate(conn)
    return mapEtoroAccount(a, String(conn.meta?.accountId ?? a?.cid ?? etoroEnvironment(conn.meta)))
  },
  async fetchPositions(c) {
    const conn = connOf(c)
    const rows = (await aggregate(conn)).instrumentAggregates ?? []
    const ids = [...new Set(rows.map((r) => numOr(r.instrumentId, 0)).filter((n) => n > 0))]
    const symbols = await instrumentSymbols(conn, ids)
    return rows.map((r) => mapEtoroPosition(r, symbols))
  }
}
