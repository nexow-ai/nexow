// LMAX Public Data API — shared machinery for the two LMAX Group venues.
//
// LMAX Exchange (FX / metals / indices) and LMAX Digital (institutional crypto
// spot) are the SAME keyless JSON market-data API served on different hosts, so
// both adapters are built from one factory here (transport + pure mappers).
//
// What LMAX exposes over HTTP/WS (verified live 2026-06-30):
//   - Public Data API: NO key, CORS `access-control-allow-origin: *`, so it is
//     called straight from the browser — no Nitro proxy, no secret on the wire.
//     REST: GET /v1/instruments, /v1/ticker/{id}, /v1/orderbook/{id}, /v1/time.
//     WebSocket: /v1/web-socket, channels TICKER (per-trade) and ORDER_BOOK.
//   - There is NO OHLC / candle / history endpoint anywhere in LMAX's JSON APIs.
//     True candles exist only over FIX or the legacy Java/.NET streaming API,
//     neither of which is reachable from this stack.
//
// So this adapter charts from the LIVE TICKER: `subscribe` synthesizes candles
// from the trade stream (the Coinbase fold pattern), and `fetchHistory` returns a
// single seed bar from the current ticker snapshot — the live stream then shapes
// the chart forward from connect time. Trading (LMAX Account API, Bearer-signed)
// and true history (FIX) are intentionally out of scope for this keyless feed.
//
// instrument_id is a lowercase, hyphenated slug ('eur-usd', 'btc-usd'); the human
// `symbol` field is the slash form ('EUR/USD', 'BTC/USD'). All price/quantity
// numbers come as strings.

import type { Candle, DataParams, ProviderSpec } from '~/connectors/contract'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connectors/candles'
import type { MarketProvider } from './types'

/** Public Data API hosts. FX/metals/indices live on the `london-demo` host (the
 *  only public-data host that serves them — `public-data-api.london.lmax.com` does
 *  not exist); crypto lives on `london-digital`. Both serve real, live prices. */
export const LMAX_FX_HOST = 'https://public-data-api.london-demo.lmax.com'
export const LMAX_DIGITAL_HOST = 'https://public-data-api.london-digital.lmax.com'

/** Bucket sizes (seconds) for synthesized candles, keyed by interval string. */
const INTERVAL_SECONDS: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400
}

/** The intervals the synthesized-candle feed accepts (the venue has no native
 *  granularity — these just size the live bucket). */
export const LMAX_INTERVALS = Object.keys(INTERVAL_SECONDS)

/** Resolve an interval string to its bucket length in seconds (default 1h). */
export function lmaxIntervalSeconds(interval?: string): number {
  return INTERVAL_SECONDS[(interval || '1h').trim()] ?? INTERVAL_SECONDS['1h']!
}

/** EUR/USD, eurusd, EUR_USD -> eur-usd ; BTC/USD, btc_usd -> btc-usd. A bare
 *  6-letter token (no separator) is split 3/3 as an FX pair; anything else passes
 *  through lower-cased. LMAX instrument ids are lowercase, hyphen-separated. */
export function lmaxInstrumentId(symbol: string, fallback: string): string {
  const s = (symbol || fallback).trim().toLowerCase()
  if (/[/\-_\s]/.test(s)) return s.replace(/[/_\s]+/g, '-').replace(/-+/g, '-')
  if (/^[a-z]{6}$/.test(s)) return `${s.slice(0, 3)}-${s.slice(3)}`
  return s
}

/** Start-of-bucket unix seconds for a timestamp at a given bucket length. */
export function lmaxBucketStart(timeSec: number, intervalSec: number): number {
  return Math.floor(timeSec / intervalSec) * intervalSec
}

/** Fold a price tick into the in-progress candle, opening a fresh one when the
 *  tick crosses into a new bucket. Pure — returns the new candle state. The ticker
 *  carries no per-bucket volume, so synthesized candles carry 0. */
export function foldTickIntoCandle(
  current: Candle | null,
  price: number,
  timeSec: number,
  intervalSec: number
): Candle {
  const start = lmaxBucketStart(timeSec, intervalSec)
  if (!current || current.time !== start) {
    return { time: start, open: price, high: price, low: price, close: price, volume: 0 }
  }
  return {
    time: start,
    open: current.open,
    high: Math.max(current.high, price),
    low: Math.min(current.low, price),
    close: price,
    volume: current.volume
  }
}

