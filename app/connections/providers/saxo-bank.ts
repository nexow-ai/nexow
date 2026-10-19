// Saxo Bank — global multi-asset broker via the Saxo OpenAPI
// (gateway.saxobank.com): FX candles, portfolio balances, positions and order
// routing.
//
// Saxo's real auth is an OAuth2 code flow, but the developer portal hands out
// a 24-HOUR token for the SIM environment with one click — so v1 keeps the
// honest, simple shape: the user pastes that token (the connection's apiKey)
// and every call rides `Authorization: Bearer` through the Nitro proxy at
// /api/connections/saxo-bank. Saxo's gateway serves no CORS headers for our
// origin (verified by probe), so the venue is proxy-only regardless (see
// DIRECT_BLOCKED_VENUES recommendation). Environments: demo → /sim/openapi,
// live → /openapi (a live token comes from a real OAuth app).
//
// Saxo addresses instruments by numeric UIC, not symbol. The adapter resolves
// 'EURUSD' → Uic once via /ref/v1/instruments (exact-symbol match preferred)
// and caches it per environment — Uics are stable identifiers. v1 keeps the
// data surface FX-focused (AssetType=FxSpot), the widest SIM-available set.
//
// Saxo throttles per app/session (429 + X-RateLimit-* headers); poll cadences
// below are deliberately conservative and the poll loop backs off on 429.

import type { AccountSummary, Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** The one asset type v1 serves — FX spot, the widest SIM-available set. */
const ASSET_TYPE = 'FxSpot'

// ---------------------------------------------------------------------------
// Pure mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** EUR/USD, eur_usd, EUR-USD -> EURUSD ; Saxo FX symbols are concatenated. */
export function saxoSymbol(symbol: string): string {
  return (symbol || 'EURUSD').trim().toUpperCase().replace(/[/\-_\s]/g, '')
}

/** Common interval string -> Saxo chart Horizon (bar length in MINUTES). Saxo
 *  only accepts fixed horizons; unmapped input falls back to 60 (1h). */
const HORIZON_MAP: Record<string, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '2h': 120,
  '4h': 240,
  '8h': 480,
  '1d': 1440,
  '1w': 10080,
  '1M': 43200
}

export function saxoHorizon(interval?: string): number {
  return HORIZON_MAP[(interval || '1h').trim()] ?? 60
}

/** Rough poll cadence (ms) for live candles — conservative, Saxo throttles. */
export function saxoPollMs(interval?: string): number {
  const h = saxoHorizon(interval)
  if (h <= 5) return 10_000
  if (h <= 60) return 20_000
  return 30_000
}

/** One bar from GET /chart/v3/charts. FX comes as bid/ask OHLC; other asset
 *  types as plain OHLC + Volume. */
export interface SaxoChartSample {
  Time?: string
  Open?: number
  High?: number
  Low?: number
  Close?: number
  Volume?: number
  OpenBid?: number
  HighBid?: number
  LowBid?: number
  CloseBid?: number
  OpenAsk?: number
  HighAsk?: number
  LowAsk?: number
  CloseAsk?: number
}

/** Map chart samples to ascending Candles: plain OHLC when present, else the
 *  bid/ask mid per field (FX has no traded volume — 0). Drops bad rows. */
export function mapSaxoCandles(samples: SaxoChartSample[] | undefined): Candle[] {
  const mid = (bid: number | undefined, ask: number | undefined) => (numOr(bid, 0) + numOr(ask, 0)) / 2
  return (samples ?? [])
    .map((s) =>
      toCandle({
        time: s.Time ? Math.floor(Date.parse(s.Time) / 1000) : Number.NaN,
        open: s.Open ?? mid(s.OpenBid, s.OpenAsk),
        high: s.High ?? mid(s.HighBid, s.HighAsk),
        low: s.Low ?? mid(s.LowBid, s.LowAsk),
        close: s.Close ?? mid(s.CloseBid, s.CloseAsk),
        volume: s.Volume
      })
    )
    .filter((c): c is Candle => c !== null)
}

