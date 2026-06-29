// The connector abstraction: each market-data provider maps its own API to the
// common Candle / DataParams shape so widgets can request data the same way from
// any connector — and mix providers in one widget to cross-reference markets.
//
// Provider methods run HOST-SIDE (never inside the widget iframe). The host holds
// the keys. Binance public data is keyless and CORS-friendly, so it calls the
// exchange directly; OANDA has no browser CORS, so it routes through the Nitro
// proxy at /api/connectors/oanda while the key still originates in the browser.

import type {
  AccountSummary,
  Candle,
  ClosePositionParams,
  DataParams,
  OrderParams,
  OrderResult,
  Position,
  ProviderSpec
} from './widgetContract'
import { fetchHistory as binanceHistory, subscribe as binanceSubscribe } from './marketData'
import {
  baseAssetOf,
  binanceOrderParams,
  binanceSymbol,
  mapBinanceOrderResult,
  marketForAccount,
  type BinanceMarket,
  type BinanceOrderResponse
} from './binance'
import type { ConnectionAccount, ConnectionScope } from './connectionTypes'

/** What a venue's `validate` resolves: the normalized environment plus every
 *  account the credential can reach (auto-discovered — never collapsed to one). */
export interface ValidateResult {
  environment?: 'practice' | 'live'
  accounts?: ConnectionAccount[]
}

/** A stored connection: the user's key + provider-specific metadata. */
export interface ProviderConnection {
  providerId: string
  apiKey: string
  meta?: Record<string, string>
}

/** A field the connect form should collect besides the API key. */
export interface ConnectField {
  key: string
  label: string
  type?: 'text' | 'select'
  placeholder?: string
  optional?: boolean
  options?: { label: string; value: string }[]
}

export interface MarketProvider {
  id: string
  name: string
  description: string
  /** Declarative, model-facing addressing spec (symbol format, intervals) used to
   *  build the codegen capability card. Omit for keyless/internal-only providers. */
  spec?: ProviderSpec
  /** Whether an API key is required before the provider can serve data. */
  requiresKey: boolean
  /** Extra fields (besides the API key) the connect form collects. */
  fields: ConnectField[]
  /** What a connection to this venue can do. First entry is the default scope. */
  scopes: ConnectionScope[]
  /** Demo/live environments this venue supports, if any. */
  environments?: { value: 'demo' | 'live'; label: string }[]
  /** Whether the venue supports holding multiple accounts. */
  multiAccount?: boolean
  /** Validate the key and discover what it can reach (environment + accounts).
   *  Throws with a human-readable message on invalid input. */
  validate?: (input: { apiKey: string; meta: Record<string, string> }) => Promise<ValidateResult>
  fetchHistory: (params: DataParams, conn: ProviderConnection | null) => Promise<Candle[]>
  subscribe: (params: DataParams, conn: ProviderConnection | null, cb: (c: Candle) => void) => () => void
  /** Account summary (balance/NAV/margin/P&L). Present only for brokers that expose it. */
  fetchAccount?: (conn: ProviderConnection | null) => Promise<AccountSummary>
  /** Open positions. Present only for brokers that expose it. */
  fetchPositions?: (conn: ProviderConnection | null) => Promise<Position[]>
  /** Place a real order. Present only for brokers that support trading. */
  placeOrder?: (params: OrderParams, conn: ProviderConnection | null) => Promise<OrderResult>
  /** Close an open position. Present only for brokers that support trading. */
  closePosition?: (params: ClosePositionParams, conn: ProviderConnection | null) => Promise<OrderResult>
}

// ---------------------------------------------------------------------------
// Binance — crypto spot + USD-M futures. Public market data stays keyless (the
// Phase-1 source); account/trading endpoints are SIGNED and routed through the
// Nitro proxy at /api/connectors/binance (HMAC signing happens server-side).
// One connection can hold a Spot key-pair and a USD-M Futures key-pair; each
// market the keys reach is discovered as an account ('spot' / 'usdm') the widget
// targets via the `account` selector — exactly like OANDA's multi-account model.
// ---------------------------------------------------------------------------

interface BinanceSpotBalance {
  asset: string
  free: string
  locked: string
}
interface BinanceSpotAccount {
  balances?: BinanceSpotBalance[]
}
interface BinanceFuturesAccount {
  totalWalletBalance?: string
  totalMarginBalance?: string
  totalUnrealizedProfit?: string
  totalPositionInitialMargin?: string
  availableBalance?: string
  positions?: { positionAmt?: string }[]
}
interface BinanceFuturesPosition {
  symbol: string
  positionAmt?: string
  entryPrice?: string
  unRealizedProfit?: string
  isolatedMargin?: string
  initialMargin?: string
}

// Quote stablecoins are cash, not holdings — excluded from spot pseudo-positions.
const BINANCE_STABLES = new Set(['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD'])

/** Pick the key-pair for a market: futures prefers its own pair, falling back to
 *  the primary key (the live case, where one key reaches both markets). */
function binanceCreds(conn: ProviderConnection, market: BinanceMarket): { apiKey: string; secret: string } {
  if (market === 'futures') {
    return {
      apiKey: conn.meta?.futuresApiKey || conn.apiKey,
      secret: conn.meta?.futuresSecret || conn.meta?.secret || ''
    }
  }
  return { apiKey: conn.apiKey, secret: conn.meta?.secret || '' }
}

/** Call the Nitro Binance proxy for one market (it signs with the secret key). */
async function binanceProxy(
  conn: ProviderConnection,
  market: BinanceMarket,
  opts: { method?: 'GET' | 'POST' | 'DELETE'; path: string; query?: Record<string, string | number> }
): Promise<unknown> {
  const { apiKey, secret } = binanceCreds(conn, market)
  return $fetch('/api/connectors/binance', {
    method: 'POST',
    body: {
      apiKey,
      secret,
      market,
      environment: conn.meta?.environment || 'practice',
      method: opts.method ?? 'GET',
      path: opts.path,
      query: opts.query ?? {},
      signed: true
    }
  })
}

