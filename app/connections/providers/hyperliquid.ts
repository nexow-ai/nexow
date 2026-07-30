// Hyperliquid — on-chain perp/spot order-book DEX (its own L1), data + read-only
// portfolio.
//
// Everything here is KEYLESS and CORS `*` (verified — the info API answers POST
// with Access-Control-Allow-Origin: * and a preflight that allows content-type),
// so every call runs straight from the browser — no key, no Nitro proxy (the
// Polymarket shape). Two public surfaces:
//   - POST https://api.hyperliquid.xyz/info — `candleSnapshot` for history and
//     `clearinghouseState` for any wallet's margin summary + open perp positions.
//   - wss://api.hyperliquid.xyz/ws — the `candle` subscription streams the
//     forming bar live.
//
// NO ORDER PLACEMENT. Hyperliquid order entry is on-chain: every action is an
// EIP-712 struct signed with a wallet's secp256k1 private key (keccak hashing +
// msgpack action digests), which would mean holding a raw EVM private key in
// browser/Nexow JS — the exact key-downgrade this codebase refuses (cf. the
// Polymarket header and the Coinbase EC-key reasoning in ./lib/direct). So this
// connector is data + read-only portfolio BY WALLET ADDRESS: the connection
// stores a public 0x address and nothing else, and this adapter deliberately
// NEVER reads the apiKey slot (where a venues-JSON field currently offers to
// collect a "Private key or API wallet key" — the manifest asks for that field
// to be dropped). Place orders with Hyperliquid's own UI/SDK; the catalog marks
// the venue `trading: false` to say so honestly.
//
// Quirks this adapter normalizes:
//  - Instruments are bare coin names (`BTC`, not BTC-USD): perps are coins,
//    spot pairs are `PURR/USDC`-style or `@<index>` forms (passed through).
//  - Candles come as objects `{ t, T, s, i, o, c, h, l, v, n }` with ms times
//    and string OHLCV, oldest-first.
//  - The account currency is USDC (all perp margin is USDC-denominated).

import type { AccountSummary, Candle, DataParams, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

const INFO_URL = 'https://api.hyperliquid.xyz/info'
const PUBLIC_WS = 'wss://api.hyperliquid.xyz/ws'

// ---------------------------------------------------------------------------
// Pure symbol / interval / candle / portfolio mappers (browser-safe).
// ---------------------------------------------------------------------------

// Suffixes users paste from other venues that Hyperliquid coins don't carry.
const COIN_SUFFIXES = ['PERP', 'USDT', 'USDC', 'USD']

/** Canonical Hyperliquid coin: a bare uppercase name (`BTC`). Strips separators
 *  and a trailing PERP/USD(T/C) quote (`BTC-PERP`, `BTCUSD` -> `BTC`); spot
 *  forms (`PURR/USDC`, `@142`) pass through unchanged. Defaults to BTC. */
export function hyperliquidCoin(symbol: string): string {
  const raw = (symbol || 'BTC').trim()
  if (!raw) return 'BTC'
  if (raw.startsWith('@')) return raw // spot pair by index
  if (raw.includes('/')) return raw.toUpperCase() // spot pair by name
  let s = raw.toUpperCase().replace(/[\s]/g, '')
  s = s.replace(/[-_](PERP|USDT|USDC|USD)$/, '')
  for (const q of COIN_SUFFIXES) {
    if (s.length > q.length && s.endsWith(q)) return s.slice(0, -q.length)
  }
  return s
}

// Interval string -> { Hyperliquid interval, seconds } (the API uses the same
// tokens we do; seconds size the candleSnapshot window).
const INTERVALS: Record<string, number> = {
  '1m': 60,
  '3m': 180,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '2h': 7200,
  '4h': 14_400,
  '8h': 28_800,
  '12h': 43_200,
  '1d': 86_400,
  '1w': 604_800
}

/** Resolve an interval string to Hyperliquid's token (defaults to 1h). */
export function hyperliquidInterval(interval?: string): string {
  const t = (interval || '1h').trim()
  return t in INTERVALS ? t : '1h'
}

/** One bar's width in seconds — used to size the history lookback window. */
export function hyperliquidIntervalSeconds(interval?: string): number {
  return INTERVALS[hyperliquidInterval(interval)]!
}

/** One candleSnapshot / WS candle: ms times, string OHLCV. */
export interface HyperliquidRawCandle {
  t?: number
  o?: string | number
  h?: string | number
  l?: string | number
  c?: string | number
  v?: string | number
}

/** Map Hyperliquid candles to ascending normalized candles (t ms -> unix
 *  seconds), dropping any non-finite row rather than charting a NaN. */
export function mapHyperliquidCandles(rows: HyperliquidRawCandle[] | undefined): Candle[] {
  return (rows ?? [])
    .map((r) =>
      toCandle({ time: r.t != null ? Math.floor(Number(r.t) / 1000) : NaN, open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v })
    )
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time)
}

