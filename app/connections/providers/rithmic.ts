// Rithmic — low-latency futures execution + market data via the R | Protocol API.
//
// Rithmic has NO REST/JSON API: it's Protocol Buffers over a TLS WebSocket, split
// across "plants" (history / ticker / order / pnl), each its own login. The browser
// can't reasonably hold that protobuf + session state, so this adapter is a thin
// client over the Nitro proxy `/api/connections/rithmic` — it builds a small JSON
// request and the server (server/utils/rithmic.ts) speaks the wire protocol. The
// pure pieces (symbol/exchange parsing, interval -> bar type, bar -> Candle, order
// mapping) live here and are unit-tested; the protobuf lives server-side.
//
// Connection: there is no single API key. The user supplies a Rithmic username +
// password, a system name (e.g. "Rithmic Paper Trading", "Apex", "TopstepTrader"), a
// gateway wss URL, and a Rithmic-approved app name/version. The username is stored as
// the connection `apiKey` (as IB/IQFeed repurpose it for their endpoint); the rest
// ride in `meta`. One login can reach several trading accounts (discovered at
// connect), targeted via the `account` selector.
//
// Symbology: futures need a symbol AND an exchange. Write `ESM5.CME` (dated) or a
// root like `ES.CME` / `ES` (front month is resolved for you via the ticker plant).
// Live candles poll the history endpoint, matching the IB/IQFeed model.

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
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { resolveInterval } from './lib/intervals'

// --- Symbol / exchange parsing (pure) ---------------------------------------

// Common futures roots -> their listing exchange, so a bare `ES` resolves sensibly.
// Anything not listed defaults to CME; users can always be explicit (`SYMBOL.EXCH`).
const ROOT_EXCHANGE: Record<string, string> = {
  ES: 'CME', NQ: 'CME', RTY: 'CME', EMD: 'CME',
  MES: 'CME', MNQ: 'CME', M2K: 'CME',
  '6E': 'CME', '6J': 'CME', '6B': 'CME', '6A': 'CME', '6C': 'CME', '6S': 'CME', '6N': 'CME', '6M': 'CME',
  YM: 'CBOT', ZB: 'CBOT', ZN: 'CBOT', ZF: 'CBOT', ZT: 'CBOT', UB: 'CBOT',
  ZC: 'CBOT', ZW: 'CBOT', ZS: 'CBOT', ZM: 'CBOT', ZL: 'CBOT',
  CL: 'NYMEX', NG: 'NYMEX', RB: 'NYMEX', HO: 'NYMEX', QM: 'NYMEX',
  GC: 'COMEX', SI: 'COMEX', HG: 'COMEX', MGC: 'COMEX', SIL: 'COMEX'
}

// Futures month codes; a symbol ending in one + a 1-2 digit year is a dated contract.
const DATED_RE = /[FGHJKMNQUVXZ]\d{1,2}$/i

/** Is this a specific contract month (ESM5) rather than a root (ES)? */
export function isDatedContract(symbol: string): boolean {
  const s = (symbol || '').trim()
  return s.length >= 3 && DATED_RE.test(s)
}

/** Parse a widget symbol into Rithmic's `{ symbol, exchange }`. Accepts
 *  `SYMBOL.EXCH` / `EXCH:SYMBOL`, or a bare symbol (exchange inferred from the root,
 *  defaulting to CME). The symbol may be a dated contract (ESM5) or a root (ES). */
export function parseRithmicSymbol(raw: string): { symbol: string; exchange: string } {
  const s = (raw || '').trim().toUpperCase()
  if (!s) throw new Error('A Rithmic symbol is required (e.g. ESM5.CME or ES)')
  const dot = s.match(/^([A-Z0-9]+)[.](([A-Z]+))$/) // ESM5.CME
  if (dot) return { symbol: dot[1]!, exchange: dot[2]! }
  const colon = s.match(/^([A-Z]+):([A-Z0-9]+)$/) // CME:ESM5
  if (colon) return { symbol: colon[2]!, exchange: colon[1]! }
  // Bare symbol: infer the exchange from the root (the alpha prefix).
  const root = s.replace(DATED_RE, '')
  return { symbol: s, exchange: ROOT_EXCHANGE[root] ?? ROOT_EXCHANGE[s] ?? 'CME' }
}

// --- Interval -> Rithmic bar type (pure) ------------------------------------

// Rithmic's BarType enum: SECOND_BAR=1, MINUTE_BAR=2, DAILY_BAR=3, WEEKLY_BAR=4.
// There's no native hour bar, so 1h/4h are minute bars with a 60/240 period.
const BAR_MINUTE = 2
const BAR_DAILY = 3
const BAR_WEEKLY = 4

interface BarSpec {
  barType: number
  period: number
  /** Seconds one bar spans — for sizing the replay window. */
  seconds: number
}

