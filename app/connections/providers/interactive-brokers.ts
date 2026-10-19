// Interactive Brokers — the broadest multi-asset broker, via the Client Portal
// Web API. IB is "local" in a different sense than the browser-direct venues: the
// user runs IB's Client Portal Gateway on their own machine (default
// https://localhost:5000/v1/api) and logs in through its web UI, which holds the
// authenticated brokerage session. There is no API key — the connection stores
// only the gateway base URL (as `apiKey`). Every call funnels through the Nitro
// proxy at /api/connections/interactive-brokers, which reaches the loopback gateway
// server-side (the browser can't: self-signed cert + no CORS). See
// server/utils/interactiveBrokers.ts and docs/browser-direct-connectors.md.
//
// The Web API addresses instruments by numeric `conid`, not ticker, so the adapter
// resolves a symbol -> conid via /iserver/secdef/search (cached) before requesting
// history, positions or orders. Order placement walks IB's confirmation "reply"
// flow automatically. All response mapping normalizes onto the common widget
// contract so widgets treat IB like any other venue.

import type {
  AccountSummary,
  Candle,
  ClosePositionParams,
  DataParams,
  OrderParams,
  OrderResult,
  Position
} from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** Default Client Portal Gateway base when a connection somehow stored none. */
const DEFAULT_GATEWAY = 'https://localhost:5000/v1/api'

/** Common interval string -> IB `bar` size. */
function ibBar(interval?: string): string {
  const map: Record<string, string> = {
    '1m': '1min',
    '2m': '2min',
    '3m': '3min',
    '5m': '5min',
    '10m': '10min',
    '15m': '15min',
    '30m': '30min',
    '1h': '1h',
    '2h': '2h',
    '3h': '3h',
    '4h': '4h',
    '8h': '8h',
    '1d': '1d',
    '1w': '1w',
    '1M': '1m'
  }
  return map[(interval || '1h').trim()] ?? '1h'
}

/** Approximate seconds covered by one bar of the given interval, for sizing the
 *  `period` window that should yield ~`limit` bars. */
function barSeconds(interval?: string): number {
  const i = (interval || '1h').trim()
  const m = /^(\d+)\s*([mhdwM])$/.exec(i)
  if (!m) return 3600
  const n = Number(m[1])
  switch (m[2]) {
    case 'm':
      return n * 60
    case 'h':
      return n * 3600
    case 'd':
      return n * 86400
    case 'w':
      return n * 604800
    case 'M':
      return n * 2592000
    default:
      return 3600
  }
}

/** Build an IB `period` (total lookback) string covering ~`limit` bars. IB accepts
 *  {n}min|h|d|w|m|y; we pick the coarsest sensible unit so one request returns the
 *  whole span, then the caller slices to `limit`. */
function ibPeriod(interval: string | undefined, limit: number): string {
  const secs = barSeconds(interval) * Math.max(limit, 1)
  const days = Math.ceil(secs / 86400)
  if (days <= 1) return '1d'
  if (days <= 30) return `${days}d`
  const months = Math.ceil(days / 30)
  if (months <= 18) return `${months}m`
  return `${Math.ceil(months / 12)}y`
}

/** Rough poll cadence (ms) for live candles, by interval. */
function ibPollMs(interval?: string): number {
  const s = barSeconds(interval)
  if (s <= 120) return 3000
  if (s <= 1800) return 5000
  return 15000
}

// In-memory symbol -> conid cache, keyed by gateway base so two connections to
// different gateways don't collide. Lives for the page session (conids are stable).
const conidCache = new Map<string, number>()

interface IbHistoryBar {
  t?: number
  o?: number
  h?: number
  l?: number
  c?: number
  v?: number
}

interface IbSecdefSection {
  secType?: string
  months?: string
  exchange?: string
}

interface IbSecdefMatch {
  conid?: number | string
  symbol?: string
  description?: string
  companyName?: string
  companyHeader?: string
  secType?: string
  sections?: IbSecdefSection[]
}

