// FXCM — retail FX / index / commodity CFDs via the FXCM Socket REST API.
//
// FXCM is PROXY-ONLY (no browser-direct flag): every call needs an
// `Authorization: Bearer <socket_id><token>` header where the socket_id comes from
// a socket.io handshake, and FXCM's CORS does not whitelist Authorization for our
// origin. The Nitro proxy at /api/connections/fxcm mints the socket_id per request
// and forwards the user's own access token (BYOK; never persisted).
//
// Two FXCM quirks shape this adapter:
//   - Candles are addressed by an integer `offer_id`, not the symbol. We resolve
//     symbol -> offerId from the Offers table (get_model?models=Offer) and cache it.
//   - Amounts are expressed in LOTS of 1K base units. We map the contract's signed
//     `units` to/from thousands (amountK), so units=10000 means 10K (amount=10).

import type { AccountSummary, Candle, DataParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** FXCM trades in 1K lots; the contract's `units` are raw base units. */
const LOT_SIZE = 1000

/** EUR/USD, eurusd, EUR_USD -> EUR/USD ; index/commodity tickers (US30, USOil)
 *  pass through unchanged. */
function fxcmSymbol(symbol: string): string {
  const s = (symbol || 'EUR/USD').trim().toUpperCase()
  if (s.includes('/')) return s.replace(/[-_\s]/g, '/')
  const cleaned = s.replace(/[-_\s]/g, '')
  if (/^[A-Z]{6}$/.test(cleaned)) return `${cleaned.slice(0, 3)}/${cleaned.slice(3)}`
  return cleaned
}

/** Common interval string -> FXCM period id. */
function fxcmPeriod(interval?: string): string {
  const map: Record<string, string> = {
    '1m': 'm1',
    '5m': 'm5',
    '15m': 'm15',
    '30m': 'm30',
    '1h': 'H1',
    '2h': 'H2',
    '3h': 'H3',
    '4h': 'H4',
    '6h': 'H6',
    '8h': 'H8',
    '1d': 'D1',
    '1w': 'W1',
    '1M': 'M1'
  }
  return map[(interval || '1h').trim()] ?? 'H1'
}

/** Rough poll cadence (ms) for live candles, by period. */
function fxcmPollMs(interval?: string): number {
  const p = fxcmPeriod(interval)
  if (p === 'm1' || p === 'm5') return 3000
  if (p.startsWith('m')) return 8000
  return 15000
}

interface FxcmResponse {
  response?: { executed?: boolean; error?: string }
}
interface FxcmOffer {
  offerId: number
  currency: string
}
interface FxcmCandlesResponse extends FxcmResponse {
  candles?: number[][]
}
interface FxcmAccount {
  accountId: string
  accountName?: string
  balance?: number
  equity?: number
  usableMargin?: number
  usdMr?: number
  grossPL?: number
  dayPL?: number
}
interface FxcmOpenPosition {
  tradeId?: string
  currency: string
  isBuy?: boolean
  amountK?: number
  open?: number
  grossPL?: number
  usedMargin?: number
}
interface FxcmModelResponse extends FxcmResponse {
  offers?: FxcmOffer[]
  accounts?: FxcmAccount[]
  open_positions?: FxcmOpenPosition[]
}
interface FxcmOrderResponse extends FxcmResponse {
  data?: { orderId?: number | string } | null
}

function fxcmEnv(conn: ProviderConnection): 'practice' | 'live' {
  return conn.meta?.environment === 'live' ? 'live' : 'practice'
}

/** Forward a request through the stateless Nitro proxy (it mints the socket_id and
 *  adds the bearer header). Throws on a logically-failed response (executed:false). */
async function fxcmProxy(
  conn: ProviderConnection,
  method: 'GET' | 'POST',
  path: string,
  params?: Record<string, string | number | (string | number)[]>
): Promise<unknown> {
  const res = await $fetch<unknown>('/api/connections/fxcm', {
    method: 'POST',
    body: { apiKey: conn.apiKey, environment: fxcmEnv(conn), method, path, params }
  })
  const r = res as FxcmResponse
  if (r?.response && r.response.executed === false) {
    throw new Error(r.response.error || 'FXCM request was rejected')
  }
  return res
}

// Resolve a symbol to its FXCM offerId once per (environment, symbol) and reuse it;
// the Offers table is stable for the life of the session and re-fetching it on
// every candle poll would triple the request volume.
const offerIdCache = new Map<string, number>()

async function resolveOfferId(conn: ProviderConnection, symbol: string): Promise<number> {
  const env = fxcmEnv(conn)
  const cached = offerIdCache.get(`${env}:${symbol}`)
  if (cached) return cached
  const res = (await fxcmProxy(conn, 'GET', '/trading/get_model', { models: 'Offer' })) as FxcmModelResponse
  for (const o of res.offers ?? []) {
    if (o.currency && Number.isFinite(o.offerId)) offerIdCache.set(`${env}:${o.currency}`, o.offerId)
  }
  const id = offerIdCache.get(`${env}:${symbol}`)
  if (id === undefined) throw new Error(`FXCM has no instrument ${symbol}`)
  return id
}

/** Candle row: [time, bidOpen, bidClose, bidHigh, bidLow, askOpen, askClose, askHigh, askLow, tickQty].
 *  We chart the mid price (bid/ask average) for each OHLC field. */
function mapFxcmCandles(rows: number[][]): Candle[] {
  const mid = (a: number | undefined, b: number | undefined) => (numOr(a, 0) + numOr(b, 0)) / 2
  return rows
    .map((r) =>
      toCandle({
        time: numOr(r[0], 0),
        open: mid(r[1], r[5]),
        high: mid(r[3], r[7]),
        low: mid(r[4], r[8]),
        close: mid(r[2], r[6]),
        volume: r[9]
      })
    )
    .filter((c): c is Candle => c !== null)
}

async function fxcmCandles(conn: ProviderConnection, params: DataParams, num_: number): Promise<Candle[]> {
  const offerId = await resolveOfferId(conn, fxcmSymbol(params.symbol))
  const period = fxcmPeriod(params.interval)
  const res = (await fxcmProxy(conn, 'GET', `/candles/${offerId}/${period}`, { num: num_ })) as FxcmCandlesResponse
  return mapFxcmCandles(res.candles ?? [])
}

/** Snapshot one or more FXCM trading tables in a single call. */
async function fxcmModel(conn: ProviderConnection, models: string[]): Promise<FxcmModelResponse> {
  return (await fxcmProxy(conn, 'GET', '/trading/get_model', { models })) as FxcmModelResponse
}

function fxcmAccountId(conn: ProviderConnection): string {
  const id = conn.meta?.accountId
  if (!id) throw new Error('FXCM account not resolved — reconnect the provider')
  return id
}

function mapFxcmPosition(p: FxcmOpenPosition): Position {
  const units = numOr(p.amountK, 0) * LOT_SIZE * (p.isBuy ? 1 : -1)
  const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
  return {
    provider: 'fxcm',
    symbol: p.currency,
    units,
    side,
    averagePrice: numOr(p.open, 0),
    unrealizedPL: numOr(p.grossPL, 0),
    realizedPL: 0,
    marginUsed: numOr(p.usedMargin, 0)
  }
}

export const fxcm: MarketProvider = {
  id: 'fxcm',
  name: 'FXCM',
  description: 'Forex, index and commodity CFD candles, account and trading via the FXCM REST API.',
  spec: {
    symbolFormat: 'slashed FX pairs; bare tickers for index/commodity CFDs',
    symbolExamples: ['EUR/USD', 'GBP/JPY', 'XAU/USD', 'US30'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  requiresKey: true,
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Demo (api-demo)' },
    { value: 'live', label: 'Live (api)' }
  ],
  multiAccount: true,
  fields: [],
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const conn: ProviderConnection = { providerId: 'fxcm', apiKey, meta: { ...meta, environment } }
    const res = await fxcmModel(conn, ['Account'])
    const accounts: ConnectionAccount[] = (res.accounts ?? [])
      .filter((a) => a.accountId)
      .map((a) => ({ id: String(a.accountId), label: a.accountName || String(a.accountId) }))
    if (!accounts.length) throw new Error('No FXCM accounts found for this token')
    return { environment, accounts }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect FXCM to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 10000)
    return fxcmCandles(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect FXCM to read account data')
    const accountId = fxcmAccountId(conn)
    const res = await fxcmModel(conn, ['Account', 'OpenPosition'])
    const acct = (res.accounts ?? []).find((a) => String(a.accountId) === accountId) ?? res.accounts?.[0]
    if (!acct) throw new Error('FXCM account not found')
    const open = (res.open_positions ?? []).length
    return {
      provider: 'fxcm',
      accountId: String(acct.accountId),
      currency: 'USD',
      balance: numOr(acct.balance, 0),
      nav: numOr(acct.equity, 0),
      unrealizedPL: numOr(acct.grossPL, 0),
      realizedPL: 0,
      marginUsed: numOr(acct.usdMr, 0),
      marginAvailable: numOr(acct.usableMargin, 0),
      openPositionCount: open,
      openTradeCount: open
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect FXCM to read positions')
    const res = await fxcmModel(conn, ['OpenPosition'])
    return (res.open_positions ?? []).map(mapFxcmPosition)
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect FXCM to trade')
    const accountId = fxcmAccountId(conn)
    if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
    const isLimit = params.type === 'limit'
    if (isLimit && !params.price) throw new Error('Limit orders require a price')
    const amount = Math.max(1, Math.round(Math.abs(params.units) / LOT_SIZE))
    const form: Record<string, string | number> = {
      account_id: accountId,
      symbol: fxcmSymbol(params.symbol),
      is_buy: params.units > 0 ? 'true' : 'false',
      amount,
      is_in_pips: 'false'
    }
    if (params.takeProfit) form.limit = params.takeProfit
    if (params.stopLoss) form.stop = params.stopLoss
    let endpoint: string
    if (isLimit) {
      endpoint = '/trading/create_entry_order'
      form.order_type = 'Entry'
      form.rate = params.price as number
      form.time_in_force = params.tif || 'GTC'
    } else {
      endpoint = '/trading/open_trade'
      form.order_type = 'AtMarket'
      form.time_in_force = params.tif || 'FOK'
    }
    const res = (await fxcmProxy(conn, 'POST', endpoint, form)) as FxcmOrderResponse
    const orderId = res.data?.orderId
    return {
      provider: 'fxcm',
      // ACCEPTED, not filled. FXCM's response carries only an orderId — no
      // executed size or price — so we cannot claim a fill. This used to report
      // 'filled' for every AtMarket order on the assumption that FOK settles
      // immediately, which made a rejected-at-the-venue order look successful.
      // 'pending' is the same honest ack-without-fill-detail the Bybit/Kraken/
      // Coinbase adapters report.
      status: 'pending',
      orderId: orderId != null ? String(orderId) : undefined,
      instrument: fxcmSymbol(params.symbol),
      units: params.units > 0 ? amount * LOT_SIZE : -amount * LOT_SIZE
    }
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect FXCM to trade')
    const accountId = fxcmAccountId(conn)
    const symbol = fxcmSymbol(params.symbol)
    // Read the position first so we can report the closed size (close_all returns null).
    const model = await fxcmModel(conn, ['OpenPosition'])
    const forSymbol = (model.open_positions ?? []).filter((p) => p.currency === symbol)
    // Honour `side`. close_all_for_symbol flattens BOTH legs, so using it when
    // the caller asked for one side would silently close the other too — on a
    // hedged book that is an unrequested trade. Closing per-trade is the only
    // way to be selective, so a sided close walks the matching tradeIds.
    const matching = params.side
      ? forSymbol.filter((p) => (p.isBuy ? 'long' : 'short') === params.side)
      : forSymbol
    if (!matching.length) {
      return {
        provider: 'fxcm',
        status: 'unknown',
        instrument: symbol,
        units: 0,
        reason: params.side ? `No open ${params.side} position for ${symbol}` : `No open position for ${symbol}`
      }
    }
    const netUnits = matching.reduce((sum, p) => sum + numOr(p.amountK, 0) * LOT_SIZE * (p.isBuy ? 1 : -1), 0)
    if (params.side) {
      for (const p of matching) {
        if (!p.tradeId) continue
        await fxcmProxy(conn, 'POST', '/trading/close_trade', {
          trade_id: p.tradeId,
          amount: Math.max(1, Math.round(numOr(p.amountK, 0))),
          order_type: 'AtMarket',
          time_in_force: 'FOK'
        })
      }
    } else {
      await fxcmProxy(conn, 'POST', '/trading/close_all_for_symbol', {
        account_id: accountId,
        forSymbol: 'true',
        symbol,
        order_type: 'AtMarket',
        time_in_force: 'GTC'
      })
    }
    return {
      provider: 'fxcm',
      // Same reasoning as placeOrder: FXCM confirms nothing about the fill.
      status: 'pending',
      instrument: symbol,
      units: netUnits,
      price: num(matching[0]?.open)
    }
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect FXCM to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await fxcmCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: fxcmPollMs(params.interval),
      onError
    })
  }
}