const BARS: Record<string, BarSpec> = {
  '1m': { barType: BAR_MINUTE, period: 1, seconds: 60 },
  '5m': { barType: BAR_MINUTE, period: 5, seconds: 300 },
  '15m': { barType: BAR_MINUTE, period: 15, seconds: 900 },
  '30m': { barType: BAR_MINUTE, period: 30, seconds: 1800 },
  '1h': { barType: BAR_MINUTE, period: 60, seconds: 3600 },
  '4h': { barType: BAR_MINUTE, period: 240, seconds: 14400 },
  '1d': { barType: BAR_DAILY, period: 1, seconds: 86400 },
  '1w': { barType: BAR_WEEKLY, period: 1, seconds: 604800 }
}

/** Resolve an interval string to a Rithmic bar spec (defaults to 1h). */
export function rithmicBar(interval?: string): BarSpec {
  // Unsupported intervals used to silently become 1h — see lib/intervals.
  return resolveInterval(interval, BARS, '1h', 'Rithmic')
}

/** Seconds-wide replay window to request so it contains ~`limit` bars despite
 *  overnight / weekend gaps (futures trade ~23h × 5 days). Over-requesting is cheap
 *  within Rithmic's ~10k cap; the caller slices to `limit`. */
export function replayWindowSeconds(interval: string | undefined, limit: number): number {
  const { seconds } = rithmicBar(interval)
  const pad = seconds >= 86400 ? 1.6 : 2.5 // daily/weekly close vs intraday session gaps
  return Math.ceil(seconds * Math.max(limit, 1) * pad)
}

interface RithmicBarRow {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume?: number
}

/** Map the proxy's normalized bars to ascending Candles (already numeric; toCandle
 *  guards against any non-finite row). `time` is the bar's epoch-second boundary. */
export function mapRithmicBars(bars: RithmicBarRow[]): Candle[] {
  return bars
    .map((b) => toCandle({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }))
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

// --- Order mapping (pure) ---------------------------------------------------

// Mirror server/utils/rithmic.ts enums (kept here so the mapper is pure + testable).
const TXN_BUY = 1
const TXN_SELL = 2
const PT_LIMIT = 1
const PT_MARKET = 2
const DUR = { DAY: 1, GTC: 2, IOC: 3, FOK: 4 } as const

export interface RithmicOrderArgs {
  quantity: number
  transactionType: number
  priceType: number
  duration: number
  price?: number
}

/** Build Rithmic order args from a widget OrderParams. Signed `units` -> side +
 *  absolute quantity; limit orders carry a price. Throws on zero units or a limit
 *  order without a price. */
export function rithmicOrderArgs(params: OrderParams): RithmicOrderArgs {
  if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const tif = (params.tif || '').toUpperCase()
  return {
    quantity: Math.abs(params.units),
    transactionType: params.units > 0 ? TXN_BUY : TXN_SELL,
    priceType: isLimit ? PT_LIMIT : PT_MARKET,
    duration: tif in DUR ? DUR[tif as keyof typeof DUR] : DUR.DAY,
    price: isLimit ? params.price : undefined
  }
}

// --- Proxy transport --------------------------------------------------------

interface RithmicCredInput {
  apiKey: string
  meta?: Record<string, string>
}

/** Assemble the credential block every proxy call carries. The username is the
 *  connection `apiKey`; the rest live in `meta`. */
function credBody(input: RithmicCredInput): Record<string, string> {
  const m = input.meta ?? {}
  return {
    gateway: m.gateway || '',
    system: m.system || '',
    user: input.apiKey || '',
    password: m.password || '',
    appName: m.appName || '',
    appVersion: m.appVersion || ''
  }
}

async function rithmicProxy<T>(op: string, input: RithmicCredInput, extra: Record<string, unknown> = {}): Promise<T> {
  return (await $fetch<unknown>('/api/connections/rithmic', {
    method: 'POST',
    body: { op, ...credBody(input), ...extra }
  })) as T
}

// Front-month resolution is one ticker-plant round trip; cache per gateway+root for
// the page session (the front month rolls monthly, not mid-session).
const frontMonthCache = new Map<string, { symbol: string; exchange: string }>()

/** Resolve a widget symbol to a concrete Rithmic contract, resolving the front month
 *  for roots (ES -> ESM5) and passing dated contracts through untouched. */
async function resolveContract(conn: ProviderConnection, raw: string): Promise<{ symbol: string; exchange: string }> {
  const parsed = parseRithmicSymbol(raw)
  if (isDatedContract(parsed.symbol)) return parsed
  const key = `${conn.meta?.gateway ?? ''}|${parsed.symbol}|${parsed.exchange}`
  const cached = frontMonthCache.get(key)
  if (cached) return cached
  try {
    const fm = await rithmicProxy<{ symbol?: string; exchange?: string }>('frontMonth', conn, {
      symbol: parsed.symbol,
      exchange: parsed.exchange
    })
    const resolved = { symbol: fm.symbol || parsed.symbol, exchange: fm.exchange || parsed.exchange }
    frontMonthCache.set(key, resolved)
    return resolved
  } catch {
    return parsed // fall back to the root; some symbols replay fine without resolution
  }
}

function requireAccount(conn: ProviderConnection): string {
  const id = conn.meta?.accountId
  if (!id) throw new Error('Rithmic account not resolved — reconnect the provider and pick an account')
  return id
}

async function rithmicCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const { symbol, exchange } = await resolveContract(conn, params.symbol)
  const { barType, period } = rithmicBar(params.interval)
  const finishIndex = Math.floor(Date.now() / 1000)
  const startIndex = finishIndex - replayWindowSeconds(params.interval, limit)
  const res = await rithmicProxy<{ bars?: RithmicBarRow[] }>('history', conn, {
    symbol,
    exchange,
    barType,
    period,
    startIndex,
    finishIndex,
    maxBars: limit
  })
  return mapRithmicBars(res.bars ?? []).slice(-limit)
}

