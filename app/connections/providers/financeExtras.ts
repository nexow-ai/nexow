// The last finance/data venues, each read through the user's OWN access:
//   - Looker (API 4.0 client ID/secret → `token` auth): looks, dashboards, queries;
//   - Revolut Business (refresh token + private-key client assertion): accounts,
//     transactions, counterparties, FX rates;
//   - Bloomberg Data License (BEAP, per-request HS256 JWT from the credential file);
//   - Morningstar (API platform user name/password → Bearer);
//   - Fidelity, read as an Item of the user's own Plaid app (Fidelity has no API
//     of its own): investment holdings and balances;
//   - TradingView's official embeddable widgets (keyless), shown with ctx.embed.web.
// The keyed ones go through POST /api/connections/services (server/utils/serviceRest.ts),
// which holds the read-only allow-lists and does every token exchange server-side.

import type { AccountSummary, Position, VenueRestParams } from '~/connections/contract'
import { noCandles } from './lib/accountOnly'
import { openDataProvider } from './lib/openData'
import { callService, serviceRestProvider } from './lib/serviceRest'
import { plaidBody } from './payments'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

/** Must match SERVICE_AUTH_CHECK_PATH in server/utils/serviceRest.ts. */
const AUTH_CHECK_PATH = '/_nexow/auth-check'

export const looker: MarketProvider = serviceRestProvider({
  id: 'looker',
  name: 'Looker',
  description:
    "Looker API 4.0 with the user's API3 client ID/secret (read-only). Who am I: ctx.data.venueGet({ provider: 'looker', path: '/api/4.0/user' }). Content: '/api/4.0/dashboards', '/api/4.0/looks', '/api/4.0/folders', '/api/4.0/lookml_models'. Run a saved Look: '/api/4.0/looks/<id>/run/json' ({ limit: 500 }). Run a saved query: '/api/4.0/queries/<id>/run/json'. Inline query: path '/api/4.0/queries/run/json', params.body = JSON.stringify({ model, view, fields: ['view.dim', 'view.measure'], filters: { 'view.date': '7 days' }, sorts: ['view.measure desc'], limit: '500' }) → array of rows keyed by field name.",
  ping: { path: '/api/4.0/user' }
})

export const revolut: MarketProvider = serviceRestProvider({
  id: 'revolut',
  name: 'Revolut Business',
  description:
    "Revolut Business account (read-only; no payment, transfer or exchange can be made). Accounts and balances: ctx.data.venueGet({ provider: 'revolut', path: '/api/1.0/accounts' }) → [{ id, name, balance, currency, state }]. Transactions: '/api/1.0/transactions' ({ from, to (ISO dates), count ≤ 1000, type }) → [{ type, state, created_at, legs[{ amount, currency, description }] }]. Also '/api/1.0/accounts/<id>/bank-details', '/api/1.0/counterparties', '/api/1.0/expenses', '/api/1.0/cards', '/api/1.0/team-members', FX: '/api/1.0/rate' ({ from: 'EUR', to: 'USD', amount: 100 }).",
  ping: { path: '/api/1.0/accounts' }
})

export const bloomberg: MarketProvider = serviceRestProvider({
  id: 'bloomberg',
  name: 'Bloomberg Data License',
  description:
    "Bloomberg Data License REST API (BEAP / Hypermedia) with the client_id and client_secret of the user's Data License credential file (read-only; needs a Data License subscription — a Terminal login alone is not enough). Catalogs: ctx.data.venueGet({ provider: 'bloomberg', path: '/eap/catalogs/' }) → JSON-LD { contains[{ identifier, title }] }; the account catalog is the one whose subscriptionType is 'scheduled'. Then '/eap/catalogs/<id>/datasets/', '/eap/catalogs/<id>/requests/', '/eap/catalogs/<id>/responses/' and '/eap/catalogs/<id>/content/responses/<key>' for delivered files. Bloomberg bills per field and security requested; this connector never creates requests.",
  ping: { path: '/eap/catalogs/' }
})

export const morningstar: MarketProvider = serviceRestProvider({
  id: 'morningstar',
  name: 'Morningstar',
  description:
    "Morningstar API platform with the user's licensed API user name and password (read-only; what is reachable depends on the Morningstar licence). Every GET on www.us-api.morningstar.com gets the Bearer token, e.g. ctx.data.venueGet({ provider: 'morningstar', path: '/ecint/v1/securities/<id>', params: { viewid: '<view>', idtype: 'msid', languageId: 'en-GB', currencyId: 'USD', responseViewFormat: 'json' } }) for an Enterprise Components data view, or the Direct Web Services paths of the licence. Use the paths and view ids from the user's Morningstar developer documentation.",
  ping: { path: AUTH_CHECK_PATH }
})