/** One instrument row from GET /ref/v1/instruments. */
export interface SaxoInstrumentRow {
  Identifier?: number
  Symbol?: string
  AssetType?: string
  Description?: string
}

/** Pick the instrument a keyword search meant: exact Symbol match first (the
 *  search is fuzzy — 'EURUSD' also returns EURUSD forwards etc.), else the
 *  first row. Returns undefined when the list is empty. */
export function pickSaxoInstrument(rows: SaxoInstrumentRow[] | undefined, symbol: string): SaxoInstrumentRow | undefined {
  const list = rows ?? []
  return list.find((r) => (r.Symbol || '').toUpperCase() === symbol.toUpperCase() && r.Identifier != null) ?? list[0]
}

/** Build a Saxo order request. `ManualOrder` is Saxo's required order-origin
 *  flag; Amount is the absolute size with direction in BuySell. Throws on zero
 *  units or a priceless limit. */
export function saxoOrderBody(
  params: OrderParams,
  opts: { uic: number; accountKey: string; assetType?: string }
): Record<string, unknown> {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const body: Record<string, unknown> = {
    Uic: opts.uic,
    AssetType: opts.assetType ?? ASSET_TYPE,
    BuySell: params.units > 0 ? 'Buy' : 'Sell',
    Amount: Math.abs(params.units),
    OrderType: isLimit ? 'Limit' : 'Market',
    ManualOrder: true,
    AccountKey: opts.accountKey,
    OrderDuration: { DurationType: isLimit ? 'GoodTillCancel' : 'DayOrder' }
  }
  if (isLimit) body.OrderPrice = params.price
  return body
}

/** The order-placement response: an OrderId on acceptance; rejections arrive
 *  as HTTP errors (handled by the transport), so no id here means unknown. */
export function mapSaxoOrder(res: { OrderId?: string | number } | undefined, symbol: string, units: number): OrderResult {
  const orderId = res?.OrderId != null ? String(res.OrderId) : undefined
  return { provider: 'saxo_bank', status: orderId ? 'pending' : 'unknown', orderId, instrument: symbol, units }
}

/** One row from GET /port/v1/positions/me?FieldGroups=... */
export interface SaxoPositionRow {
  PositionBase?: {
    Amount?: number
    OpenPrice?: number
    Uic?: number
    AssetType?: string
    AccountKey?: string
    CanBeClosed?: boolean
  }
  PositionView?: {
    ProfitLossOnTrade?: number
    CurrentPrice?: number
  }
  DisplayAndFormat?: {
    Symbol?: string
    Description?: string
    Currency?: string
  }
}

/** Map a Saxo position to the normalized Position. Amount is signed (negative
 *  = short); ProfitLossOnTrade is Saxo's own unrealized trade P/L. */
export function mapSaxoPosition(row: SaxoPositionRow): Position {
  const base = row.PositionBase ?? {}
  const units = numOr(base.Amount, 0)
  return {
    provider: 'saxo_bank',
    symbol: String(row.DisplayAndFormat?.Symbol ?? base.Uic ?? ''),
    units,
    side: units > 0 ? 'long' : units < 0 ? 'short' : 'flat',
    averagePrice: numOr(base.OpenPrice, 0),
    unrealizedPL: numOr(row.PositionView?.ProfitLossOnTrade, 0),
    realizedPL: 0,
    marginUsed: 0
  }
}

// ---------------------------------------------------------------------------
// Transport — everything goes through the Nitro proxy (bearer added there).
// ---------------------------------------------------------------------------

function saxoEnv(meta: Record<string, string> | undefined): 'practice' | 'live' {
  return meta?.environment === 'live' ? 'live' : 'practice'
}

function fetchStatus(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e?.status ?? e?.statusCode ?? e?.response?.status
}

/** Saxo 401s come back with an EMPTY body (verified by probe), so the readable
 *  explanation — including the 24h SIM token expiry — has to come from us. */
function readableSaxoAuthError(environment: 'practice' | 'live'): Error {
  const hint =
    environment === 'practice'
      ? ' SIM tokens from the developer portal expire after 24 hours — mint a fresh one and reconnect.'
      : ' Check that the token belongs to the LIVE environment and has not expired.'
  return new Error(`Saxo rejected this access token (401).${hint}`)
}