/** Verify one (key, market) pair at connect time by hitting its account endpoint. */
async function binanceVerify(input: {
  apiKey: string
  secret: string
  market: BinanceMarket
  environment: 'practice' | 'live'
}): Promise<void> {
  await $fetch('/api/connectors/binance', {
    method: 'POST',
    body: {
      apiKey: input.apiKey,
      secret: input.secret,
      market: input.market,
      environment: input.environment,
      method: 'GET',
      path: input.market === 'futures' ? '/fapi/v2/account' : '/api/v3/account',
      query: {},
      signed: true
    }
  })
}

const binance: MarketProvider = {
  id: 'binance',
  name: 'Binance',
  description: 'Crypto spot + USD-M futures. Public market data is keyless; trading needs an API key.',
  spec: {
    symbolFormat: 'concatenated, no separator',
    symbolExamples: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d']
  },
  // Data stays keyless; a key is only needed to trade / read account data.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Testnet (demo)' },
    { value: 'live', label: 'Live' }
  ],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const secret = meta.secret || ''
    const futApiKey = meta.futuresApiKey || apiKey
    const futSecret = meta.futuresSecret || secret
    if (!secret && !meta.futuresSecret) throw new Error('Binance secret key is required')

    // Empirically discover which markets the supplied keys reach on this network:
    // one live key often reaches both, while testnet uses a separate key per market.
    const accounts: ConnectionAccount[] = []
    let lastErr: unknown
    if (apiKey && secret) {
      try {
        await binanceVerify({ apiKey, secret, market: 'spot', environment })
        accounts.push({ id: 'spot', label: 'Spot', currency: 'USDT' })
      } catch (e) {
        lastErr = e
      }
    }
    if (futApiKey && futSecret) {
      try {
        await binanceVerify({ apiKey: futApiKey, secret: futSecret, market: 'futures', environment })
        accounts.push({ id: 'usdm', label: 'USD-M Futures', currency: 'USDT' })
      } catch (e) {
        lastErr = e
      }
    }
    if (!accounts.length) {
      throw new Error(lastErr instanceof Error ? lastErr.message : 'Invalid Binance API credentials')
    }
    return { environment, accounts }
  },
  fetchHistory: (params) => binanceHistory(params),
  subscribe: (params, _conn, cb) => binanceSubscribe(params, cb),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Binance to read account data')
    const market = marketForAccount(conn.meta?.accountId)
    if (market === 'futures') {
      const res = (await binanceProxy(conn, 'futures', { path: '/fapi/v2/account' })) as BinanceFuturesAccount
      const open = (res.positions ?? []).filter((p) => Number(p.positionAmt ?? 0) !== 0).length
      return {
        provider: 'binance',
        accountId: 'usdm',
        currency: 'USDT',
        balance: Number(res.totalWalletBalance ?? 0),
        nav: Number(res.totalMarginBalance ?? 0),
        unrealizedPL: Number(res.totalUnrealizedProfit ?? 0),
        realizedPL: 0,
        marginUsed: Number(res.totalPositionInitialMargin ?? 0),
        marginAvailable: Number(res.availableBalance ?? 0),
        openPositionCount: open,
        openTradeCount: open
      }
    }
    // Spot has no margin/NAV concept; surface the USDT cash balance and count the
    // non-stable assets held (best-effort — documented in the venue brief).
    const res = (await binanceProxy(conn, 'spot', { path: '/api/v3/account' })) as BinanceSpotAccount
    const balances = res.balances ?? []
    const usdt = balances.find((b) => b.asset === 'USDT')
    const free = Number(usdt?.free ?? 0)
    const cash = free + Number(usdt?.locked ?? 0)
    const held = balances.filter((b) => !BINANCE_STABLES.has(b.asset) && Number(b.free) + Number(b.locked) > 0)
    return {
      provider: 'binance',
      accountId: 'spot',
      currency: 'USDT',
      balance: cash,
      nav: cash,
      unrealizedPL: 0,
      realizedPL: 0,
      marginUsed: 0,
      marginAvailable: free,
      openPositionCount: held.length,
      openTradeCount: 0
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Binance to read positions')
    const market = marketForAccount(conn.meta?.accountId)
    if (market === 'futures') {
      const res = (await binanceProxy(conn, 'futures', {
        path: '/fapi/v2/positionRisk'
      })) as BinanceFuturesPosition[]
      return (res ?? [])
        .filter((p) => Number(p.positionAmt ?? 0) !== 0)
        .map((p) => {
          const units = Number(p.positionAmt ?? 0)
          const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
          return {
            provider: 'binance',
            symbol: p.symbol,
            units,
            side,
            averagePrice: Number(p.entryPrice ?? 0),
            unrealizedPL: Number(p.unRealizedProfit ?? 0),
            realizedPL: 0,
            marginUsed: Number(p.isolatedMargin ?? p.initialMargin ?? 0)
          }
        })
    }
    // Spot: non-stable holdings as long pseudo-positions (entry price unknown).
    const res = (await binanceProxy(conn, 'spot', { path: '/api/v3/account' })) as BinanceSpotAccount
    return (res.balances ?? [])
      .map((b) => ({ asset: b.asset, qty: Number(b.free) + Number(b.locked) }))
      .filter((b) => b.qty > 0 && !BINANCE_STABLES.has(b.asset))
      .map((b) => ({
        provider: 'binance',
        symbol: `${b.asset}USDT`,
        units: b.qty,
        side: 'long' as const,
        averagePrice: 0,
        unrealizedPL: 0,
        realizedPL: 0,
        marginUsed: 0
      }))
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Binance to trade')
    const market = marketForAccount(conn.meta?.accountId)
    const query = binanceOrderParams(params)
    const path = market === 'futures' ? '/fapi/v1/order' : '/api/v3/order'
    const res = (await binanceProxy(conn, market, { method: 'POST', path, query })) as BinanceOrderResponse
    return mapBinanceOrderResult(res)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Binance to trade')
    const market = marketForAccount(conn.meta?.accountId)
    const symbol = binanceSymbol(params.symbol)
    if (market === 'futures') {
      const positions = (await binanceProxy(conn, 'futures', {
        path: '/fapi/v2/positionRisk',
        query: { symbol }
      })) as BinanceFuturesPosition[]
      const pos = (positions ?? []).find((p) => p.symbol === symbol && Number(p.positionAmt ?? 0) !== 0)
      if (!pos) throw new Error(`No open Binance futures position for ${symbol}`)
      const amt = Number(pos.positionAmt ?? 0)
      const res = (await binanceProxy(conn, 'futures', {
        method: 'POST',
        path: '/fapi/v1/order',
        query: {
          symbol,
          side: amt > 0 ? 'SELL' : 'BUY',
          type: 'MARKET',
          quantity: Math.abs(amt),
          reduceOnly: 'true'
        }
      })) as BinanceOrderResponse
      return mapBinanceOrderResult(res)
    }
    // Spot: closing a "position" means market-selling the full free base balance.
    const account = (await binanceProxy(conn, 'spot', { path: '/api/v3/account' })) as BinanceSpotAccount
    const base = baseAssetOf(symbol)
    const qty = Number((account.balances ?? []).find((b) => b.asset === base)?.free ?? 0)
    if (!(qty > 0)) throw new Error(`No ${base} balance to close on Binance spot`)
    const res = (await binanceProxy(conn, 'spot', {
      method: 'POST',
      path: '/api/v3/order',
      query: { symbol, side: 'SELL', type: 'MARKET', quantity: qty }
    })) as BinanceOrderResponse
    return mapBinanceOrderResult(res)
  }
}