interface IbSecdefInfo {
  conid?: number | string
  symbol?: string
  secType?: string
  maturityDate?: string
  tradingClass?: string
}

interface IbPosition {
  conid?: number | string
  contractDesc?: string
  ticker?: string
  position?: number | string
  avgPrice?: number | string
  avgCost?: number | string
  mktPrice?: number | string
  unrealizedPnl?: number | string
  realizedPnl?: number | string
  currency?: string
}

interface IbOrderReply {
  id?: string
  message?: string[]
  order_id?: string | number
  order_status?: string
  encrypt_message?: string
}

/** /iserver/account/order/status/{id} — the post-submit fill detail. */
interface IbOrderStatus {
  order_status?: string
  /** Filled quantity so far. */
  cum_fill?: number | string
  average_price?: number | string
  /** 'B' (buy) / 'S' (sell). */
  side?: string
}

/** Reach the IB gateway through the Nitro proxy (the only transport — IB has no
 *  browser-direct path). Resolves to the gateway's JSON verbatim. */
async function ibFetch(
  base: string,
  opts: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; query?: Record<string, string | number | boolean>; body?: unknown }
): Promise<unknown> {
  return $fetch<unknown>('/api/connections/interactive-brokers', {
    method: 'POST',
    body: { baseUrl: base, method: opts.method ?? 'GET', path: opts.path, query: opts.query, body: opts.body }
  })
}

/** A connection's gateway base URL (stored as the connection's `apiKey`). */
function gatewayBase(conn: ProviderConnection): string {
  return (conn.apiKey || DEFAULT_GATEWAY).trim().replace(/\/+$/, '')
}

/** IB serves `/portfolio/{account}/positions/{page}` 30 rows at a time. */
const IB_POSITIONS_PAGE_SIZE = 30
/** Stop after this many pages (~3000 positions) so a gateway that keeps
 *  returning full pages can never spin forever. */
const IB_POSITIONS_MAX_PAGES = 100

/**
 * Every open position, following IB's pagination.
 *
 * THE BUG THIS REPLACES. Both callers read `/positions/0` and stopped, so an
 * account with more than 30 positions was silently truncated: `fetchPositions`
 * reported a partial book, and `closePosition` threw "No open position for X"
 * for anything that happened to land on page 1+ — a position the user could see
 * in IB but not close here.
 */
async function ibAllPositions(base: string, accountId: string): Promise<IbPosition[]> {
  const all: IbPosition[] = []
  for (let page = 0; page < IB_POSITIONS_MAX_PAGES; page++) {
    const res = (await ibFetch(base, { path: `/portfolio/${accountId}/positions/${page}` })) as IbPosition[]
    const rows = Array.isArray(res) ? res : []
    all.push(...rows)
    // A short (or empty) page is the last one — IB has no total/next marker.
    if (rows.length < IB_POSITIONS_PAGE_SIZE) break
  }
  return all
}

/** IB security types we resolve. Anything else can still be reached with the
 *  explicit `conid:NNN` escape hatch. */
const SEC_TYPES = new Set(['STK', 'CASH', 'FUT', 'CRYPTO', 'IND', 'CFD', 'BOND', 'FUND', 'OPT', 'WAR'])

interface ParsedSymbol {
  /** Direct contract id — skip search entirely. */
  conid?: number
  secType: string
  /** What to search the gateway for (a ticker, or FX base currency). */
  search: string
  /** FX quote currency, when the symbol is a pair (EUR.USD -> 'USD'). */
  quote?: string
}

/** Interpret a widget symbol into an IB contract query. Precedence:
 *   1. `conid:265598`          — use the contract id verbatim (options, exotics).
 *   2. `FUT:ES` / `CASH:EUR.USD` / `CRYPTO:BTC` — explicit security type.
 *   3. `EUR.USD` / `EUR/USD`   — a 3+3 currency pair is inferred as FX (CASH).
 *   4. anything else           — a plain stock/ETF ticker (STK). */