/** The LMAX ticker snapshot (all numbers are strings). */
export interface LmaxTicker {
  instrument_id?: string
  timestamp?: string
  best_bid?: string
  best_ask?: string
  last_price?: string
  last_quantity?: string
  session_open?: string
  session_low?: string
  session_high?: string
}

/** The price a ticker reports: last traded price, falling back to the bid/ask mid
 *  when there have been no trades this session. undefined if neither is finite. */
export function lmaxTickerPrice(t: LmaxTicker): number | undefined {
  const last = num(t.last_price)
  if (last !== undefined) return last
  const bid = num(t.best_bid)
  const ask = num(t.best_ask)
  if (bid !== undefined && ask !== undefined) return (bid + ask) / 2
  return bid ?? ask
}

/** Seed the chart from a ticker snapshot. LMAX has no OHLC history endpoint, so
 *  this is the single best-effort starting bar: for day-and-up buckets the session
 *  open/high/low is a genuine bar; for intraday there's no per-bucket history, so
 *  seed flat at the current price and let the live stream shape it. Returns [] when
 *  the ticker carries no usable price. */
export function seedCandlesFromTicker(t: LmaxTicker, intervalSec: number, nowSec: number): Candle[] {
  const close = lmaxTickerPrice(t)
  if (close === undefined) return []
  const time = lmaxBucketStart(nowSec, intervalSec)
  if (intervalSec >= INTERVAL_SECONDS['1d']!) {
    const open = numOr(t.session_open, close)
    const high = Math.max(numOr(t.session_high, close), close, open)
    const low = Math.min(numOr(t.session_low, close), close, open)
    const c = toCandle({ time, open, high, low, close })
    return c ? [c] : []
  }
  return [{ time, open: close, high: close, low: close, close, volume: 0 }]
}

/** Tolerantly pull this instrument's price out of a Public Data WS frame. The push
 *  envelope isn't pinned in the public docs, so we walk the frame for any object
 *  whose instrument id matches and that carries a last_price/price (or a bid/ask to
 *  mid). Returns undefined for control / non-matching frames. */
export function wsTickerPrice(msg: unknown, instrumentId: string): number | undefined {
  const visit = (o: unknown, depth: number): number | undefined => {
    if (!o || typeof o !== 'object' || depth > 5) return undefined
    if (Array.isArray(o)) {
      for (const x of o) {
        const p = visit(x, depth + 1)
        if (p !== undefined) return p
      }
      return undefined
    }
    const rec = o as Record<string, unknown>
    const id = rec.instrument_id ?? rec.instrumentId
    if (id === instrumentId) {
      const p = lmaxTickerPrice(rec as LmaxTicker)
      if (p !== undefined) return p
    }
    // Recurse into common wrapper keys (body / data / ticker / payload / channels).
    for (const k of ['body', 'data', 'ticker', 'payload', 'channels', 'message']) {
      if (rec[k]) {
        const p = visit(rec[k], depth + 1)
        if (p !== undefined) return p
      }
    }
    return undefined
  }
  return visit(msg, 0)
}

// ---------------------------------------------------------------------------
// Transport — keyless REST + browser-direct WebSocket (no proxy, no key).
// ---------------------------------------------------------------------------

// LMAX rate-limits the Public Data REST to ~1 request / IP / second (a burst can
// 429 the IP for up to an hour), so coalesce concurrent identical ticker reads
// (e.g. a dashboard opening several charts at once) onto one in-flight request and
// reuse its result briefly.
const TICKER_TTL_MS = 1500
const tickerCache = new Map<string, { at: number; promise: Promise<LmaxTicker> }>()

