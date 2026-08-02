// Polymarket — on-chain prediction market on Polygon (the largest by volume). An
// "instrument" here is ONE outcome token of a binary market; its price is the
// market's implied probability, quoted 0–1 in dollars (each share settles at $1 if
// the outcome happens, $0 otherwise). So a Polymarket "candle" is a probability
// line, not a typical OHLCV bar.
//
// Everything public is KEYLESS and CORS `*`, so it's called straight from the
// browser — no key, no Nitro proxy (the LMAX public-data shape). Three public APIs:
//   - Gamma  (gamma-api.polymarket.com)  — market metadata; resolves a human market
//     `slug` (or 0x condition id) to the CLOB token ids of its Yes/No outcomes.
//   - CLOB   (clob.polymarket.com)       — `/prices-history` is the price series the
//     charts are built from (sampled at a `fidelity` in minutes over a window).
//   - Data   (data-api.polymarket.com)   — read-only portfolio BY WALLET ADDRESS:
//     `/positions` and `/value`. A public 0x address (no secret) is the only thing a
//     "connection" adds, so a user can watch their own positions, value and P&L.
//
// NO ORDER PLACEMENT. Polymarket order entry is on-chain: every order is an EIP-712
// struct signed with the wallet's secp256k1 private key, and trading also needs
// one-time USDC + CTF allowances granted to the Exchange contract. That means
// holding a raw EVM private key in browser/Nexow JS — the exact key-downgrade this
// codebase refuses (cf. the Coinbase EC-key reasoning in ./lib/direct). So this
// connector is data + read-only portfolio; place orders with Polymarket's own
// clob-client / UI. The catalog marks it `trading: false` to say so honestly.

import type { AccountSummary, Candle, DataParams, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

const GAMMA_BASE = 'https://gamma-api.polymarket.com'
const CLOB_BASE = 'https://clob.polymarket.com'
const DATA_BASE = 'https://data-api.polymarket.com'

/** Nexow interval -> CLOB `fidelity` (the prices-history sampling resolution, in
 *  MINUTES). The same map doubles as the set of accepted intervals. */
const FIDELITY_MINUTES: Record<string, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
  '1d': 1440,
  '1w': 10080
}

export const POLYMARKET_INTERVALS = Object.keys(FIDELITY_MINUTES)

/** Resolve an interval string to its prices-history fidelity in minutes (default 1h). */
export function polymarketFidelityMinutes(interval?: string): number {
  return FIDELITY_MINUTES[(interval || '1h').trim()] ?? FIDELITY_MINUTES['1h']!
}

/** One bar's nominal width in seconds — used to size the history lookback window. */
export function polymarketIntervalSeconds(interval?: string): number {
  return polymarketFidelityMinutes(interval) * 60
}

// --- Symbol addressing ------------------------------------------------------
// A Polymarket instrument is one outcome token. Users can name it three ways:
//   - a raw CLOB token id     — a ~70+ digit decimal (the ERC-1155 asset id);
//   - a 0x… condition id      — the market, + an optional outcome selector;
//   - a human market `slug`   — + an optional outcome selector.
// The outcome selector is appended with ':' or '#': `slug:Yes`, `slug:No`,
// `slug#1`. Yes/first outcome is the default. Token ids already pin the outcome,
// so they take no selector.

/** A CLOB token id: a long all-digit decimal (ERC-1155 asset id). */
function isTokenId(s: string): boolean {
  return /^\d{16,}$/.test(s)
}

/** A market condition id: 0x + 64 hex chars. */
function isConditionId(s: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(s)
}

export interface PolymarketSymbol {
  /** Set when the symbol is already a concrete outcome token id. */
  tokenId?: string
  /** Set when the symbol addresses a market that still needs resolving. */
  slug?: string
  conditionId?: string
  /** Outcome selector for slug/condition forms: a label ('Yes'/'No') or index string. */
  outcome?: string
}

/** Parse a user symbol into how it addresses a Polymarket outcome token. Throws on
 *  empty input (there is no sensible default market). Pure — no network. */
