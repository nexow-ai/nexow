// Binance — crypto spot + USD-M futures.
//
// Public market data is keyless and CORS-friendly, so candles/streams call the
// exchange directly from the browser. Account/trading endpoints are SIGNED and
// routed through the Nitro proxy at /api/connections/binance (HMAC signing happens
// server-side, keeping the secret off the wire to anyone but Binance). One
// connection can hold a Spot key-pair and a USD-M Futures key-pair; each market
// the keys reach is discovered as an account ('spot' / 'usdm') the widget targets
// via the `account` selector — exactly like OANDA's multi-account model.
//
// The browser-safe symbol/order mappers below are pure and unit-tested. Anything
// that needs the secret key (HMAC signing) or the REST base URLs lives
// server-side in `server/utils/binance.ts` — never import that here.

import type { Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Pure symbol / order mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

/** Which Binance market a connection account targets. A connection discovers one
 *  account per reachable market; the widget picks via the `account` param. */
export type BinanceMarket = 'spot' | 'futures'

/** Discovered-account ids, used as the `account` selector a widget targets. */
export const SPOT_ACCOUNT = 'spot'
export const USDM_ACCOUNT = 'usdm'

/** BTC/USDT, btc-usdt, BTCUSDT -> BTCUSDT (Binance symbols carry no separator). */
export function binanceSymbol(symbol: string): string {
  return (symbol || 'BTCUSDT').replace(/[\/\-_\s]/g, '').toUpperCase()
}

/** Which market a discovered account id maps to. The validator names the futures
 *  account 'usdm'; everything else (incl. 'spot', or a null/legacy account that
 *  resolves to spot) is the spot market. */
export function marketForAccount(accountId?: string): BinanceMarket {
  return accountId === USDM_ACCOUNT ? 'futures' : 'spot'
}

// Common quote assets, longest-first so 'FDUSD' wins over 'USD' when stripping
// the base asset from a concatenated symbol (e.g. ETHFDUSD -> ETH).
const QUOTE_ASSETS = ['FDUSD', 'USDT', 'USDC', 'TUSD', 'BUSD', 'USD', 'BTC', 'ETH', 'BNB', 'EUR', 'TRY']

/** Base asset of a symbol by stripping a known quote suffix (BTCUSDT -> BTC). */
export function baseAssetOf(symbol: string): string {
  const s = binanceSymbol(symbol)
  for (const q of QUOTE_ASSETS) {
    if (s.length > q.length && s.endsWith(q)) return s.slice(0, -q.length)
  }
  return s
}

/** Build Binance order parameters (pre-signature) from a widget OrderParams.
 *  Signed `units` -> side + absolute quantity; limit orders carry price + TIF.
 *  Throws on zero units or a limit order without a price. */
export function binanceOrderParams(params: OrderParams): Record<string, string | number> {
  if (!Number.isFinite(params.units) || params.units === 0) {
    throw new Error('Order units must be non-zero')
  }
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const out: Record<string, string | number> = {
    symbol: binanceSymbol(params.symbol),
    side: params.units > 0 ? 'BUY' : 'SELL',
    type: isLimit ? 'LIMIT' : 'MARKET',
    quantity: Math.abs(params.units)
  }
  if (isLimit) {
    out.price = params.price as number
    out.timeInForce = params.tif || 'GTC'
  }
  return out
}

// Binance order status -> the normalized OrderResult status.
const STATUS_MAP: Record<string, OrderResult['status']> = {
  FILLED: 'filled',
  NEW: 'pending',
  PARTIALLY_FILLED: 'pending',
  CANCELED: 'cancelled',
  PENDING_CANCEL: 'cancelled',
  EXPIRED: 'cancelled',
  REJECTED: 'rejected'
}

interface BinanceFill {
  price?: string | number
  qty?: string | number
}

/** The fields we read off a Binance order/cancel response (spot and futures). */
export interface BinanceOrderResponse {
  symbol?: string
  orderId?: number | string
  status?: string
  side?: string
  executedQty?: string | number
  origQty?: string | number
  cummulativeQuoteQty?: string | number
  avgPrice?: string | number
  fills?: BinanceFill[]
}

/** Average fill price: futures returns `avgPrice`; spot returns per-fill prices
 *  (or `cummulativeQuoteQty / executedQty`). Undefined when not yet filled. */
function avgFillPrice(res: BinanceOrderResponse): number | undefined {
  const avg = numOr(res.avgPrice, 0)
  if (avg > 0) return avg
  const fills = res.fills ?? []
  if (fills.length) {
    let notional = 0
    let qty = 0
    for (const f of fills) {
      const p = numOr(f.price, 0)
      const q = numOr(f.qty, 0)
      notional += p * q
      qty += q
    }
    if (qty > 0) return notional / qty
  }
  const exec = numOr(res.executedQty, 0)
  const quote = numOr(res.cummulativeQuoteQty, 0)
  if (exec > 0 && quote > 0) return quote / exec
  return undefined
}

/** Map a Binance order / cancel / close response to the normalized OrderResult.
 *  Units are signed by side (BUY positive, SELL negative). */
export function mapBinanceOrderResult(res: BinanceOrderResponse): OrderResult {
  const filled = numOr(res.executedQty, 0) || numOr(res.origQty, 0)
  const signed = res.side === 'SELL' ? -filled : filled
  return {
    provider: 'binance',
    status: STATUS_MAP[String(res.status ?? '').toUpperCase()] ?? 'unknown',
    orderId: res.orderId != null ? String(res.orderId) : undefined,
    instrument: String(res.symbol ?? ''),
    units: signed,
    price: avgFillPrice(res)
  }
}

// ---------------------------------------------------------------------------
// Public market data — keyless, browser-direct (CORS-friendly).
// ---------------------------------------------------------------------------

function normalizeSymbol(symbol: string): string {
  return (symbol || 'BTCUSDT').replace(/[\/\-_\s]/g, '').toUpperCase()
}

function normalizeInterval(interval?: string): string {
  return interval && interval.trim() ? interval.trim() : '1h'
}

/**
 * Which market a DATA request charts from.
 *
 * THE BUG THIS REPLACES. `fetchHistory`/`subscribe` ignored the connection
 * entirely (`_conn`) and hardcoded the SPOT host, so a widget targeting the
 * `usdm` futures account still charted spot: a perp-only symbol 400'd, and a
 * dual-listed one silently drew spot candles beside a futures position. Account
 * and trading DID branch on market, so the same widget disagreed with itself.
 *
 * An explicit `params.account` wins; otherwise the connection's own account
 * decides. With no connection at all (public keyless data) this is spot, which
 * is the honest default and the pre-existing behaviour.
 */
export function binanceDataMarket(params: DataParams, conn?: ProviderConnection | null): BinanceMarket {
  return marketForAccount(params.account ?? conn?.meta?.accountId)
}

/** Binance's market-data-only REST host. `api.binance.com` returns HTTP 451
 *  from restricted locations (US / GitHub-hosted runners); this host serves the
 *  same public kline payload with CORS `*` and is what keyless charts use. */
export const BINANCE_SPOT_DATA_HOST = 'https://data-api.binance.vision'

/** Spot public REST hosts, preferred first. Vision first (works from restricted
 *  locations); api.binance.com is the official fallback if Vision is down. */
export const BINANCE_SPOT_DATA_HOSTS = [BINANCE_SPOT_DATA_HOST, 'https://api.binance.com'] as const

/** Matching public WebSocket host (port 443; no User Data Streams). */
export const BINANCE_SPOT_STREAM_HOST = 'wss://data-stream.binance.vision'

/** HTTP statuses that mean "this egress is refused", not "the venue is down". */
export function isBinanceRestrictedStatus(status: number): boolean {
  return status === 451 || status === 403
}

/** Public REST kline host per market. Charts always read LIVE public data, even
 *  for a testnet connection — testnet books are thin/synthetic and would draw a
 *  chart that looks nothing like the market being papered against. Spot uses
 *  the market-data-only host (see BINANCE_SPOT_DATA_HOST). */
export function binanceKlineUrl(market: BinanceMarket, symbol: string, interval: string, limit: number): string {
  return market === 'futures'
    ? `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`
    : `${BINANCE_SPOT_DATA_HOST}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`
}

/** Public WebSocket kline stream host per market (lowercased symbol). */
export function binanceStreamUrl(market: BinanceMarket, symbol: string, interval: string): string {
  return market === 'futures'
    ? `wss://fstream.binance.com/ws/${symbol}@kline_${interval}`
    : `${BINANCE_SPOT_STREAM_HOST}/ws/${symbol}@kline_${interval}`
}

async function binanceHistory(params: DataParams, conn?: ProviderConnection | null): Promise<Candle[]> {
  const symbol = normalizeSymbol(params.symbol)
  const interval = normalizeInterval(params.interval)
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
  const market = binanceDataMarket(params, conn)
  const hosts = market === 'futures' ? (['https://fapi.binance.com'] as const) : BINANCE_SPOT_DATA_HOSTS
  let lastStatus = 0
  for (const host of hosts) {
    const url =
      market === 'futures'
        ? `${host}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`
        : `${host}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`
    const res = await fetch(url)
    lastStatus = res.status
    if (!res.ok) {
      if (isBinanceRestrictedStatus(res.status)) continue
      throw new Error(`Market data error ${res.status} for ${symbol}`)
    }
    const rows = (await res.json()) as unknown[][]
    // Drop any candle whose time/OHLC is non-finite rather than charting a NaN.
    return rows
      .map((r) =>
        toCandle({ time: Math.floor(Number(r[0]) / 1000), open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] })
      )
      .filter((c): c is Candle => c !== null)
  }
  throw new Error(`Market data error ${lastStatus} for ${symbol}`)
}