function parseSymbol(raw: string): ParsedSymbol {
  const s = (raw || '').trim()
  if (!s) throw new Error('A symbol is required')
  const conidMatch = /^conid:(\d+)$/i.exec(s)
  if (conidMatch) return { conid: Number(conidMatch[1]), secType: 'STK', search: s }

  const typed = /^([a-z]+):(.+)$/i.exec(s)
  if (typed && SEC_TYPES.has(typed[1]!.toUpperCase())) {
    const secType = typed[1]!.toUpperCase()
    const rest = typed[2]!.trim().toUpperCase()
    if (secType === 'CASH') {
      const [b, q] = rest.split(/[./\-]/)
      return { secType, search: b || rest, quote: q }
    }
    return { secType, search: rest }
  }

  const fx = /^([a-z]{3})[./-]([a-z]{3})$/i.exec(s)
  if (fx) return { secType: 'CASH', search: fx[1]!.toUpperCase(), quote: fx[2]!.toUpperCase() }

  return { secType: 'STK', search: s.toUpperCase() }
}

/** Search the gateway for an instrument and return the matches. */
async function secdefSearch(base: string, symbol: string, secType: string): Promise<IbSecdefMatch[]> {
  const res = (await ibFetch(base, {
    path: '/iserver/secdef/search',
    query: { symbol, secType, name: false }
  })) as IbSecdefMatch[] | { error?: string }
  return Array.isArray(res) ? res : []
}

/** Pick the match for the requested security type — preferring an exact symbol +
 *  secType hit, then any match exposing that secType, then the first result. */
function pickMatch(matches: IbSecdefMatch[], parsed: ParsedSymbol): IbSecdefMatch | undefined {
  const hasSec = (m: IbSecdefMatch) =>
    m.secType === parsed.secType || (m.sections ?? []).some((sec) => sec.secType === parsed.secType)
  return (
    matches.find((m) => m.symbol?.toUpperCase() === parsed.search && hasSec(m)) ??
    matches.find(hasSec) ??
    matches[0]
  )
}

/** Resolve a futures underlying to its FRONT-MONTH tradable contract via
 *  /iserver/secdef/info (search alone returns the underlying, not a dated month). */
async function frontMonthFuture(base: string, match: IbSecdefMatch): Promise<number | undefined> {
  const section = (match.sections ?? []).find((s) => s.secType === 'FUT')
  const month = (section?.months ?? '').split(';').map((m) => m.trim()).filter(Boolean)[0]
  if (!month || match.conid == null) return num(match.conid)
  const info = (await ibFetch(base, {
    path: '/iserver/secdef/info',
    query: { conid: match.conid, secType: 'FUT', month, ...(section?.exchange ? { exchange: section.exchange } : {}) }
  })) as IbSecdefInfo[] | { error?: string }
  const contracts = Array.isArray(info) ? info : []
  return contracts.map((c) => num(c.conid)).find((c): c is number => c !== undefined) ?? num(match.conid)
}

/** Resolve a widget symbol to an IB contract id, cached. Handles stocks/ETFs, FX
 *  pairs, front-month futures, crypto, and the explicit `conid:` escape hatch.
 *  FX/futures resolution targets the primary listing / front month — pass an
 *  explicit `conid:NNN` for full control over exotics or specific expiries. */
async function resolveConid(base: string, symbol: string): Promise<number> {
  const parsed = parseSymbol(symbol)
  if (parsed.conid !== undefined) return parsed.conid

  const cacheKey = `${base}|${parsed.secType}|${parsed.search}|${parsed.quote ?? ''}`
  const cached = conidCache.get(cacheKey)
  if (cached !== undefined) return cached

  const matches = await secdefSearch(base, parsed.search, parsed.secType)
  const match = pickMatch(matches, parsed)
  if (!match) throw new Error(`No Interactive Brokers ${parsed.secType} contract found for ${symbol}`)

  const conid = parsed.secType === 'FUT' ? await frontMonthFuture(base, match) : num(match.conid)
  if (conid === undefined) throw new Error(`No Interactive Brokers contract found for ${symbol}`)
  conidCache.set(cacheKey, conid)
  return conid
}