// ---------------------------------------------------------------------------
// OANDA — forex / metals / CFDs. Routed through the Nitro proxy for CORS.
// ---------------------------------------------------------------------------

/** EUR/USD, eurusd, EUR-USD -> EUR_USD ; passes through already-underscored. */
function oandaInstrument(symbol: string): string {
  const s = (symbol || 'EUR_USD').trim().toUpperCase()
  if (s.includes('_')) return s.replace(/[\/\-\s]/g, '_')
  const cleaned = s.replace(/[\/\-\s]/g, '')
  if (cleaned.length === 6) return `${cleaned.slice(0, 3)}_${cleaned.slice(3)}`
  return cleaned
}

/** Common interval string -> OANDA CandlestickGranularity. */
function oandaGranularity(interval?: string): string {
  const map: Record<string, string> = {
    '1m': 'M1',
    '2m': 'M2',
    '5m': 'M5',
    '10m': 'M10',
    '15m': 'M15',
    '30m': 'M30',
    '1h': 'H1',
    '2h': 'H2',
    '4h': 'H4',
    '6h': 'H6',
    '8h': 'H8',
    '12h': 'H12',
    '1d': 'D',
    '1w': 'W',
    '1M': 'M'
  }
  return map[(interval || '1h').trim()] ?? 'H1'
}

/** Rough poll cadence (ms) for live candles, by granularity. */
function oandaPollMs(interval?: string): number {
  const g = oandaGranularity(interval)
  if (g.startsWith('S') || g === 'M1' || g === 'M2') return 2000
  if (g.startsWith('M')) return 5000
  return 15000
}

interface OandaCandle {
  time: string
  mid?: { o: string; h: string; l: string; c: string }
  volume?: number
  complete?: boolean
}

interface OandaPositionSide {
  units?: string
  averagePrice?: string
}

interface OandaPosition {
  instrument: string
  pl?: string
  unrealizedPL?: string
  marginUsed?: string
  long?: OandaPositionSide
  short?: OandaPositionSide
}

// OANDA transport. By default every OANDA call goes through the Nitro proxy (the
// key transits our server, never persisted). As a flag-gated EXPERIMENT we can
// instead hit OANDA straight from the browser: its v20 endpoints reflect the page
// origin and whitelist Authorization/Content-Type/Accept-Datetime-Format in the
// CORS preflight, so no proxy is needed for cross-origin reads OR writes. The
// proxy stays the default and the fallback — flip nexow:oanda-direct on (see
// connectorDirectEnabled) only to verify that browser-direct works.
// Trade-off when on: the bearer token rides browser→OANDA directly instead of
// browser→our server→OANDA. The token already lives in browser IndexedDB (BYOK,
// the user's own key), so this doesn't change where the secret is exposed.
const OANDA_HOSTS: Record<'practice' | 'live', string> = {
  practice: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com'
}

/** Venues whose CORS lets the browser call them directly, mapping each venue id
 *  (the registry/catalog id) → the short flag key used in localStorage as
 *  `nexow:<key>-direct`. Binance is absent on purpose: its signed spot REST has no
 *  CORS and its proxy keeps the HMAC secret server-side, so it stays proxy-only.
 *  Design + per-venue CORS matrix + how to add one: docs/browser-direct-connectors.md */
export const DIRECT_FLAG_KEYS = { oanda: 'oanda', alpaca: 'alpaca', alpha_vantage: 'av' } as const
export type DirectFlagKey = (typeof DIRECT_FLAG_KEYS)[keyof typeof DIRECT_FLAG_KEYS]

/** Per-venue browser-direct toggle (EXPERIMENT). When set, that venue's calls
 *  skip the Nitro proxy and hit the venue's API straight from the browser. The
 *  connections UI writes these same keys (see useConnectorDirect); this is the
 *  synchronous read on the hot request path, so it stays a plain helper. Because
 *  it reads localStorage live, a UI toggle takes effect on the next request.
 *    localStorage.setItem('nexow:oanda-direct', '1')   // on
 *    localStorage.removeItem('nexow:oanda-direct')     // off
 *  Exported for tests that guard the default-off (proxy) invariant. */
export function connectorDirectEnabled(venue: DirectFlagKey): boolean {
  if (!import.meta.client) return false
  try {
    return localStorage.getItem(`nexow:${venue}-direct`) === '1'
  } catch {
    return false
  }
}