/** Live data refreshes far faster intraday than for daily+ bars; poll to match
 *  (matching the IB/IQFeed cadence). */
function rithmicPollMs(interval?: string): number {
  const { seconds } = rithmicBar(interval)
  if (seconds <= 300) return 5_000
  if (seconds <= 3600) return 15_000
  return 60_000
}

// --- Provider ---------------------------------------------------------------

export const rithmic: MarketProvider = {
  id: 'rithmic',
  name: 'Rithmic',
  description:
    'Low-latency futures candles, account and trading via the Rithmic R | Protocol API (history, P&L and orders).',
  spec: {
    symbolFormat:
      'futures contract + exchange: dated (ESM5.CME) or a root (ES / ES.CME) for the front month; exchanges CME/CBOT/NYMEX/COMEX',
    symbolExamples: ['ES', 'ESM5.CME', 'NQ.CME', 'CL.NYMEX'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']
  },
  requiresKey: true,
  fields: [],
  scopes: ['both'],
  multiAccount: true,
  async validate({ apiKey, meta }) {
    const res = await rithmicProxy<{ environment?: 'practice' | 'live'; accounts?: ConnectionAccount[] }>('validate', {
      apiKey,
      meta
    })
    return { environment: res.environment, accounts: res.accounts ?? [] }
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Rithmic to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return rithmicCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Rithmic to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await rithmicCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: rithmicPollMs(params.interval),
      onError
    })
  },
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect Rithmic to read account data')
    const accountId = requireAccount(conn)
    const res = await rithmicProxy<{
      account?: {
        balance?: number
        margin?: number
        buyingPower?: number
        openPnl?: number
        dayPnl?: number
        cash?: number
      }
      positions?: unknown[]
    }>('account', conn, { accountId })
    const a = res.account ?? {}
    const balance = a.balance ?? 0
    return {
      provider: 'rithmic',
      accountId,
      currency: conn.meta?.currency || 'USD',
      balance,
      nav: balance + (a.openPnl ?? 0),
      unrealizedPL: a.openPnl ?? 0,
      realizedPL: a.dayPnl ?? 0,
      marginUsed: a.margin ?? 0,
      marginAvailable: a.buyingPower ?? 0,
      openPositionCount: (res.positions ?? []).length,
      openTradeCount: 0
    } satisfies AccountSummary
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect Rithmic to read positions')
    const accountId = requireAccount(conn)
    const res = await rithmicProxy<{
      positions?: { symbol: string; exchange?: string; netQuantity: number; avgPrice: number; openPnl: number; dayPnl: number }[]
    }>('positions', conn, { accountId })
    return (res.positions ?? [])
      .filter((p) => p.netQuantity !== 0)
      .map((p) => ({
        provider: 'rithmic',
        symbol: p.exchange ? `${p.symbol}.${p.exchange}` : p.symbol,
        units: p.netQuantity,
        side: (p.netQuantity > 0 ? 'long' : p.netQuantity < 0 ? 'short' : 'flat') as Position['side'],
        averagePrice: p.avgPrice ?? 0,
        unrealizedPL: p.openPnl ?? 0,
        realizedPL: 0,
        marginUsed: 0
      }))
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect Rithmic to trade')
    const accountId = requireAccount(conn)
    const { symbol, exchange } = await resolveContract(conn, params.symbol)
    const args = rithmicOrderArgs(params)
    const res = await rithmicProxy<{ orderId?: string }>('order', conn, { accountId, symbol, exchange, ...args })
    return {
      provider: 'rithmic',
      status: 'pending', // Rithmic acks acceptance; fills stream separately.
      orderId: res.orderId,
      instrument: `${symbol}.${exchange}`,
      units: params.units
    }
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect Rithmic to trade')
    const accountId = requireAccount(conn)
    const { symbol, exchange } = await resolveContract(conn, params.symbol)
    // Rithmic has a dedicated exit-position request that flattens the net position.
    await rithmicProxy('exit', conn, { accountId, symbol, exchange })
    return {
      provider: 'rithmic',
      status: 'pending',
      instrument: `${symbol}.${exchange}`,
      units: 0
    }
  }
}