export function parsePolymarketSymbol(symbol: string): PolymarketSymbol {
  const raw = (symbol || '').trim()
  if (!raw) throw new Error('Set a Polymarket market slug or token id (e.g. "will-it-rain-tomorrow:Yes")')
  if (isTokenId(raw)) return { tokenId: raw }
  // Split a trailing outcome selector off a slug / condition id.
  const m = raw.match(/^(.*?)[:#]([^:#]+)$/)
  const base = (m ? m[1]! : raw).trim()
  const outcome = m ? m[2]!.trim() : undefined
  if (isTokenId(base)) return { tokenId: base }
  if (isConditionId(base)) return { conditionId: base, outcome }
  return { slug: base.toLowerCase(), outcome }
}

/** Choose an outcome token from a market's parallel `clobTokenIds` / `outcomes`
 *  arrays (Gamma serves both as JSON-encoded strings). A numeric selector is an
 *  index; a text selector matches an outcome label case-insensitively (with the
 *  usual yes->0 / no->1 fallback); no selector picks the first outcome. */
export function pickOutcomeToken(clobTokenIds: unknown, outcomes: unknown, selector?: string): string {
  const tokens = parseJsonArray(clobTokenIds)
  if (!tokens.length) throw new Error('Polymarket market has no tradable outcome tokens')
  const labels = parseJsonArray(outcomes)
  let idx = 0
  const sel = selector?.trim()
  if (sel) {
    if (/^\d+$/.test(sel)) {
      idx = Number(sel)
    } else {
      const byLabel = labels.findIndex((l) => l.toLowerCase() === sel.toLowerCase())
      if (byLabel >= 0) idx = byLabel
      else if (/^y(es)?$/i.test(sel)) idx = 0
      else if (/^n(o)?$/i.test(sel)) idx = 1
      else throw new Error(`Polymarket market has no "${sel}" outcome (has: ${labels.join(', ') || '—'})`)
    }
  }
  const token = tokens[idx]
  if (!token) throw new Error(`Polymarket market has no outcome #${idx}`)
  return token
}

/** Gamma encodes array fields as JSON strings (`'["Yes","No"]'`); tolerate either a
 *  real array or that string form, and ignore anything else. */
function parseJsonArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String)
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v)
      return Array.isArray(parsed) ? parsed.map(String) : []
    } catch {
      return []
    }
  }
  return []
}

// --- Candle mapping ---------------------------------------------------------

/** One prices-history point: `t` epoch SECONDS, `p` price in [0,1]. */
export interface PricePoint {
  t?: number
  p?: number
}

/** A price point becomes a flat candle (o=h=l=c=p): the series is a sampled price,
 *  not OHLC, so a probability line is the honest rendering. Volume is unavailable
 *  per point. Returns null when the point has no finite time/price. */
export function pricePointToCandle(pt: PricePoint): Candle | null {
  const time = pt.t
  const price = pt.p
  if (typeof time !== 'number' || !Number.isFinite(time) || time <= 0) return null
  if (typeof price !== 'number' || !Number.isFinite(price)) return null
  return { time: Math.floor(time), open: price, high: price, low: price, close: price, volume: 0 }
}

// --- Portfolio (Data API) mapping -------------------------------------------

/** One open position from the Data API (`/positions?user=`). Numbers are JSON
 *  numbers here (unlike the all-strings CLOB/account APIs elsewhere). */
export interface PolymarketRawPosition {
  asset?: string
  conditionId?: string
  size?: number
  avgPrice?: number
  curPrice?: number
  currentValue?: number
  cashPnl?: number
  realizedPnl?: number
  title?: string
  slug?: string
  outcome?: string
}

/** A re-chartable symbol for a held outcome: `slug:Outcome` (so the position list
 *  links straight back to its chart), falling back to the asset token id. */
export function positionSymbol(p: PolymarketRawPosition): string {
  if (p.slug && p.outcome) return `${p.slug}:${p.outcome}`
  return p.slug || String(p.asset ?? '')
}

/** Map a Data API position to the normalized shape. Outcome tokens are only ever
 *  held long (a "short" is just holding the opposite outcome), so side is long.
 *  `cashPnl` is the open (unrealized) P&L; `currentValue` is the capital at work. */
export function mapPolymarketPosition(p: PolymarketRawPosition): Position {
  const units = numOr(p.size, 0)
  return {
    provider: 'polymarket',
    symbol: positionSymbol(p),
    units,
    side: units > 0 ? 'long' : 'flat',
    averagePrice: numOr(p.avgPrice, 0),
    unrealizedPL: numOr(p.cashPnl, 0),
    realizedPL: numOr(p.realizedPnl, 0),
    marginUsed: numOr(p.currentValue, 0)
  }
}