async function saxoFetch(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  const environment = saxoEnv(conn.meta)
  try {
    return await $fetch<unknown>('/api/connections/saxo-bank', {
      method: 'POST',
      body: {
        apiKey: conn.apiKey,
        environment,
        path: opts.path,
        query: opts.query,
        method: opts.method ?? 'GET',
        body: opts.body
      }
    })
  } catch (err) {
    if (fetchStatus(err) === 401) throw readableSaxoAuthError(environment)
    throw err
  }
}

// Symbol → { uic } resolution, cached per environment. Uics are stable
// instrument identifiers, and re-searching on every candle poll would triple
// request volume against Saxo's throttler.
const uicCache = new Map<string, number>()

async function resolveUic(conn: ProviderConnection, symbol: string): Promise<number> {
  const key = `${saxoEnv(conn.meta)}:${ASSET_TYPE}:${symbol}`
  const hit = uicCache.get(key)
  if (hit) return hit
  const res = (await saxoFetch(conn, {
    path: '/ref/v1/instruments',
    query: { Keywords: symbol, AssetTypes: ASSET_TYPE }
  })) as { Data?: SaxoInstrumentRow[] }
  const row = pickSaxoInstrument(res.Data, symbol)
  if (row?.Identifier == null) throw new Error(`Saxo has no ${ASSET_TYPE} instrument ${symbol}`)
  uicCache.set(key, row.Identifier)
  return row.Identifier
}

async function saxoCandles(conn: ProviderConnection, params: DataParams, count: number): Promise<Candle[]> {
  const symbol = saxoSymbol(params.symbol)
  const uic = await resolveUic(conn, symbol)
  const res = (await saxoFetch(conn, {
    path: '/chart/v3/charts',
    query: { AssetType: ASSET_TYPE, Uic: uic, Horizon: saxoHorizon(params.interval), Count: count, Mode: 'UpTo' }
  })) as { Data?: SaxoChartSample[] }
  return mapSaxoCandles(res.Data)
}

/** ClientKey from /port/v1/users/me — required alongside AccountKey by the
 *  per-account balances read. Cheap call, no caching complexity. */
async function saxoClientKey(conn: ProviderConnection): Promise<string> {
  const res = (await saxoFetch(conn, { path: '/port/v1/users/me' })) as { ClientKey?: string }
  if (!res?.ClientKey) throw new Error('Could not read the Saxo user — reconnect the provider')
  return res.ClientKey
}

async function saxoPositions(conn: ProviderConnection): Promise<SaxoPositionRow[]> {
  const res = (await saxoFetch(conn, {
    path: '/port/v1/positions/me',
    query: { FieldGroups: 'PositionBase,PositionView,DisplayAndFormat' }
  })) as { Data?: SaxoPositionRow[] }
  return res.Data ?? []
}

/** The AccountKey orders should target: the connection's selected account, or
 *  the credential's first account as a fallback. */
async function saxoAccountKey(conn: ProviderConnection): Promise<string> {
  if (conn.meta?.accountId) return conn.meta.accountId
  const res = (await saxoFetch(conn, { path: '/port/v1/accounts/me' })) as { Data?: { AccountKey?: string }[] }
  const key = res.Data?.[0]?.AccountKey
  if (!key) throw new Error('Saxo account not resolved — reconnect the provider')
  return key
}