/** Fetch a single ticker snapshot, coalescing same-instrument bursts. */
export function lmaxFetchTicker(host: string, instrumentId: string): Promise<LmaxTicker> {
  const key = `${host}|${instrumentId}`
  const now = Date.now()
  const hit = tickerCache.get(key)
  if (hit && now - hit.at < TICKER_TTL_MS) return hit.promise
  const promise = $fetch<LmaxTicker>(`${host}/v1/ticker/${encodeURIComponent(instrumentId)}`).catch((err: unknown) => {
    tickerCache.delete(key) // don't cache a failure
    const e = err as { status?: number; statusCode?: number; data?: { message?: string }; message?: string }
    const status = e.status ?? e.statusCode
    if (status === 429) throw new Error('LMAX rate limit reached (1 request/second) — retrying shortly.')
    throw new Error(e.data?.message || e.message || `LMAX has no instrument ${instrumentId}`)
  })
  tickerCache.set(key, { at: now, promise })
  return promise
}

/** A single best-effort seed bar from the current ticker. Swallows transient
 *  errors (rate limit / outage) to an empty series — the live stream backfills. */
async function lmaxHistory(host: string, defaultSymbol: string, params: DataParams): Promise<Candle[]> {
  const instrumentId = lmaxInstrumentId(params.symbol, defaultSymbol)
  const intervalSec = lmaxIntervalSeconds(params.interval)
  try {
    const ticker = await lmaxFetchTicker(host, instrumentId)
    return seedCandlesFromTicker(ticker, intervalSec, Math.floor(Date.now() / 1000))
  } catch {
    return []
  }
}

/** Live candle stream over the Public Data WebSocket — browser-direct, keyless.
 *
 *  Subscribes to the TICKER channel and folds each trade into the in-progress
 *  candle at the requested bucket. Reconnects on close/error with capped
 *  exponential backoff (reset on a clean open), mirroring the Coinbase/BitMEX
 *  streams; teardown halts reconnection. The browser auto-answers the server's
 *  protocol PING control frames; we also answer any JSON-level PING defensively. */
function lmaxSubscribe(
  host: string,
  defaultSymbol: string,
  params: DataParams,
  cb: (candle: Candle) => void,
  onError?: (message: string) => void
): () => void {
  const instrumentId = lmaxInstrumentId(params.symbol, defaultSymbol)
  const intervalSec = lmaxIntervalSeconds(params.interval)
  const url = `${host.replace(/^http/, 'ws')}/v1/web-socket`

  let ws: WebSocket | null = null
  let stopped = false
  let retries = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let current: Candle | null = null

  // Seed the first bar from the ticker snapshot so the chart isn't empty before the
  // first trade arrives (best-effort; ignored if the keyless REST read is rate-limited).
  lmaxFetchTicker(host, instrumentId)
    .then((t) => {
      const seed = seedCandlesFromTicker(t, intervalSec, Math.floor(Date.now() / 1000))[0]
      if (seed && !current && !stopped) {
        current = seed
        cb({ ...seed })
      }
    })
    .catch(() => {})

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return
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
      ws?.send(
        JSON.stringify({ type: 'SUBSCRIBE', channels: [{ name: 'TICKER', instruments: [instrumentId] }] })
      )
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        if (msg?.type === 'PING') {
          ws?.send(JSON.stringify({ type: 'PONG' }))
          return
        }
        if (msg?.type === 'ERROR') {
          onError?.(String(msg.message || msg.code || 'LMAX market-data error'))
          return
        }
        const price = wsTickerPrice(msg, instrumentId)
        if (price === undefined) return
        current = foldTickIntoCandle(current, price, Math.floor(Date.now() / 1000), intervalSec)
        cb({ ...current })
      } catch {
        // ignore malformed / non-data frames (subscription acks, status, …)
      }
    }
    ws.onclose = scheduleReconnect
    ws.onerror = () => {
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

/** Config for one LMAX venue (host + branding + addressing spec). */
export interface LmaxConfig {
  id: string
  name: string
  description: string
  host: string
  /** Instrument id used when a request names no symbol. */
  defaultSymbol: string
  spec: ProviderSpec
}

/** Build a keyless, data-only MarketProvider over the LMAX Public Data API. */
export function makeLmaxProvider(cfg: LmaxConfig): MarketProvider {
  return {
    id: cfg.id,
    name: cfg.name,
    description: cfg.description,
    spec: cfg.spec,
    requiresKey: false,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    fetchHistory: (params) => lmaxHistory(cfg.host, cfg.defaultSymbol, params),
    subscribe: (params, _conn, cb, onError) => lmaxSubscribe(cfg.host, cfg.defaultSymbol, params, cb, onError)
  }
}