async function ibCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const base = gatewayBase(conn)
  const conid = await resolveConid(base, params.symbol)
  const res = (await ibFetch(base, {
    path: '/iserver/marketdata/history',
    query: { conid, period: ibPeriod(params.interval, limit), bar: ibBar(params.interval), outsideRth: true }
  })) as { data?: IbHistoryBar[] }
  const rows = (res.data ?? [])
    .map((b) =>
      toCandle({ time: Math.floor(numOr(b.t, 0) / 1000), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })
    )
    .filter((c): c is Candle => c !== null)
  // IB returns the whole period at `bar` granularity; keep the most recent `limit`.
  return rows.slice(-limit)
}

/** Read one of IB's `{ amount, currency }` summary entries (lowercase keys). */
function summaryAmount(summary: Record<string, unknown>, key: string): number {
  const entry = summary[key] as { amount?: unknown } | undefined
  return numOr(entry?.amount, 0)
}

function summaryCurrency(summary: Record<string, unknown>): string {
  for (const key of ['netliquidation', 'totalcashvalue', 'availablefunds']) {
    const c = (summary[key] as { currency?: string } | undefined)?.currency
    if (c) return c
  }
  return 'USD'
}

function mapOrderStatus(status?: string): OrderResult['status'] {
  const s = (status || '').toLowerCase()
  if (s === 'filled') return 'filled'
  if (s === 'cancelled' || s === 'canceled') return 'cancelled'
  if (s === 'rejected') return 'rejected'
  if (s === 'submitted' || s === 'presubmitted' || s === 'pendingsubmit' || s === 'inactive') return 'pending'
  return s ? 'pending' : 'unknown'
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Submit one or more orders (a single order, or a parent + bracket children) and
 *  walk IB's confirmation flow: the first POST may return "reply" prompts (margin /
 *  size / disclosure warnings) that must each be confirmed before the orders go
 *  live. Returns the PRIMARY (first) order ack. Bounded so a misbehaving gateway
 *  can't loop. */
async function submitOrders(
  base: string,
  accountId: string,
  orders: Record<string, unknown>[]
): Promise<IbOrderReply> {
  let res = await ibFetch(base, {
    method: 'POST',
    path: `/iserver/account/${accountId}/orders`,
    body: { orders }
  })
  for (let i = 0; i < 6; i++) {
    const arr = (Array.isArray(res) ? res : [res]) as IbOrderReply[]
    const reply = arr.find((r) => r.id && Array.isArray(r.message) && r.order_id == null && r.order_status == null)
    if (!reply) {
      const placed = arr.find((r) => r.order_id != null || r.order_status != null)
      if (placed) return placed
      throw new Error(arr[0]?.message?.join(' ') || 'Interactive Brokers rejected the order')
    }
    res = await ibFetch(base, { method: 'POST', path: `/iserver/reply/${reply.id}`, body: { confirmed: true } })
  }
  throw new Error('Interactive Brokers order needs manual confirmation in the gateway')
}

/** Best-effort fill resolution: a fresh order ack is usually 'Submitted' with no
 *  price, so for market orders we briefly poll /order/status to upgrade the status
 *  and capture the average fill price + filled quantity. Bounded (~1.5s) so resting
 *  orders that won't fill immediately just return their pending state. */
async function resolveFill(
  base: string,
  orderId: string
): Promise<{ status: OrderResult['status']; price?: number; signedFilled?: number }> {
  let last: IbOrderStatus = {}
  for (let i = 0; i < 4; i++) {
    try {
      last = (await ibFetch(base, { path: `/iserver/account/order/status/${orderId}` })) as IbOrderStatus
    } catch {
      break
    }
    const st = mapOrderStatus(last.order_status)
    if (st === 'filled' || st === 'cancelled' || st === 'rejected') break
    await sleep(400)
  }
  const filled = num(last.cum_fill)
  const signedFilled =
    filled !== undefined ? (String(last.side ?? '').toUpperCase().startsWith('S') ? -filled : filled) : undefined
  return { status: mapOrderStatus(last.order_status), price: num(last.average_price), signedFilled }
}