/** Live candle stream over Binance websocket. Returns an unsubscribe fn.
 *
 *  Binance force-closes streams roughly every 24h and any network blip drops the
 *  socket; without reconnection the chart silently freezes. We reconnect on
 *  close/error with capped exponential backoff (reset on a successful open) and a
 *  `stopped` flag so teardown halts reconnection. */
function binanceSubscribe(
  params: DataParams,
  conn: ProviderConnection | null | undefined,
  cb: (candle: Candle) => void
): () => void {
  const symbol = normalizeSymbol(params.symbol).toLowerCase()
  const interval = normalizeInterval(params.interval)
  const url = binanceStreamUrl(binanceDataMarket(params, conn), symbol, interval)

  let ws: WebSocket | null = null
  let stopped = false
  let retries = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return
    // 1s, 2s, 4s, … capped at 30s, with a little jitter to avoid a thundering
    // herd when many widgets reconnect at once.
    const delay = Math.min(30_000, 1000 * 2 ** retries) + Math.floor(Math.random() * 250)
    retries++
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  const connect = () => {
    if (stopped) return
    ws = new WebSocket(url)
    ws.onopen = () => {
      retries = 0
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        const k = msg?.k
        if (!k) return
        const candle = toCandle({
          time: Math.floor(Number(k.t) / 1000),
          open: k.o,
          high: k.h,
          low: k.l,
          close: k.c,
          volume: k.v
        })
        if (candle) cb(candle)
      } catch {
        // ignore malformed frames
      }
    }
    ws.onclose = scheduleReconnect
    ws.onerror = () => {
      // Surface as a close so the single reconnect path handles it.
      try {
        ws?.close()
      } catch {
        // already closing
      }
    }
  }

  connect()

  return () => {
    stopped = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    try {
      ws?.close()
    } catch {
      // already closed
    }
  }
}