/** Validate + normalize an EVM wallet address (the only "credential" Polymarket
 *  takes — a public proxy-wallet address for the read-only portfolio view). */
export function normalizeAddress(address: string): string {
  const a = (address || '').trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) {
    throw new Error('Enter a valid Polygon wallet address (0x… 40 hex chars) to track your Polymarket portfolio')
  }
  return a.toLowerCase()
}

/** A short 0x1234…abcd label for an address. */
function shortAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

// --- Network (browser-direct, keyless) --------------------------------------
// Not unit-tested (live HTTP); the pure mappers above are. Mirrors the lmax split.

/** Gamma market fields we read. */
interface GammaMarket {
  slug?: string
  conditionId?: string
  clobTokenIds?: unknown
  outcomes?: unknown
}

// Slug/condition -> outcome-token resolution is stable for a market's lifetime, so
// cache it briefly to keep slug charts from re-hitting Gamma on every poll.
const RESOLVE_TTL_MS = 5 * 60_000
const tokenCache = new Map<string, { at: number; token: string }>()

function polymarketErr(err: unknown, fallback: string): Error {
  const e = err as { data?: { message?: string; error?: string }; statusMessage?: string; message?: string }
  return new Error(e.data?.message || e.data?.error || e.statusMessage || e.message || fallback)
}

/** Resolve any user symbol to a concrete CLOB outcome-token id (via Gamma for
 *  slug/condition forms; token ids pass straight through). Cached per symbol. */
async function resolveTokenId(symbol: string): Promise<string> {
  const parsed = parsePolymarketSymbol(symbol)
  if (parsed.tokenId) return parsed.tokenId

  const cacheKey = `${parsed.slug ?? parsed.conditionId}|${parsed.outcome ?? ''}`
  const hit = tokenCache.get(cacheKey)
  if (hit && Date.now() - hit.at < RESOLVE_TTL_MS) return hit.token

  const query = parsed.conditionId ? { condition_ids: parsed.conditionId } : { slug: parsed.slug! }
  let markets: GammaMarket[]
  try {
    markets = await $fetch<GammaMarket[]>(`${GAMMA_BASE}/markets`, { query })
  } catch (err) {
    throw polymarketErr(err, 'Could not reach Polymarket (Gamma) to resolve that market')
  }
  const market = Array.isArray(markets) ? markets[0] : undefined
  if (!market) {
    const what = parsed.conditionId ?? parsed.slug
    throw new Error(`No Polymarket market found for "${what}"`)
  }
  const token = pickOutcomeToken(market.clobTokenIds, market.outcomes, parsed.outcome)
  tokenCache.set(cacheKey, { at: Date.now(), token })
  return token
}

interface PricesHistoryResponse {
  history?: PricePoint[]
}

/** Fetch up to `limit` price-series candles for a symbol from the CLOB
 *  prices-history endpoint, sized by interval. */
async function polymarketCandles(symbol: string, interval: string | undefined, limit: number): Promise<Candle[]> {
  const tokenId = await resolveTokenId(symbol)
  const fidelity = polymarketFidelityMinutes(interval)
  const endTs = Math.floor(Date.now() / 1000)
  const startTs = endTs - fidelity * 60 * limit
  let res: PricesHistoryResponse
  try {
    res = await $fetch<PricesHistoryResponse>(`${CLOB_BASE}/prices-history`, {
      query: { market: tokenId, startTs, endTs, fidelity }
    })
  } catch (err) {
    throw polymarketErr(err, 'Polymarket prices-history request failed')
  }
  const candles = (res.history ?? [])
    .map(pricePointToCandle)
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time)
  return limit < candles.length ? candles.slice(-limit) : candles
}

/** Intraday probability moves matter more often; poll those faster. */
function polymarketPollMs(interval?: string): number {
  return polymarketFidelityMinutes(interval) < 60 ? 15_000 : 30_000
}

async function fetchPortfolio<T>(base: string, path: string, address: string): Promise<T> {
  try {
    const data = await $fetch<T>(`${base}${path}`, { query: { user: address } })
    return data as T
  } catch (err) {
    throw polymarketErr(err, 'Polymarket portfolio request failed')
  }
}