/** Validate + normalize an EVM wallet address (the only "credential" this venue
 *  takes — a public address for the read-only portfolio view). */
export function normalizeHyperliquidAddress(address: string): string {
  const a = (address || '').trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) {
    throw new Error('Enter a valid wallet address (0x… 40 hex chars) to track your Hyperliquid portfolio')
  }
  return a.toLowerCase()
}

/** A short 0x1234…abcd label for an address. */
function shortAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

/** One clearinghouseState perp position (inside assetPositions[].position). */
export interface HyperliquidRawPosition {
  coin?: string
  /** Signed size: positive = long, negative = short. */
  szi?: string | number
  entryPx?: string | number
  unrealizedPnl?: string | number
  marginUsed?: string | number
}

/** Map a clearinghouseState position to the normalized shape. `szi` is already
 *  signed, so the side falls straight out of it. */
export function mapHyperliquidPosition(p: HyperliquidRawPosition): Position {
  const units = numOr(p.szi, 0)
  return {
    provider: 'hyperliquid',
    symbol: String(p.coin ?? ''),
    units,
    side: units > 0 ? 'long' : units < 0 ? 'short' : 'flat',
    averagePrice: numOr(p.entryPx, 0),
    unrealizedPL: numOr(p.unrealizedPnl, 0),
    realizedPL: 0,
    marginUsed: numOr(p.marginUsed, 0)
  }
}

/** The clearinghouseState fields we read. */
export interface HyperliquidClearinghouseState {
  marginSummary?: {
    accountValue?: string | number
    totalMarginUsed?: string | number
  }
  withdrawable?: string | number
  assetPositions?: { position?: HyperliquidRawPosition }[]
}

/** Map a wallet's clearinghouseState to the normalized AccountSummary. The
 *  account value includes open unrealized P&L, so cash backs it out. */
export function mapHyperliquidAccount(state: HyperliquidClearinghouseState, accountId: string): AccountSummary {
  const positions = (state.assetPositions ?? [])
    .map((p) => p.position)
    .filter((p): p is HyperliquidRawPosition => !!p && numOr(p.szi, 0) !== 0)
  const nav = numOr(state.marginSummary?.accountValue, 0)
  const upl = positions.reduce((s, p) => s + numOr(p.unrealizedPnl, 0), 0)
  return {
    provider: 'hyperliquid',
    accountId,
    currency: 'USDC',
    balance: nav - upl,
    nav,
    unrealizedPL: upl,
    realizedPL: 0,
    marginUsed: numOr(state.marginSummary?.totalMarginUsed, 0),
    marginAvailable: numOr(state.withdrawable, 0),
    openPositionCount: positions.length,
    openTradeCount: positions.length
  }
}

// ---------------------------------------------------------------------------
// Network — browser-direct, keyless (info API is CORS `*`).
// ---------------------------------------------------------------------------

function hyperliquidErr(err: unknown, fallback: string): Error {
  const e = err as { data?: { message?: string }; statusMessage?: string; message?: string }
  return new Error(e.data?.message || e.statusMessage || e.message || fallback)
}

/** POST one info-API request body and return the parsed response. */
async function info<T>(body: Record<string, unknown>): Promise<T> {
  try {
    const data = await $fetch<T>(INFO_URL, { method: 'POST', body })
    return data as T
  } catch (err) {
    throw hyperliquidErr(err, 'Hyperliquid request failed')
  }
}

async function hyperliquidHistory(params: DataParams): Promise<Candle[]> {
  const coin = hyperliquidCoin(params.symbol)
  const interval = hyperliquidInterval(params.interval)
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
  // candleSnapshot is windowed by start/end (ms); span `limit` bars back from now
  // (a little padding so the forming bar is included).
  const endTime = Date.now()
  const startTime = endTime - (limit + 1) * hyperliquidIntervalSeconds(interval) * 1000
  const rows = await info<HyperliquidRawCandle[]>({
    type: 'candleSnapshot',
    req: { coin, interval, startTime, endTime }
  })
  const candles = mapHyperliquidCandles(Array.isArray(rows) ? rows : [])
  return candles.length > limit ? candles.slice(-limit) : candles
}