// ── Fidelity through Plaid ─────────────────────────────────────────────────

/** Plaid's institution id for Fidelity Investments. */
export const FIDELITY_PLAID_INSTITUTION = 'ins_12'

interface PlaidHolding {
  account_id?: string
  security_id?: string
  quantity?: number
  institution_price?: number
  institution_value?: number
  cost_basis?: number | null
  iso_currency_code?: string | null
}
interface PlaidSecurity {
  security_id?: string
  ticker_symbol?: string | null
  name?: string | null
  type?: string | null
}
interface PlaidAccount {
  account_id?: string
  type?: string
  balances?: { current?: number | null; available?: number | null; iso_currency_code?: string | null }
}
export interface PlaidHoldingsResponse {
  accounts?: PlaidAccount[]
  holdings?: PlaidHolding[]
  securities?: PlaidSecurity[]
}

/** Plaid holdings → normalized positions (cash sleeves left to the account summary). */
export function mapPlaidHoldings(res: PlaidHoldingsResponse, provider: string): Position[] {
  const sec = new Map((res.securities ?? []).map((s) => [s.security_id, s]))
  const out: Position[] = []
  for (const h of res.holdings ?? []) {
    const s = sec.get(h.security_id)
    if (s?.type === 'cash') continue
    const units = Number(h.quantity) || 0
    if (!units) continue
    const value = Number(h.institution_value) || units * (Number(h.institution_price) || 0)
    const cost = typeof h.cost_basis === 'number' ? h.cost_basis : null
    out.push({
      provider,
      symbol: s?.ticker_symbol || s?.name || h.security_id || '?',
      units,
      side: units > 0 ? 'long' : 'short',
      // Plaid's cost_basis is the TOTAL paid for the lot; per unit is the entry price.
      averagePrice: cost !== null ? cost / units : Number(h.institution_price) || 0,
      unrealizedPL: cost !== null ? value - cost : 0,
      realizedPL: 0,
      marginUsed: value
    })
  }
  return out.sort((a, b) => b.marginUsed - a.marginUsed)
}

export function plaidInvestmentSummary(res: PlaidHoldingsResponse, provider: string, positions: Position[]): AccountSummary {
  const inv = (res.accounts ?? []).filter((a) => a.type === 'investment' || a.type === 'brokerage')
  const accounts = inv.length ? inv : res.accounts ?? []
  const nav = accounts.reduce((s, a) => s + (Number(a.balances?.current) || 0), 0)
  const cashIds = new Set((res.securities ?? []).filter((s) => s.type === 'cash').map((s) => s.security_id))
  const cash = (res.holdings ?? []).filter((h) => cashIds.has(h.security_id)).reduce((s, h) => s + (Number(h.institution_value) || 0), 0)
  return {
    provider,
    accountId: accounts.map((a) => a.account_id).filter(Boolean).join(',') || provider,
    currency: accounts[0]?.balances?.iso_currency_code || 'USD',
    balance: cash,
    nav,
    unrealizedPL: positions.reduce((s, p) => s + p.unrealizedPL, 0),
    realizedPL: 0,
    marginUsed: positions.reduce((s, p) => s + p.marginUsed, 0),
    marginAvailable: 0,
    openPositionCount: positions.length,
    openTradeCount: positions.length
  }
}

function fidelityPlaid(conn: ProviderConnection | null, path: string, raw?: unknown): Promise<unknown> {
  if (!conn) throw new Error('Connect Fidelity (through your Plaid app) to read it')
  const token = (conn.meta?.accessToken ?? '').trim()
  return callService('plaid', conn.apiKey, conn.meta, path, { body: plaidBody(raw, token) })
}

const FIDELITY_PATHS = ['/investments/holdings/get', '/investments/transactions/get', '/accounts/get', '/accounts/balance/get', '/item/get']