// ---------------------------------------------------------------------------
// Signed account / trading endpoints — routed through the Nitro proxy.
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
  return $fetch<unknown>('/api/connections/binance', {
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
  await $fetch<unknown>('/api/connections/binance', {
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

export const binance: MarketProvider = {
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
      // Prefer the proxy's statusMessage (readable WAF / auth text) over ofetch's
      // `[POST] "/api/…": 503 …` envelope when both are present.
      const e = lastErr as { data?: { statusMessage?: string; message?: string }; statusMessage?: string; message?: string } | null
      const msg =
        e?.data?.statusMessage || e?.statusMessage || e?.data?.message || e?.message || (lastErr instanceof Error ? lastErr.message : '')
      throw new Error(msg || 'Invalid Binance API credentials')
    }
    return { environment, accounts }
  },
  // `conn` is threaded through so the chart follows the targeted market
  // (spot vs usdm futures) — see binanceDataMarket.
  fetchHistory: (params, conn) => binanceHistory(params, conn),
  subscribe: (params, conn, cb) => binanceSubscribe(params, conn, cb),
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
        balance: numOr(res.totalWalletBalance, 0),
        nav: numOr(res.totalMarginBalance, 0),
        unrealizedPL: numOr(res.totalUnrealizedProfit, 0),
        realizedPL: 0,
        marginUsed: numOr(res.totalPositionInitialMargin, 0),
        marginAvailable: numOr(res.availableBalance, 0),
        openPositionCount: open,
        openTradeCount: open
      }
    }
    // Spot has no margin/NAV concept; surface the USDT cash balance and count the
    // non-stable assets held (best-effort — documented in the venue brief).
    const res = (await binanceProxy(conn, 'spot', { path: '/api/v3/account' })) as BinanceSpotAccount
    const balances = res.balances ?? []
    const usdt = balances.find((b) => b.asset === 'USDT')
    const free = numOr(usdt?.free, 0)
    const cash = free + numOr(usdt?.locked, 0)
    const held = balances.filter((b) => !BINANCE_STABLES.has(b.asset) && numOr(b.free, 0) + numOr(b.locked, 0) > 0)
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
        .filter((p) => numOr(p.positionAmt, 0) !== 0)
        .map((p) => {
          const units = numOr(p.positionAmt, 0)
          const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
          return {
            provider: 'binance',
            symbol: p.symbol,
            units,
            side,
            averagePrice: numOr(p.entryPrice, 0),
            unrealizedPL: numOr(p.unRealizedProfit, 0),
            realizedPL: 0,
            marginUsed: numOr(p.isolatedMargin ?? p.initialMargin, 0)
          }
        })
    }
    // Spot: non-stable holdings as long pseudo-positions (entry price unknown).
    const res = (await binanceProxy(conn, 'spot', { path: '/api/v3/account' })) as BinanceSpotAccount
    return (res.balances ?? [])
      .map((b) => ({ asset: b.asset, qty: numOr(b.free, 0) + numOr(b.locked, 0) }))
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
      const pos = (positions ?? []).find((p) => p.symbol === symbol && numOr(p.positionAmt, 0) !== 0)
      if (!pos) throw new Error(`No open Binance futures position for ${symbol}`)
      const amt = numOr(pos.positionAmt, 0)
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
    const qty = numOr((account.balances ?? []).find((b) => b.asset === base)?.free, 0)
    if (!(qty > 0)) throw new Error(`No ${base} balance to close on Binance spot`)
    const res = (await binanceProxy(conn, 'spot', {
      method: 'POST',
      path: '/api/v3/order',
      query: { symbol, side: 'SELL', type: 'MARKET', quantity: qty }
    })) as BinanceOrderResponse
    return mapBinanceOrderResult(res)
  }
}