/** Reach OANDA either browser-direct (flag on) or via the Nitro proxy (default).
 *  Both modes resolve to the SAME OANDA JSON, so every caller stays unchanged. */
async function oandaFetch(
  auth: { apiKey: string; environment: 'practice' | 'live' },
  opts: { method?: 'GET' | 'POST' | 'PUT'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  const method = opts.method ?? 'GET'
  if (connectorDirectEnabled('oanda')) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(opts.query ?? {})) qs.set(k, String(v))
    const url = `${OANDA_HOSTS[auth.environment]}${opts.path}${qs.toString() ? `?${qs}` : ''}`
    return $fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${auth.apiKey}`,
        'Content-Type': 'application/json',
        'Accept-Datetime-Format': 'RFC3339'
      },
      body: method === 'GET' ? undefined : (opts.body ?? {})
    })
  }
  // Default: forward through the stateless Nitro proxy (it adds the headers).
  return $fetch('/api/connectors/oanda', {
    method: 'POST',
    body: { apiKey: auth.apiKey, environment: auth.environment, path: opts.path, query: opts.query, method, body: opts.body }
  })
}

/** A connection's OANDA auth (env already normalized to practice/live upstream). */
function oandaAuth(conn: ProviderConnection): { apiKey: string; environment: 'practice' | 'live' } {
  return { apiKey: conn.apiKey, environment: conn.meta?.environment === 'live' ? 'live' : 'practice' }
}

/** Read from OANDA (GET) — candles, account, positions. */
async function oandaProxy(
  conn: ProviderConnection,
  path: string,
  query: Record<string, string | number>
): Promise<unknown> {
  return oandaFetch(oandaAuth(conn), { path, query })
}

/** Write (POST/PUT) to OANDA — orders, position close, etc. */
async function oandaWrite(
  conn: ProviderConnection,
  method: 'POST' | 'PUT',
  path: string,
  reqBody: unknown
): Promise<Record<string, unknown>> {
  return oandaFetch(oandaAuth(conn), { method, path, body: reqBody }) as Promise<Record<string, unknown>>
}

interface OandaTxn {
  id?: string
  instrument?: string
  units?: string
  price?: string
  reason?: string
  tradeOpened?: { tradeID?: string }
}

function mapOandaOrderResult(res: Record<string, unknown>): OrderResult {
  const fill = res.orderFillTransaction as OandaTxn | undefined
  const cancel = res.orderCancelTransaction as OandaTxn | undefined
  const create = res.orderCreateTransaction as OandaTxn | undefined
  if (fill) {
    return {
      provider: 'oanda',
      status: 'filled',
      orderId: create?.id,
      tradeId: fill.tradeOpened?.tradeID,
      instrument: String(fill.instrument ?? create?.instrument ?? ''),
      units: Number(fill.units ?? 0),
      price: fill.price != null ? Number(fill.price) : undefined
    }
  }
  if (cancel) {
    return {
      provider: 'oanda',
      status: 'cancelled',
      orderId: create?.id,
      instrument: String(create?.instrument ?? ''),
      units: Number(create?.units ?? 0),
      reason: cancel.reason
    }
  }
  // Order accepted but not yet filled (e.g. a resting limit order).
  return {
    provider: 'oanda',
    status: create ? 'pending' : 'unknown',
    orderId: create?.id,
    instrument: String(create?.instrument ?? ''),
    units: Number(create?.units ?? 0)
  }
}

function mapOandaCandles(candles: OandaCandle[]): Candle[] {
  return candles
    .filter((c) => c.mid)
    .map((c) => ({
      time: Math.floor(Date.parse(c.time) / 1000),
      open: Number(c.mid!.o),
      high: Number(c.mid!.h),
      low: Number(c.mid!.l),
      close: Number(c.mid!.c),
      volume: Number(c.volume ?? 0)
    }))
}

async function oandaCandles(conn: ProviderConnection, params: DataParams, count: number): Promise<Candle[]> {
  const accountId = conn.meta?.accountId
  if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
  const instrument = oandaInstrument(params.symbol)
  const res = (await oandaProxy(conn, `/v3/accounts/${accountId}/instruments/${instrument}/candles`, {
    granularity: oandaGranularity(params.interval),
    count,
    price: 'M'
  })) as { candles?: OandaCandle[] }
  return mapOandaCandles(res.candles ?? [])
}

const oanda: MarketProvider = {
  id: 'oanda',
  name: 'OANDA',
  description: 'Forex, metals and CFD candles via the OANDA v20 API.',
  spec: {
    symbolFormat: 'underscored pairs',
    symbolExamples: ['EUR_USD', 'GBP_JPY', 'XAU_USD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  requiresKey: true,
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Practice (fxpractice)' },
    { value: 'live', label: 'Live (fxtrade)' }
  ],
  multiAccount: true,
  fields: [
    {
      key: 'environment',
      label: 'Environment',
      type: 'select',
      options: [
        { label: 'Practice (fxpractice)', value: 'practice' },
        { label: 'Live (fxtrade)', value: 'live' }
      ]
    }
  ],
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    // A single OANDA token can reach MANY accounts; GET /v3/accounts lists them
    // all (and doubles as the token check). We auto-attach every one.
    const res = (await oandaFetch(
      { apiKey, environment },
      { path: '/v3/accounts', query: {} }
    )) as { accounts?: { id: string }[] }
    const ids = (res.accounts ?? []).map((a) => a.id).filter(Boolean)
    if (!ids.length) throw new Error('No OANDA accounts found for this token')
    // Enrich each with its alias/currency from /summary so accounts are
    // recognizable in the UI. Tolerate a per-account failure (fall back to id).
    const accounts: ConnectionAccount[] = await Promise.all(
      ids.map(async (id) => {
        try {
          const sum = (await oandaFetch(
            { apiKey, environment },
            { path: `/v3/accounts/${id}/summary`, query: {} }
          )) as { account?: { alias?: string; currency?: string } }
          const a = sum.account
          return { id, label: a?.alias || id, currency: a?.currency }
        } catch {
          return { id, label: id }
        }
      })
    )
    return { environment, accounts }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect OANDA to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return oandaCandles(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect OANDA to read account data')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
    const res = (await oandaProxy(conn, `/v3/accounts/${accountId}/summary`, {})) as {
      account: Record<string, string | number>
    }
    const a = res.account
    return {
      provider: 'oanda',
      accountId: String(a.id),
      currency: String(a.currency),
      balance: Number(a.balance),
      nav: Number(a.NAV),
      unrealizedPL: Number(a.unrealizedPL),
      realizedPL: Number(a.pl),
      marginUsed: Number(a.marginUsed ?? 0),
      marginAvailable: Number(a.marginAvailable ?? 0),
      openPositionCount: Number(a.openPositionCount ?? 0),
      openTradeCount: Number(a.openTradeCount ?? 0)
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect OANDA to read positions')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
    const res = (await oandaProxy(conn, `/v3/accounts/${accountId}/openPositions`, {})) as {
      positions?: OandaPosition[]
    }
    return (res.positions ?? []).map((p) => {
      const longUnits = Number(p.long?.units ?? 0)
      const shortUnits = Number(p.short?.units ?? 0) // negative for shorts
      const units = longUnits + shortUnits
      const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
      const averagePrice =
        units > 0 ? Number(p.long?.averagePrice ?? 0) : units < 0 ? Number(p.short?.averagePrice ?? 0) : 0
      return {
        provider: 'oanda',
        symbol: p.instrument,
        units,
        side,
        averagePrice,
        unrealizedPL: Number(p.unrealizedPL ?? 0),
        realizedPL: Number(p.pl ?? 0),
        marginUsed: Number(p.marginUsed ?? 0)
      }
    })
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect OANDA to trade')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
    if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
    const isLimit = params.type === 'limit'
    if (isLimit && !params.price) throw new Error('Limit orders require a price')
    const order: Record<string, unknown> = {
      type: isLimit ? 'LIMIT' : 'MARKET',
      instrument: oandaInstrument(params.symbol),
      units: String(Math.trunc(params.units)),
      timeInForce: params.tif || (isLimit ? 'GTC' : 'FOK'),
      positionFill: 'DEFAULT'
    }
    if (isLimit) order.price = String(params.price)
    if (params.takeProfit) order.takeProfitOnFill = { price: String(params.takeProfit) }
    if (params.stopLoss) order.stopLossOnFill = { price: String(params.stopLoss) }
    const res = await oandaWrite(conn, 'POST', `/v3/accounts/${accountId}/orders`, { order })
    return mapOandaOrderResult(res)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect OANDA to trade')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('OANDA account not resolved — reconnect the provider')
    const instrument = oandaInstrument(params.symbol)
    const reqBody: Record<string, string> = {}
    if (!params.side || params.side === 'long') reqBody.longUnits = 'ALL'
    if (!params.side || params.side === 'short') reqBody.shortUnits = 'ALL'
    const res = await oandaWrite(conn, 'PUT', `/v3/accounts/${accountId}/positions/${instrument}/close`, reqBody)
    // Close responses carry long/short order-fill transactions; surface the first fill.
    const fill = (res.longOrderFillTransaction || res.shortOrderFillTransaction) as OandaTxn | undefined
    return {
      provider: 'oanda',
      status: fill ? 'filled' : 'unknown',
      tradeId: fill?.tradeOpened?.tradeID,
      instrument,
      units: Number(fill?.units ?? 0),
      price: fill?.price != null ? Number(fill.price) : undefined
    }
  },
  subscribe(params, conn, cb) {
    if (!conn) throw new Error('Connect OANDA to use this data')
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const poll = async () => {
      if (stopped) return
      try {
        const candles = await oandaCandles(conn, params, 2)
        const last = candles[candles.length - 1]
        if (last && !stopped) cb(last)
      } catch {
        // transient poll error — keep trying
      }
      if (!stopped) timer = setTimeout(poll, oandaPollMs(params.interval))
    }
    void poll()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }
}

// ---------------------------------------------------------------------------
// Alpaca — US equities + crypto, data and trading. Routed through the Nitro
// proxy (no browser CORS). Two-secret auth: the key id rides as apiKey, the
// secret rides in meta.apiSecret (toRuntimeConn funnels every non-apiKey
// credential into meta). Trading is single-account, so no accountId in paths.
// ---------------------------------------------------------------------------

/** Crypto symbols carry a separator (BTC/USD, BTC-USD); equities do not (AAPL). */
function isCryptoSymbol(symbol: string): boolean {
  return /[/-]/.test(symbol || '')
}

/** Canonical Alpaca symbol: BTC-USD -> BTC/USD for crypto; AAPL passes through. */
function alpacaSymbol(symbol: string): string {
  const s = (symbol || '').trim().toUpperCase()
  return isCryptoSymbol(s) ? s.replace(/-/g, '/') : s
}

/** Common interval string -> Alpaca bar timeframe (1Min..1Month). */
function alpacaTimeframe(interval?: string): string {
  const map: Record<string, string> = {
    '1m': '1Min',
    '2m': '2Min',
    '5m': '5Min',
    '10m': '10Min',
    '15m': '15Min',
    '30m': '30Min',
    '1h': '1Hour',
    '2h': '2Hour',
    '4h': '4Hour',
    '6h': '6Hour',
    '8h': '8Hour',
    '12h': '12Hour',
    '1d': '1Day',
    '1w': '1Week',
    '1M': '1Month'
  }
  return map[(interval || '1m').trim()] ?? '1Min'
}

/** Rough poll cadence (ms) for live candles, by timeframe. */
function alpacaPollMs(interval?: string): number {
  const tf = alpacaTimeframe(interval)
  if (/Min$/.test(tf)) return parseInt(tf, 10) <= 2 ? 2000 : 5000
  return 15000
}

interface AlpacaBar {
  t: string
  o: number
  h: number
  l: number
  c: number
  v?: number
}

function mapAlpacaBars(bars: AlpacaBar[]): Candle[] {
  return bars.map((b) => ({
    time: Math.floor(Date.parse(b.t) / 1000),
    open: Number(b.o),
    high: Number(b.h),
    low: Number(b.l),
    close: Number(b.c),
    volume: Number(b.v ?? 0)
  }))
}

// Alpaca transport. Same flag-gated experiment as OANDA (see oandaFetch and
// connectorDirectEnabled / nexow:alpaca-direct): with the flag on, calls go
// straight to Alpaca from the browser, which serves `ACAO: *` and whitelists the
// two APCA auth headers on both its data and trading hosts (verified live).
// Note vs OANDA: the DATA host's preflight does NOT allow Content-Type, so we
// send it ONLY on writes (which hit the trading host, where it is allowed) —
// adding it to a data-host GET would fail the preflight.
const ALPACA_DATA_BASE = 'https://data.alpaca.markets'
const ALPACA_TRADING_BASE: Record<'practice' | 'live', string> = {
  practice: 'https://paper-api.alpaca.markets',
  live: 'https://api.alpaca.markets'
}

/** Reach Alpaca either browser-direct (flag on) or via the Nitro proxy (default).
 *  Both modes resolve to the SAME Alpaca JSON, so every caller stays unchanged. */
async function alpacaFetch(
  auth: { apiKey: string; apiSecret?: string; environment: 'practice' | 'live' },
  opts: {
    service: 'data' | 'trading'
    method?: 'GET' | 'POST' | 'DELETE'
    path: string
    query?: Record<string, string | number>
    body?: unknown
  }
): Promise<unknown> {
  const method = opts.method ?? 'GET'
  if (connectorDirectEnabled('alpaca')) {
    const base = opts.service === 'data' ? ALPACA_DATA_BASE : ALPACA_TRADING_BASE[auth.environment]
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(opts.query ?? {})) qs.set(k, String(v))
    const url = `${base}${opts.path}${qs.toString() ? `?${qs}` : ''}`
    const headers: Record<string, string> = {
      'APCA-API-KEY-ID': auth.apiKey,
      'APCA-API-SECRET-KEY': auth.apiSecret ?? '',
      Accept: 'application/json'
    }
    // Content-Type is only allowed on the trading host's preflight; attach it
    // solely when we actually send a body (writes never target the data host).
    if (method !== 'GET') headers['Content-Type'] = 'application/json'
    return $fetch(url, {
      method,
      headers,
      body: method === 'GET' ? undefined : (opts.body ?? {})
    })
  }
  // Default: forward through the stateless Nitro proxy (it adds the headers).
  return $fetch('/api/connectors/alpaca', {
    method: 'POST',
    body: {
      apiKey: auth.apiKey,
      apiSecret: auth.apiSecret,
      environment: auth.environment,
      service: opts.service,
      method,
      path: opts.path,
      query: opts.query,
      body: opts.body
    }
  })
}

/** A connection's Alpaca auth (key id + secret; env normalized to practice/live). */
function alpacaAuth(conn: ProviderConnection): { apiKey: string; apiSecret?: string; environment: 'practice' | 'live' } {
  return {
    apiKey: conn.apiKey,
    apiSecret: conn.meta?.apiSecret,
    environment: conn.meta?.environment === 'live' ? 'live' : 'practice'
  }
}

/** Read from Alpaca (`service` picks data vs trading host). */
async function alpacaProxy(
  conn: ProviderConnection,
  service: 'data' | 'trading',
  path: string,
  query: Record<string, string | number>
): Promise<unknown> {
  return alpacaFetch(alpacaAuth(conn), { service, path, query })
}

/** Write (POST/DELETE) to the Alpaca Trading API — orders, close. */
async function alpacaWrite(
  conn: ProviderConnection,
  method: 'POST' | 'DELETE',
  path: string,
  reqBody?: unknown
): Promise<Record<string, unknown>> {
  return alpacaFetch(alpacaAuth(conn), { service: 'trading', method, path, body: reqBody }) as Promise<
    Record<string, unknown>
  >
}

/** Fetch `limit` bars for the symbol — stocks and crypto use different routes. */
async function alpacaBars(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const timeframe = alpacaTimeframe(params.interval)
  const symbol = alpacaSymbol(params.symbol)
  if (isCryptoSymbol(symbol)) {
    const res = (await alpacaProxy(conn, 'data', '/v1beta3/crypto/us/bars', {
      symbols: symbol,
      timeframe,
      limit
    })) as { bars?: Record<string, AlpacaBar[]> }
    return mapAlpacaBars(res.bars?.[symbol] ?? [])
  }
  // Free plans get IEX data; SIP needs a paid subscription, so default to iex.
  const res = (await alpacaProxy(conn, 'data', `/v2/stocks/${encodeURIComponent(symbol)}/bars`, {
    timeframe,
    limit,
    feed: 'iex'
  })) as { bars?: AlpacaBar[] }
  return mapAlpacaBars(res.bars ?? [])
}

interface AlpacaOrder {
  id?: string
  symbol?: string
  qty?: string
  filled_qty?: string
  filled_avg_price?: string
  side?: string
  status?: string
}

function mapAlpacaStatus(s?: string): OrderResult['status'] {
  switch (s) {
    case 'filled':
      return 'filled'
    case 'canceled':
    case 'expired':
      return 'cancelled'
    case 'rejected':
      return 'rejected'
    default:
      return 'pending' // new / accepted / pending_new / partially_filled / …
  }
}

function mapAlpacaOrderResult(res: Record<string, unknown>): OrderResult {
  const o = res as AlpacaOrder
  const qty = Number(o.filled_qty || o.qty || 0)
  return {
    provider: 'alpaca',
    status: mapAlpacaStatus(o.status),
    orderId: o.id,
    instrument: String(o.symbol ?? ''),
    units: o.side === 'sell' ? -qty : qty,
    price: o.filled_avg_price != null ? Number(o.filled_avg_price) : undefined
  }
}

const alpaca: MarketProvider = {
  id: 'alpaca',
  name: 'Alpaca',
  description: 'US equities and crypto candles, account and trading via the Alpaca API.',
  spec: {
    symbolFormat: 'plain ticker for equities, BASE/QUOTE for crypto',
    symbolExamples: ['AAPL', 'SPY', 'BTC/USD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  requiresKey: true,
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Paper trading' },
    { value: 'live', label: 'Live trading' }
  ],
  multiAccount: false,
  fields: [],
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const conn: ProviderConnection = { providerId: 'alpaca', apiKey, meta }
    // GET /v2/account doubles as the key+secret check and gives us the account
    // number/currency to show. One Alpaca key reaches exactly one account.
    let acct: { id?: string; account_number?: string; currency?: string }
    try {
      acct = (await alpacaProxy(conn, 'trading', '/v2/account', {})) as typeof acct
    } catch {
      throw new Error('Invalid Alpaca API key or secret')
    }
    const id = acct.account_number || acct.id
    if (!id) throw new Error('Could not read an Alpaca account for this key')
    return { environment, accounts: [{ id, label: acct.account_number || id, currency: acct.currency }] }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Alpaca to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return alpacaBars(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Alpaca to read account data')
    const res = (await alpacaProxy(conn, 'trading', '/v2/account', {})) as Record<string, string>
    const equity = Number(res.equity ?? 0)
    // Alpaca exposes no aggregate unrealized P/L; the equity delta vs the prior
    // close is the closest single figure dashboards use for "today's P/L".
    return {
      provider: 'alpaca',
      accountId: String(res.account_number ?? res.id ?? ''),
      currency: String(res.currency ?? 'USD'),
      balance: Number(res.cash ?? 0),
      nav: equity,
      unrealizedPL: equity - Number(res.last_equity ?? equity),
      realizedPL: 0,
      marginUsed: Number(res.maintenance_margin ?? res.initial_margin ?? 0),
      marginAvailable: Number(res.buying_power ?? 0),
      openPositionCount: 0,
      openTradeCount: 0
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Alpaca to read positions')
    const res = (await alpacaProxy(conn, 'trading', '/v2/positions', {})) as {
      symbol: string
      qty?: string
      side?: string
      avg_entry_price?: string
      unrealized_pl?: string
    }[]
    return (Array.isArray(res) ? res : []).map((p) => {
      const units = Number(p.qty ?? 0) // signed: negative for shorts
      const side: Position['side'] = p.side === 'short' || units < 0 ? 'short' : units > 0 ? 'long' : 'flat'
      return {
        provider: 'alpaca',
        symbol: p.symbol,
        units,
        side,
        averagePrice: Number(p.avg_entry_price ?? 0),
        unrealizedPL: Number(p.unrealized_pl ?? 0),
        realizedPL: 0,
        marginUsed: 0
      }
    })
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Alpaca to trade')
    if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
    const isLimit = params.type === 'limit'
    if (isLimit && !params.price) throw new Error('Limit orders require a price')
    const symbol = alpacaSymbol(params.symbol)
    const order: Record<string, unknown> = {
      symbol,
      qty: String(Math.abs(params.units)),
      side: params.units > 0 ? 'buy' : 'sell',
      type: isLimit ? 'limit' : 'market',
      time_in_force: params.tif?.toLowerCase() || (isCryptoSymbol(symbol) ? 'gtc' : 'day')
    }
    if (isLimit) order.limit_price = String(params.price)
    // Protective exits ride as bracket/OTO legs — equities only (crypto rejects them).
    if (!isCryptoSymbol(symbol) && (params.takeProfit || params.stopLoss)) {
      if (params.takeProfit) order.take_profit = { limit_price: String(params.takeProfit) }
      if (params.stopLoss) order.stop_loss = { stop_price: String(params.stopLoss) }
      order.order_class = params.takeProfit && params.stopLoss ? 'bracket' : 'oto'
    }
    const res = await alpacaWrite(conn, 'POST', '/v2/orders', order)
    return mapAlpacaOrderResult(res)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Alpaca to trade')
    // DELETE /v2/positions/{symbol} liquidates the whole position and returns the
    // closing order. A position is one-sided, so params.side needs no handling.
    const symbol = alpacaSymbol(params.symbol)
    const res = await alpacaWrite(conn, 'DELETE', `/v2/positions/${encodeURIComponent(symbol)}`)
    return mapAlpacaOrderResult(res)
  },
  subscribe(params, conn, cb) {
    if (!conn) throw new Error('Connect Alpaca to use this data')
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const poll = async () => {
      if (stopped) return
      try {
        const candles = await alpacaBars(conn, params, 2)
        const last = candles[candles.length - 1]
        if (last && !stopped) cb(last)
      } catch {
        // transient poll error — keep trying
      }
      if (!stopped) timer = setTimeout(poll, alpacaPollMs(params.interval))
    }
    void poll()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }
}

// ---------------------------------------------------------------------------
// Alpha Vantage — multi-asset market data (stocks, forex, crypto, commodities).
// Data-only provider routed through the Nitro proxy at /api/connectors/alpha-vantage.
// ---------------------------------------------------------------------------

/** Nexow interval -> { avFunction, avInterval }. Intraday uses TIME_SERIES_INTRADAY
 *  with an interval param; daily+ use their own function with no interval param. */
function avFunctionForInterval(interval?: string): { fn: string; interval?: string } {
  const i = (interval || '1d').trim()
  const intraday: Record<string, string> = {
    '1m': '1min', '5m': '5min', '15m': '15min', '30m': '30min', '1h': '60min'
  }
  if (intraday[i]) return { fn: 'TIME_SERIES_INTRADAY', interval: intraday[i] }
  if (i === '1w') return { fn: 'TIME_SERIES_WEEKLY' }
  if (i === '1M') return { fn: 'TIME_SERIES_MONTHLY' }
  return { fn: 'TIME_SERIES_DAILY' }
}

/** Longer poll cadence than other providers — AV free tier is very rate-limited. */
function avPollMs(interval?: string): number {
  const { fn } = avFunctionForInterval(interval)
  if (fn === 'TIME_SERIES_INTRADAY') return 30_000
  return 60_000
}

/** The top-level key AV nests the time series under varies by function/interval. */
function avTimeSeriesKey(fn: string, interval?: string): string {
  if (fn === 'TIME_SERIES_INTRADAY') return `Time Series (${interval})`
  if (fn === 'TIME_SERIES_DAILY') return 'Time Series (Daily)'
  if (fn === 'TIME_SERIES_WEEKLY') return 'Weekly Time Series'
  if (fn === 'TIME_SERIES_MONTHLY') return 'Monthly Time Series'
  return 'Time Series (Daily)'
}

interface AvOhlcv {
  '1. open': string
  '2. high': string
  '3. low': string
  '4. close': string
  '5. volume'?: string
}

/** Parse Alpha Vantage's date-keyed { "1. open": "...", ... } into Candle[]. */
function mapAvCandles(series: Record<string, AvOhlcv> | undefined): Candle[] {
  if (!series) return []
  return Object.entries(series)
    .map(([dateStr, bar]) => ({
      time: Math.floor(Date.parse(dateStr) / 1000),
      open: Number(bar['1. open']),
      high: Number(bar['2. high']),
      low: Number(bar['3. low']),
      close: Number(bar['4. close']),
      volume: Number(bar['5. volume'] ?? 0)
    }))
    .filter((c) => Number.isFinite(c.time) && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

// Alpha Vantage transport. Same flag-gated experiment as OANDA/Alpaca (see
// connectorDirectEnabled / nexow:av-direct), and the simplest case: AV serves
// `ACAO: *` and the call is a plain GET with the key as a query param and NO
// custom headers, so it's a "simple" request with no CORS preflight at all.
const AV_BASE_URL = 'https://www.alphavantage.co/query'

/** Reach Alpha Vantage either browser-direct (flag on) or via the Nitro proxy
 *  (default). Both modes resolve to the SAME AV JSON, so callers stay unchanged. */
async function avFetch(apiKey: string, fn: string, params: Record<string, string | number>): Promise<unknown> {
  if (connectorDirectEnabled('av')) {
    // The proxy's allow-list of function names is a server-side guard; here the
    // function only ever comes from our own code, not user input. The proxy's
    // User-Agent header is a browser-forbidden header we neither can nor need.
    const qs = new URLSearchParams()
    qs.set('function', fn.trim().toUpperCase())
    qs.set('apikey', apiKey)
    for (const [k, v] of Object.entries(params)) {
      if (k !== 'function' && k !== 'apikey') qs.set(k, String(v))
    }
    return $fetch(`${AV_BASE_URL}?${qs}`)
  }
  // Default: forward through the stateless Nitro proxy.
  return $fetch('/api/connectors/alpha-vantage', {
    method: 'POST',
    body: { apiKey, function: fn, params }
  })
}

/** Read from Alpha Vantage. */
async function avProxy(
  conn: ProviderConnection,
  fn: string,
  params: Record<string, string | number>
): Promise<unknown> {
  return avFetch(conn.apiKey, fn, params)
}

/** Detect AV rate-limit / error messages embedded in the JSON response. */
function avCheckError(res: Record<string, unknown>): void {
  const note = res['Note'] || res['Information']
  if (note) throw new Error(String(note))
  const errMsg = res['Error Message']
  if (errMsg) throw new Error(String(errMsg))
}

async function avCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const { fn, interval: avInterval } = avFunctionForInterval(params.interval)
  const reqParams: Record<string, string | number> = {
    symbol: (params.symbol || 'IBM').trim().toUpperCase(),
    outputsize: limit > 100 ? 'full' : 'compact'
  }
  if (avInterval) reqParams.interval = avInterval
  const res = (await avProxy(conn, fn, reqParams)) as Record<string, unknown>
  avCheckError(res)
  const seriesKey = avTimeSeriesKey(fn, avInterval)
  const series = res[seriesKey] as Record<string, AvOhlcv> | undefined
  const candles = mapAvCandles(series)
  return limit < candles.length ? candles.slice(-limit) : candles
}

const alphaVantage: MarketProvider = {
  id: 'alpha_vantage',
  name: 'Alpha Vantage',
  description: 'Stocks, forex, crypto, and commodity candles via the Alpha Vantage API.',
  spec: {
    symbolFormat: 'plain ticker for US stocks; exchange suffix for international (e.g. TSCO.LON)',
    symbolExamples: ['AAPL', 'MSFT', 'TSCO.LON', 'SHOP.TRT'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    const res = (await avFetch(apiKey, 'GLOBAL_QUOTE', { symbol: 'IBM' })) as Record<string, unknown>
    avCheckError(res)
    const quote = res['Global Quote'] as Record<string, string> | undefined
    if (!quote || !quote['01. symbol']) {
      throw new Error('Alpha Vantage API key is invalid or rate-limited — try again shortly')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Alpha Vantage to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return avCandles(conn, params, limit)
  },
  subscribe(params, conn, cb) {
    if (!conn) throw new Error('Connect Alpha Vantage to use this data')
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const poll = async () => {
      if (stopped) return
      try {
        const candles = await avCandles(conn, params, 2)
        const last = candles[candles.length - 1]
        if (last && !stopped) cb(last)
      } catch {
        // transient poll error — keep trying
      }
      if (!stopped) timer = setTimeout(poll, avPollMs(params.interval))
    }
    void poll()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }
}

// ---------------------------------------------------------------------------
// Registry. UI order lists OANDA first (per product order); binance is the
// keyless default data source.
// ---------------------------------------------------------------------------

export const PROVIDERS: Record<string, MarketProvider> = { oanda, alpaca, alpha_vantage: alphaVantage, binance }
export const PROVIDER_LIST: MarketProvider[] = [oanda, alpaca, alphaVantage, binance]

/** Resolve which provider a data request targets when none is specified. */
export function defaultProviderFor(symbol: string): string {
  // Binance symbols are never underscored; OANDA instruments conventionally are.
  return /_/.test(symbol || '') ? 'oanda' : 'binance'
}