export const fidelity: MarketProvider = {
  id: 'fidelity',
  name: 'Fidelity',
  description:
    "Fidelity brokerage accounts read through the user's OWN Plaid app (Fidelity has no public API): the connection is a Plaid Item linked to Fidelity Investments. ctx.data.positions() → holdings with ticker, quantity, entry price (from Plaid's cost basis) and unrealized P/L; ctx.data.account() → NAV, cash and P/L. Raw Plaid reads: ctx.data.venueGet({ provider: 'fidelity', path: '/investments/holdings/get' }), '/investments/transactions/get' (params.body = JSON.stringify({ start_date, end_date })), '/accounts/get'. Read-only: no orders.",
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  ...noCandles('Fidelity'),
  async validate({ apiKey, meta }): Promise<ValidateResult> {
    if (!(meta?.accessToken ?? '').trim()) {
      throw new Error('Paste the access token of the Fidelity Item your Plaid app has linked (access-production-… or access-sandbox-…)')
    }
    const res = (await fidelityPlaid({ providerId: 'fidelity', apiKey, meta }, '/item/get')) as {
      item?: { institution_id?: string | null; institution_name?: string | null }
    }
    const inst = res?.item?.institution_id ?? ''
    const name = res?.item?.institution_name ?? ''
    if (inst !== FIDELITY_PLAID_INSTITUTION && !/fidelity/i.test(name)) {
      throw new Error(`This Plaid Item is linked to ${name || inst || 'another institution'}, not Fidelity — link Fidelity Investments in your Plaid app and paste that Item's access token`)
    }
    return {}
  },
  async fetchPositions(conn): Promise<Position[]> {
    return mapPlaidHoldings((await fidelityPlaid(conn, '/investments/holdings/get')) as PlaidHoldingsResponse, 'fidelity')
  },
  async fetchAccount(conn): Promise<AccountSummary> {
    const res = (await fidelityPlaid(conn, '/investments/holdings/get')) as PlaidHoldingsResponse
    return plaidInvestmentSummary(res, 'fidelity', mapPlaidHoldings(res, 'fidelity'))
  },
  async restGet(params: VenueRestParams, conn): Promise<unknown> {
    const path = (params.path || '').replace(/\/+$/, '')
    if (!FIDELITY_PATHS.includes(path)) throw new Error(`Fidelity supports ${FIDELITY_PATHS.join(', ')}`)
    return fidelityPlaid(conn, path, params.params?.body)
  }
}

// ── TradingView embeddable widgets ─────────────────────────────────────────

export const TRADINGVIEW_EMBED_BASE = 'https://www.tradingview-widget.com/embed-widget/'

/** The official widget pages, by the name TradingView gives them. */
export const TRADINGVIEW_WIDGETS = [
  'advanced-chart',
  'symbol-overview',
  'mini-symbol-overview',
  'symbol-info',
  'technical-analysis',
  'ticker-tape',
  'tickers',
  'market-overview',
  'market-quotes',
  'screener',
  'stock-heatmap',
  'crypto-coins-heatmap',
  'forex-cross-rates',
  'forex-heat-map',
  'events',
  'timeline',
  'financials',
  'company-profile'
] as const

/** The iframe URL the official embed script builds: the widget's config travels
 *  JSON-encoded in the fragment. */
export function tradingViewWidgetUrl(widget: (typeof TRADINGVIEW_WIDGETS)[number], config: Record<string, unknown>, locale = 'en'): string {
  return `${TRADINGVIEW_EMBED_BASE}${widget}/?locale=${encodeURIComponent(locale)}#${encodeURIComponent(JSON.stringify(config))}`
}

export const tradingview: MarketProvider = openDataProvider({
  id: 'tradingview',
  name: 'TradingView',
  description:
    "TradingView's official embeddable widgets (keyless, free, TradingView-branded): live charts, quotes, screeners, heatmaps, economic calendar and news. TradingView has no data API — show a widget, do not scrape it. Build the iframe URL like TradingView's embed script: " +
    `${TRADINGVIEW_EMBED_BASE}<widget>/?locale=en#<encodeURIComponent(JSON.stringify(config))> and show it with ctx.embed.web(url). ` +
    `Widgets: ${TRADINGVIEW_WIDGETS.join(', ')}. ` +
    "Config examples — advanced-chart: { symbol: 'NASDAQ:AAPL', interval: 'D', theme: 'dark', style: '1', timezone: 'Etc/UTC', autosize: true, allow_symbol_change: true }; " +
    "ticker-tape: { symbols: [{ proName: 'FOREXCOM:SPXUSD', title: 'S&P 500' }, { proName: 'BITSTAMP:BTCUSD', title: 'Bitcoin' }], colorTheme: 'dark', displayMode: 'adaptive' }; " +
    "events (economic calendar): { colorTheme: 'dark', importanceFilter: '0,1', countryFilter: 'us,eu' }; timeline (news): { feedMode: 'symbol', symbol: 'NASDAQ:AAPL', colorTheme: 'dark' }. " +
    'Symbols are EXCHANGE:TICKER as on tradingview.com. Keep the TradingView attribution the widget shows. The widget cannot be read from code (no prices come back): for numbers use a data connector.'
})

export const FINANCE_EXTRA_PROVIDERS: Record<string, MarketProvider> = { looker, revolut, bloomberg, morningstar, fidelity, tradingview }