export const saxoBank: MarketProvider = {
  id: 'saxo_bank',
  name: 'Saxo Bank',
  description:
    'Global multi-asset broker — FX candles, portfolio balances, positions and order routing via the Saxo OpenAPI (SIM environment with a 24h developer-portal token).',
  spec: {
    symbolFormat: 'concatenated FX pairs, uppercased (resolved to Saxo Uics internally)',
    symbolExamples: ['EURUSD', 'GBPJPY', 'XAUUSD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Simulation (SIM)' },
    { value: 'live', label: 'Live' }
  ],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    if (!apiKey) throw new Error('Saxo access token is required — mint a 24h SIM token on the developer portal')
    const conn: ProviderConnection = { providerId: 'saxo_bank', apiKey, meta: { ...meta, environment } }
    // /users/me is the cheapest authenticated read — the token check.
    await saxoClientKey(conn)
    const res = (await saxoFetch(conn, { path: '/port/v1/accounts/me' })) as {
      Data?: { AccountId?: string; AccountKey?: string; Currency?: string; DisplayName?: string }[]
    }
    // AccountKey (opaque) is what every later call needs, so it is the account
    // id; the human-readable AccountId stays in the label.
    const accounts: ConnectionAccount[] = (res.Data ?? [])
      .filter((a) => a.AccountKey)
      .map((a) => ({
        id: String(a.AccountKey),
        label: a.DisplayName || String(a.AccountId ?? a.AccountKey),
        currency: a.Currency
      }))
    if (!accounts.length) throw new Error('No Saxo accounts found for this token')
    return { environment, accounts }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Saxo Bank to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 1200) // Saxo caps Count at 1200
    return saxoCandles(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Saxo Bank to read account data')
    const accountKey = conn.meta?.accountId
    let balances: Record<string, number | string>
    if (accountKey) {
      const clientKey = await saxoClientKey(conn)
      balances = (await saxoFetch(conn, {
        path: '/port/v1/balances',
        query: { ClientKey: clientKey, AccountKey: accountKey }
      })) as Record<string, number | string>
    } else {
      balances = (await saxoFetch(conn, { path: '/port/v1/balances/me' })) as Record<string, number | string>
    }
    const open = numOr(balances.OpenPositionsCount, 0)
    return {
      provider: 'saxo_bank',
      accountId: String(accountKey ?? 'me'),
      currency: String(balances.Currency ?? 'USD'),
      balance: numOr(balances.CashBalance, 0),
      nav: numOr(balances.TotalValue, 0),
      unrealizedPL: numOr(balances.UnrealizedMarginProfitLoss, 0),
      realizedPL: 0,
      marginUsed: numOr(balances.MarginUsedByCurrentPositions, 0),
      marginAvailable: numOr(balances.MarginAvailableForTrading, 0),
      openPositionCount: open,
      openTradeCount: open
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Saxo Bank to read positions')
    return (await saxoPositions(conn)).map(mapSaxoPosition)
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Saxo Bank to trade')
    const symbol = saxoSymbol(params.symbol)
    const [uic, accountKey] = await Promise.all([resolveUic(conn, symbol), saxoAccountKey(conn)])
    const res = (await saxoFetch(conn, {
      method: 'POST',
      path: '/trade/v2/orders',
      body: saxoOrderBody(params, { uic, accountKey })
    })) as { OrderId?: string | number }
    return mapSaxoOrder(res, symbol, params.units)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Saxo Bank to trade')
    const symbol = saxoSymbol(params.symbol)
    // Saxo nets per instrument (in netting mode) — closing = the opposite
    // order for the held amount, addressed by the position's own Uic/account.
    const rows = await saxoPositions(conn)
    const row = rows.find((r) => {
      const mapped = mapSaxoPosition(r)
      return saxoSymbol(mapped.symbol) === symbol && mapped.units !== 0 && (!params.side || mapped.side === params.side)
    })
    const base = row?.PositionBase
    if (!row || !base?.Uic) {
      return { provider: 'saxo_bank', status: 'unknown', instrument: symbol, units: 0, reason: 'No open position to close' }
    }
    const units = numOr(base.Amount, 0)
    const accountKey = base.AccountKey || (await saxoAccountKey(conn))
    const res = (await saxoFetch(conn, {
      method: 'POST',
      path: '/trade/v2/orders',
      body: saxoOrderBody(
        { symbol, units: -units },
        { uic: base.Uic, accountKey, assetType: base.AssetType ?? ASSET_TYPE }
      )
    })) as { OrderId?: string | number }
    // Signed by the closing direction: selling a long is negative, covering a short positive.
    return mapSaxoOrder(res, symbol, -units)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Saxo Bank to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await saxoCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: saxoPollMs(params.interval),
      onError
    })
  }
}