function mapOrderResult(res: IbOrderReply, instrument: string, signedUnits: number): OrderResult {
  return {
    provider: 'interactive_brokers',
    status: mapOrderStatus(res.order_status),
    orderId: res.order_id != null ? String(res.order_id) : undefined,
    instrument,
    units: signedUnits
  }
}

/** Place orders, then (for market orders) upgrade the result with the resolved
 *  fill price/qty/status. `signedUnits` is the requested signed size, used as the
 *  units fallback when no fill has been reported yet. */
async function placeAndResolve(
  base: string,
  accountId: string,
  orders: Record<string, unknown>[],
  instrument: string,
  signedUnits: number,
  isMarket: boolean
): Promise<OrderResult> {
  const ack = await submitOrders(base, accountId, orders)
  const result = mapOrderResult(ack, instrument, signedUnits)
  if (!isMarket || ack.order_id == null) return result
  const fill = await resolveFill(base, String(ack.order_id))
  return {
    ...result,
    status: fill.status === 'unknown' ? result.status : fill.status,
    price: fill.price ?? result.price,
    units: fill.signedFilled ?? result.units
  }
}

export const interactiveBrokers: MarketProvider = {
  id: 'interactive_brokers',
  name: 'Interactive Brokers',
  description:
    'Multi-asset stocks, ETFs, futures, options and FX via the local IB Client Portal Gateway (data, account and trading).',
  spec: {
    symbolFormat:
      'ticker for stocks/ETFs (AAPL); EUR.USD for FX; prefix for others (FUT:ES, CRYPTO:BTC); or conid:12345',
    symbolExamples: ['AAPL', 'EUR.USD', 'FUT:ES'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  requiresKey: true,
  scopes: ['both'],
  multiAccount: true,
  fields: [],
  async validate({ apiKey }) {
    const base = (apiKey || DEFAULT_GATEWAY).trim().replace(/\/+$/, '')
    // /iserver/accounts both proves the gateway is up + logged in AND initializes
    // the brokerage session needed by later calls; it lists every account the
    // login reaches. A failure here means the gateway is down or not authenticated.
    let res: { accounts?: string[]; aliases?: Record<string, string> }
    try {
      res = (await ibFetch(base, { path: '/iserver/accounts' })) as typeof res
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      throw new Error(
        /reach|refused|502|gateway/i.test(msg)
          ? 'Could not reach the IB Client Portal Gateway. Start it, log in, then connect.'
          : `Interactive Brokers gateway not authenticated — log in to the Client Portal Gateway. (${msg})`
      )
    }
    const ids = (res.accounts ?? []).filter(Boolean)
    if (!ids.length) throw new Error('No Interactive Brokers accounts found — log in to the gateway first')

    // Enrich with currency + a friendly label from /portfolio/accounts (which also
    // primes the portfolio session). Tolerate its absence — fall back to the id.
    const aliases = res.aliases ?? {}
    let portfolio: { id?: string; accountId?: string; displayName?: string; currency?: string }[] = []
    try {
      portfolio = (await ibFetch(base, { path: '/portfolio/accounts' })) as typeof portfolio
    } catch {
      portfolio = []
    }
    const byId = new Map(portfolio.map((p) => [p.accountId || p.id || '', p]))
    const accounts: ConnectionAccount[] = ids.map((id) => {
      const p = byId.get(id)
      return { id, label: aliases[id] || p?.displayName || id, currency: p?.currency }
    })
    return { accounts }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Interactive Brokers to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return ibCandles(conn, params, limit)
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Interactive Brokers to read account data')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('Interactive Brokers account not resolved — reconnect the provider')
    const base = gatewayBase(conn)
    const summary = (await ibFetch(base, { path: `/portfolio/${accountId}/summary` })) as Record<string, unknown>
    const nav = summaryAmount(summary, 'netliquidation')
    return {
      provider: 'interactive_brokers',
      accountId,
      currency: summaryCurrency(summary),
      balance: summaryAmount(summary, 'totalcashvalue'),
      nav,
      unrealizedPL: summaryAmount(summary, 'unrealizedpnl'),
      realizedPL: summaryAmount(summary, 'realizedpnl'),
      marginUsed: summaryAmount(summary, 'maintmarginreq') || summaryAmount(summary, 'initmarginreq'),
      marginAvailable: summaryAmount(summary, 'availablefunds') || summaryAmount(summary, 'buyingpower'),
      openPositionCount: 0,
      openTradeCount: 0
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Interactive Brokers to read positions')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('Interactive Brokers account not resolved — reconnect the provider')
    const base = gatewayBase(conn)
    const res = await ibAllPositions(base, accountId)
    return res
      .filter((p) => numOr(p.position, 0) !== 0)
      .map((p) => {
        const units = numOr(p.position, 0)
        const side: Position['side'] = units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
        return {
          provider: 'interactive_brokers',
          symbol: p.ticker || p.contractDesc || String(p.conid ?? ''),
          units,
          side,
          averagePrice: num(p.avgPrice) ?? numOr(p.avgCost, 0),
          unrealizedPL: numOr(p.unrealizedPnl, 0),
          realizedPL: numOr(p.realizedPnl, 0),
          marginUsed: 0
        }
      })
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Interactive Brokers to trade')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('Interactive Brokers account not resolved — reconnect the provider')
    if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
    const isLimit = params.type === 'limit'
    if (isLimit && !params.price) throw new Error('Limit orders require a price')
    const base = gatewayBase(conn)
    const conid = await resolveConid(base, params.symbol)
    const parentSide = params.units > 0 ? 'BUY' : 'SELL'
    const childSide = parentSide === 'BUY' ? 'SELL' : 'BUY'
    const qty = Math.abs(params.units)
    // Protective exits ride as bracket children linked to the parent via cOID; the
    // gateway makes them OCA + contingent on the parent fill. takeProfit -> LMT,
    // stopLoss -> STP, both opposite side, same size, resting (GTC).
    const hasBracket = !!(params.takeProfit || params.stopLoss)
    const cOID = hasBracket ? `nexow-${crypto.randomUUID()}` : undefined
    const parent: Record<string, unknown> = {
      conid,
      orderType: isLimit ? 'LMT' : 'MKT',
      side: parentSide,
      quantity: qty,
      tif: params.tif || (isLimit ? 'GTC' : 'DAY')
    }
    if (isLimit) parent.price = params.price
    if (cOID) parent.cOID = cOID
    const orders: Record<string, unknown>[] = [parent]
    if (params.takeProfit) {
      orders.push({ conid, orderType: 'LMT', side: childSide, quantity: qty, tif: 'GTC', price: params.takeProfit, parentId: cOID })
    }
    if (params.stopLoss) {
      orders.push({ conid, orderType: 'STP', side: childSide, quantity: qty, tif: 'GTC', price: params.stopLoss, parentId: cOID })
    }
    return placeAndResolve(base, accountId, orders, params.symbol.toUpperCase(), params.units, !isLimit)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Interactive Brokers to trade')
    const accountId = conn.meta?.accountId
    if (!accountId) throw new Error('Interactive Brokers account not resolved — reconnect the provider')
    const base = gatewayBase(conn)
    const conid = await resolveConid(base, params.symbol)
    const positions = await ibAllPositions(base, accountId)
    const pos = positions.find((p) => numOr(p.conid, -1) === conid && numOr(p.position, 0) !== 0)
    if (!pos) throw new Error(`No open Interactive Brokers position for ${params.symbol}`)
    const units = numOr(pos.position, 0)
    // Close = market order for the opposite side of the full net position.
    const order: Record<string, unknown> = {
      conid,
      orderType: 'MKT',
      side: units > 0 ? 'SELL' : 'BUY',
      quantity: Math.abs(units),
      tif: 'DAY'
    }
    return placeAndResolve(base, accountId, [order], params.symbol.toUpperCase(), -units, true)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Interactive Brokers to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await ibCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: ibPollMs(params.interval),
      onError
    })
  }
}