/** Live candle stream over Hyperliquid's public WebSocket — browser-direct, no
 *  key. Subscribes to the `candle` feed for the coin; Hyperliquid pushes the
 *  forming bar on each update in the same shape the snapshot uses. Like the
 *  Binance/OKX streams we reconnect on close/error with capped exponential
 *  backoff (reset on a clean open) and a `stopped` flag so teardown halts it. */
function hyperliquidSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const coin = hyperliquidCoin(params.symbol)
  const interval = hyperliquidInterval(params.interval)

  let ws: WebSocket | null = null
  let stopped = false
  let retries = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return
    // 1s, 2s, 4s, … capped at 30s, with jitter to avoid a thundering herd.
    const delay = Math.min(30_000, 1000 * 2 ** retries) + Math.floor(Math.random() * 250)
    retries++
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  const connect = () => {
    if (stopped) return
    ws = new WebSocket(PUBLIC_WS)
    ws.onopen = () => {
      retries = 0
      ws?.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'candle', coin, interval } }))
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { channel?: string; data?: HyperliquidRawCandle & { s?: string; i?: string } }
        if (msg?.channel !== 'candle' || !msg.data) return
        // One socket could in principle carry several subscriptions; keep only
        // frames for this coin + interval.
        if ((msg.data.s && msg.data.s !== coin) || (msg.data.i && msg.data.i !== interval)) return
        const d = msg.data
        const candle = toCandle({
          time: d.t != null ? Math.floor(Number(d.t) / 1000) : NaN,
          open: d.o,
          high: d.h,
          low: d.l,
          close: d.c,
          volume: d.v
        })
        if (candle) cb(candle)
      } catch {
        // ignore malformed / non-data frames (subscriptionResponse, pong, …)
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

/** The wallet address a portfolio read targets — ONLY the connection's stored
 *  public address (never the apiKey slot, which must not hold a private key).
 *  Throws with guidance when absent. */
function portfolioAddress(conn: ProviderConnection | null): string {
  const candidate = conn?.meta?.walletAddress || conn?.meta?.accountId
  if (!candidate) {
    throw new Error('Add your Hyperliquid wallet address to this connection to read positions and value')
  }
  return normalizeHyperliquidAddress(candidate)
}

export const hyperliquid: MarketProvider = {
  id: 'hyperliquid',
  name: 'Hyperliquid',
  description:
    'On-chain perp + spot order-book DEX — keyless candles and live streams, plus a read-only portfolio view for any wallet address.',
  spec: {
    symbolFormat: 'bare coin name for perps (no quote); spot pairs as BASE/QUOTE or @index',
    symbolExamples: ['BTC', 'ETH', 'HYPE'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d']
  },
  // Charts are keyless; a connection only adds a wallet address for the
  // read-only portfolio view.
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ meta }): Promise<ValidateResult> {
    // The only credential is a PUBLIC wallet address, read from the walletAddress
    // field alone. Anything in the apiKey slot is deliberately ignored: a private
    // key must never be stored or used (see the header — order signing is
    // refused by design), and validating with it would legitimize pasting it.
    const address = normalizeHyperliquidAddress(meta.walletAddress || '')
    // clearinghouseState answers for any address (zeros if unseen) — this just
    // confirms the API is reachable and the address parses upstream too.
    await info<HyperliquidClearinghouseState>({ type: 'clearinghouseState', user: address })
    const accounts: ConnectionAccount[] = [{ id: address, label: shortAddress(address), currency: 'USDC' }]
    return { accounts }
  },
  fetchHistory: (params) => hyperliquidHistory(params),
  subscribe: (params, _conn, cb) => hyperliquidSubscribe(params, cb),
  async fetchAccount(conn) {
    const address = portfolioAddress(conn)
    const state = await info<HyperliquidClearinghouseState>({ type: 'clearinghouseState', user: address })
    return mapHyperliquidAccount(state ?? {}, address)
  },
  async fetchPositions(conn) {
    const address = portfolioAddress(conn)
    const state = await info<HyperliquidClearinghouseState>({ type: 'clearinghouseState', user: address })
    return ((state?.assetPositions ?? []).map((p) => p.position) as HyperliquidRawPosition[])
      .filter((p) => !!p && numOr(p.szi, 0) !== 0)
      .map(mapHyperliquidPosition)
  }
}