export const polymarket: MarketProvider = {
  id: 'polymarket',
  name: 'Polymarket',
  description:
    'Prediction-market probabilities (politics, macro, sports, crypto) from Polymarket — keyless price history, plus a read-only portfolio view for any wallet address.',
  spec: {
    symbolFormat:
      'market slug, optionally with an outcome — "slug" or "slug:Yes"/"slug:No"/"slug#1"; a raw CLOB token id or a 0x condition id are also accepted',
    // Live, long-dated slugs verified against the venue (2026-08-02). The three
    // that shipped here before — presidential-election-winner-2024,
    // will-it-rain-in-nyc-today, btc-above-100k-eoy — did not resolve at all:
    // the first had settled and the other two were never real slugs, so every
    // one of them threw "No Polymarket market found". Prediction markets close,
    // so these WILL rot too; test/live/live-serverside.test.ts asserts each still
    // resolves, which is what turns that rot into a failing run instead of a
    // builder confidently emitting a symbol the venue rejects.
    symbolExamples: [
      'will-china-invade-taiwan-before-2027',
      'will-the-us-invade-iran-before-2027:Yes',
      'will-bernie-sanders-win-the-2028-democratic-presidential-nomination-879'
    ],
    intervals: POLYMARKET_INTERVALS
  },
  // Charts are keyless; a connection only adds a wallet address for the read-only
  // portfolio view (so the connect form requires the address, but data does not).
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }): Promise<ValidateResult> {
    // The "key" is a public wallet address. Validate its shape, then confirm it's
    // reachable on the Data API (which answers for any address, value 0 if unseen).
    const address = normalizeAddress(apiKey)
    await fetchPortfolio<unknown>(DATA_BASE, '/value', address)
    const accounts: ConnectionAccount[] = [{ id: address, label: shortAddress(address), currency: 'USDC' }]
    return { accounts }
  },
  async fetchHistory(params: DataParams) {
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
    return polymarketCandles(params.symbol, params.interval, limit)
  },
  subscribe(params, _conn, cb, onError) {
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await polymarketCandles(params.symbol, params.interval, 2)).at(-1),
      onValue: cb,
      baseMs: polymarketPollMs(params.interval),
      onError
    })
  },
  async fetchAccount(conn: ProviderConnection | null): Promise<AccountSummary> {
    const address = portfolioAddress(conn)
    const [valueRes, positions] = await Promise.all([
      fetchPortfolio<{ value?: number }[]>(DATA_BASE, '/value', address),
      fetchPortfolio<PolymarketRawPosition[]>(DATA_BASE, '/positions', address)
    ])
    const value = numOr(valueRes?.[0]?.value, 0)
    const open = (positions ?? []).filter((p) => numOr(p.size, 0) !== 0)
    const unrealized = open.reduce((s, p) => s + numOr(p.cashPnl, 0), 0)
    const realized = open.reduce((s, p) => s + numOr(p.realizedPnl, 0), 0)
    return {
      provider: 'polymarket',
      accountId: address,
      currency: 'USDC',
      // The Data API exposes the value OF the positions, not a separate USDC cash
      // balance (that needs the keyed account API), so balance == NAV here.
      balance: value,
      nav: value,
      unrealizedPL: unrealized,
      realizedPL: realized,
      marginUsed: 0,
      marginAvailable: 0,
      openPositionCount: open.length,
      openTradeCount: open.length
    }
  },
  async fetchPositions(conn: ProviderConnection | null): Promise<Position[]> {
    const address = portfolioAddress(conn)
    const positions = await fetchPortfolio<PolymarketRawPosition[]>(DATA_BASE, '/positions', address)
    return (positions ?? []).filter((p) => numOr(p.size, 0) !== 0).map(mapPolymarketPosition)
  }
}

/** The wallet address a portfolio read targets — the connection's stored address
 *  (apiKey slot), or the chosen account id. Throws with guidance when absent. */
function portfolioAddress(conn: ProviderConnection | null): string {
  const candidate = conn?.apiKey || conn?.meta?.accountId
  if (!candidate) {
    throw new Error('Add your Polymarket wallet address to this connection to read positions and value')
  }
  return normalizeAddress(candidate)
}
