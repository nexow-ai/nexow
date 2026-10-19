// LMAX — shared machinery for the two LMAX Group venues. LMAX Exchange (FX /
// metals / indices) and LMAX Digital (institutional crypto spot) are the SAME APIs
// on different hosts, so both adapters are built from one factory here.
//
// Two surfaces, split by what needs a key:
//   - PUBLIC DATA (keyless, CORS `*`): instruments / ticker / order book + a
//     TICKER/ORDER_BOOK WebSocket, called straight from the browser — no key, no
//     proxy. Charts come from here. There is NO OHLC/candle endpoint anywhere in
//     LMAX's JSON APIs (true candles are FIX / legacy-Java only), so `subscribe`
//     synthesizes candles from the TICKER trade stream and `fetchHistory` returns a
//     single seed bar — the chart builds forward from connect time.
//   - ACCOUNT API (keyed: client_key_id + secret): trading + account/positions.
//     ALWAYS routed through the Nitro proxy (/api/connections/lmax), which HMAC-signs
//     the auth challenge server-side so the secret stays off the wire. There is no
//     browser-direct path for keyed LMAX calls and no `DIRECT_FLAG_KEYS` entry for
//     either LMAX venue — signing in the browser would expose the raw secret to
//     browser-reachable JS, the same reason Binance/Coinbase are proxy-only.
//     Auth mints a short-lived bearer token (cached, refreshed on 401).
//
// instrument_id is a lowercase, hyphenated slug ('eur-usd', 'btc-usd'); the human
// `symbol` field is the slash form ('EUR/USD', 'BTC/USD'). All numbers are strings.

import type {
  AccountSummary,
  Candle,
  ClosePositionParams,
  DataParams,
  OrderParams,
  OrderResult,
  Position,
  ProviderSpec
} from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection } from './types'

/** Public Data API hosts. FX/metals/indices live on the `london-demo` host (the
 *  only public-data host that serves them — `public-data-api.london.lmax.com` does
 *  not exist); crypto lives on `london-digital`. Both serve real, live prices.
 *  (Account API hosts live server-side in server/utils/lmax.ts — the keyed path is
 *  proxy-only, so the browser never needs them.) */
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
// Public market data — keyless REST + browser-direct WebSocket (no proxy, no key).
// ---------------------------------------------------------------------------

// LMAX rate-limits the Public Data REST to ~1 request / IP / second (a burst can
// 429 the IP for up to an hour), so coalesce concurrent identical ticker reads onto
// one in-flight request and reuse its result briefly.
const TICKER_TTL_MS = 1500
const tickerCache = new Map<string, { at: number; promise: Promise<LmaxTicker> }>()

/**
 * An LMAX public-data failure the caller must SAY OUT LOUD rather than retry.
 *
 * THE BUG THIS EXISTS FOR. LMAX answers a ticker whose trading session is CLOSED
 * with `204 No Content` — an empty body, no error. Everything downstream then
 * degraded silently: `$fetch` resolved with nothing, `seedCandlesFromTicker` found
 * no price and returned `[]`, `lmaxHistory` treated that like any other blip, and
 * the TICKER WebSocket (which is the ONLY source of LMAX candles — the venue has
 * no OHLC endpoint) pushed nothing either. So an LMAX Exchange chart opened on a
 * weekend or outside FX hours sat permanently blank with no message at all, which
 * reads as "this keyless connector is broken" rather than "the market is shut".
 * LMAX Exchange is the venue where this bites hardest: its public-data host lists
 * just five instruments and they are all session-bound (FX / metals / index /
 * oil), whereas LMAX Digital's crypto book quotes 24/7.
 *
 * `terminal` marks the states where waiting cannot help — a closed session or an
 * instrument the host does not carry — so `lmaxHistory` re-throws them into the
 * widget instead of returning an empty series, while genuine transients (429,
 * network) still degrade to "the stream will backfill".
 */
export interface LmaxDataError extends Error {
  /** Retrying will not fix this — report it to the user. */
  terminal?: boolean
  /** The trading session is closed (204 No Content), as opposed to a bad symbol. */
  sessionClosed?: boolean
}

function lmaxTerminalError(message: string, sessionClosed = false): LmaxDataError {
  const err = new Error(message) as LmaxDataError
  err.terminal = true
  if (sessionClosed) err.sessionClosed = true
  return err
}

/** Whether an error is one retrying cannot fix (see LmaxDataError). */
export function isLmaxTerminal(err: unknown): boolean {
  return !!(err as LmaxDataError | null)?.terminal
}

/** The message shown when a ticker's session is closed. Names the instrument so a
 *  multi-chart screen says WHICH market is shut. */
export function lmaxClosedMessage(instrumentId: string): string {
  return `LMAX is not quoting ${instrumentId} right now — the trading session is closed. Prices resume when the market reopens (LMAX Digital crypto instruments quote 24/7).`
}

/** One row of `/v1/instruments` — the authoritative list of what a public-data
 *  host actually carries (LMAX Exchange carries only five; see LmaxDataError). */
export interface LmaxInstrument {
  instrument_id?: string
  symbol?: string
  asset_class?: string
  ticker_enabled?: boolean
}

/** The keyless instrument-catalog URL for a public-data host. Pure, so tests can
 *  assert the venue's declared `spec.symbolExamples` are instruments it really
 *  serves — a stale example 404s and the model dutifully charts nothing. */
export function lmaxInstrumentsUrl(host: string): string {
  return `${host}/v1/instruments`
}

/** Fetch a single ticker snapshot, coalescing same-instrument bursts. Resolves
 *  only with a ticker that actually carries a price; a closed session (204) and an
 *  unknown instrument (404) both reject as terminal errors (see LmaxDataError). */
export function lmaxFetchTicker(host: string, instrumentId: string): Promise<LmaxTicker> {
  const key = `${host}|${instrumentId}`
  const now = Date.now()
  const hit = tickerCache.get(key)
  if (hit && now - hit.at < TICKER_TTL_MS) return hit.promise
  // `.raw` so the 204 is visible: the parsed body of a closed-session ticker is
  // indistinguishable from a parse miss, but the status code is unambiguous.
  const promise = $fetch
    .raw<LmaxTicker>(`${host}/v1/ticker/${encodeURIComponent(instrumentId)}`)
    .then((res) => {
      if (res.status === 204 || !res._data) throw lmaxTerminalError(lmaxClosedMessage(instrumentId), true)
      return res._data
    })
    .catch((err: unknown) => {
      tickerCache.delete(key)
      if (isLmaxTerminal(err)) throw err
      const e = err as { status?: number; statusCode?: number; data?: { message?: string }; message?: string }
      const status = e.status ?? e.statusCode
      if (status === 429) throw new Error('LMAX rate limit reached (1 request/second) — retrying shortly.')
      if (status === 404) {
        throw lmaxTerminalError(
          `LMAX does not carry "${instrumentId}" on its public data host — check the instrument id against /v1/instruments.`
        )
      }
      throw new Error(e.data?.message || e.message || `LMAX ticker request failed for ${instrumentId}`)
    })
  tickerCache.set(key, { at: now, promise })
  return promise
}

/** A single best-effort seed bar from the current ticker. Transient errors (rate
 *  limit / outage) degrade to an empty series — the live stream backfills — but a
 *  terminal one (closed session, unknown instrument) is re-thrown, because nothing
 *  will ever backfill it and a blank chart is not an honest rendering of it. */
async function lmaxHistory(host: string, defaultSymbol: string, params: DataParams): Promise<Candle[]> {
  const instrumentId = lmaxInstrumentId(params.symbol, defaultSymbol)
  const intervalSec = lmaxIntervalSeconds(params.interval)
  try {
    const ticker = await lmaxFetchTicker(host, instrumentId)
    return seedCandlesFromTicker(ticker, intervalSec, Math.floor(Date.now() / 1000))
  } catch (err) {
    if (isLmaxTerminal(err)) throw err
    return []
  }
}

/** Live candle stream over the Public Data WebSocket — browser-direct, keyless. */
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
  // A TERMINAL seed failure is reported instead: the TICKER stream is LMAX's only
  // candle source, so a closed session or an instrument the host doesn't carry means
  // no bar will ever arrive — say so rather than stream silence (see LmaxDataError).
  lmaxFetchTicker(host, instrumentId)
    .then((t) => {
      const seed = seedCandlesFromTicker(t, intervalSec, Math.floor(Date.now() / 1000))[0]
      if (seed && !current && !stopped) {
        current = seed
        cb({ ...seed })
      }
    })
    .catch((err: unknown) => {
      if (!stopped && isLmaxTerminal(err)) onError?.((err as Error).message)
    })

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

// ---------------------------------------------------------------------------
// Account API — keyed trading + account. Proxy-only: the HMAC-signed authentication
// happens server-side (server/utils/lmax.ts) so the secret is never held in browser
// JS, which is why the browser-direct toggle is locked off (like Binance/Coinbase).
// Pure mappers are exported for tests; the secret-handling transport is not.
// ---------------------------------------------------------------------------

interface LmaxKeyedAuth {
  venueId: string
  clientKeyId: string
  secret: string
  environment: 'practice' | 'live'
}

interface LmaxRequest {
  method: 'GET' | 'POST' | 'PUT'
  path: string
  query?: Record<string, string | number>
  body?: unknown
}

function lmaxErr(err: unknown, fallback: string): Error {
  const e = err as { data?: { message?: string; statusMessage?: string; error?: string }; statusMessage?: string; message?: string }
  return new Error(e.data?.message || e.data?.statusMessage || e.data?.error || e.statusMessage || e.message || fallback)
}

/** Make a keyed Account API call. Always routed through the Nitro proxy
 *  (/api/connections/lmax), which HMAC-signs the auth challenge server-side and
 *  mints + caches the bearer token. The secret is never held in browser JS to sign,
 *  so LMAX's browser-direct toggle is shown locked-off (like Binance / Coinbase):
 *  keyed calls are proxy-only, while keyless public market data is always
 *  browser-direct. */
async function lmaxKeyedRequest(auth: LmaxKeyedAuth, opts: LmaxRequest): Promise<unknown> {
  if (!auth.clientKeyId || !auth.secret) throw new Error('Connect LMAX with an API key and secret first')
  try {
    return await $fetch<unknown>('/api/connections/lmax', {
      method: 'POST',
      body: {
        venueId: auth.venueId,
        environment: auth.environment,
        clientKeyId: auth.clientKeyId,
        secret: auth.secret,
        method: opts.method,
        path: opts.path,
        query: opts.query,
        body: opts.body
      }
    })
  } catch (err) {
    throw lmaxErr(err, 'LMAX request failed')
  }
}

function lmaxAuthFor(cfg: LmaxConfig, conn: ProviderConnection): LmaxKeyedAuth {
  return {
    venueId: cfg.id,
    clientKeyId: conn.apiKey,
    secret: conn.meta?.secret ?? '',
    environment: conn.meta?.environment === 'live' ? 'live' : 'practice'
  }
}

/** Widget time-in-force -> LMAX vocabulary. */
const TIF_MAP: Record<string, string> = {
  FOK: 'FILL_OR_KILL',
  IOC: 'IMMEDIATE_OR_CANCEL',
  GTC: 'GOOD_TIL_CANCELLED',
  GFD: 'GOOD_FOR_DAY',
  DAY: 'GOOD_FOR_DAY'
}

/** A short unique instruction id (ASCII, <20 chars, never "0"), required per order. */
function lmaxInstructionId(): string {
  return `nx${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
}

interface LmaxOrderResponse {
  order_id?: string
  account_id?: string
  instrument_id?: string
  quantity?: string
  matched_quantity?: string
  unfilled_quantity?: string
  cancelled_quantity?: string
  matched_cost?: string
  commission?: string
  side?: string
  order_type?: string
}

/** Map an LMAX order/close response to the normalized OrderResult. Units are signed
 *  by side (BID buy = +, ASK sell = -); a non-zero matched quantity = filled, an
 *  all-cancelled order = cancelled, otherwise it rests pending. */
export function mapLmaxOrder(provider: string, res: LmaxOrderResponse, fallbackSymbol: string): OrderResult {
  const matched = numOr(res.matched_quantity, 0)
  const cancelled = numOr(res.cancelled_quantity, 0)
  const unfilled = numOr(res.unfilled_quantity, 0)
  const qty = matched || numOr(res.quantity, 0)
  const units = res.side === 'ASK' ? -qty : qty
  const status: OrderResult['status'] =
    matched > 0 ? 'filled' : cancelled > 0 && unfilled === 0 ? 'cancelled' : unfilled > 0 ? 'pending' : 'unknown'
  const price = matched > 0 ? Math.abs(numOr(res.matched_cost, 0)) / matched : undefined
  return {
    provider,
    status,
    orderId: res.order_id,
    instrument: res.instrument_id ?? fallbackSymbol,
    units,
    price
  }
}

interface LmaxWallet {
  currency?: string
  cash?: string
  credit?: string
  balance?: string
}
interface LmaxPosition {
  instrument_id?: string
  open_quantity?: string
  open_cost?: string
  currency?: string
  side?: string
}

/** Config for one LMAX venue (hosts + branding + addressing spec). */
export interface LmaxConfig {
  id: string
  name: string
  description: string
  /** Public Data API host (keyless market data). Account API hosts are resolved
   *  server-side from the venue id (keyed calls are proxy-only). */
  host: string
  /** Instrument id used when a request names no symbol. */
  defaultSymbol: string
  spec: ProviderSpec
}

/** Build a MarketProvider over the LMAX APIs: keyless public market data plus
 *  keyed trading + account state (proxy-only — the secret signs server-side). */
export function makeLmaxProvider(cfg: LmaxConfig): MarketProvider {
  return {
    id: cfg.id,
    name: cfg.name,
    description: cfg.description,
    spec: cfg.spec,
    // Public market data is keyless; a key is only needed to trade / read account.
    requiresKey: false,
    fields: [],
    scopes: ['both'],
    environments: [
      { value: 'demo', label: 'Demo' },
      { value: 'live', label: 'Live' }
    ],
    multiAccount: false,
    fetchHistory: (params) => lmaxHistory(cfg.host, cfg.defaultSymbol, params),
    subscribe: (params, _conn, cb, onError) => lmaxSubscribe(cfg.host, cfg.defaultSymbol, params, cb, onError),
    async validate({ apiKey, meta }) {
      const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
      const auth: LmaxKeyedAuth = {
        venueId: cfg.id,
        clientKeyId: apiKey,
        secret: meta.secret ?? '',
        environment
      }
      if (!auth.clientKeyId || !auth.secret) throw new Error('LMAX needs an API key and secret')
      // Authenticating + reading wallets verifies the key pair and surfaces the
      // account id + a home currency (the wallet holding the most value).
      const res = (await lmaxKeyedRequest(auth, { method: 'GET', path: '/v1/account/wallets' })) as {
        account_id?: string
        wallets?: LmaxWallet[]
      }
      const accountId = res.account_id ? String(res.account_id) : ''
      if (!accountId) throw new Error('Could not read an LMAX account for this key')
      const top = (res.wallets ?? []).slice().sort((a, b) => numOr(b.balance, 0) - numOr(a.balance, 0))[0]
      const accounts: ConnectionAccount[] = [{ id: accountId, label: `LMAX ${accountId}`, currency: top?.currency }]
      return { environment, accounts }
    },
    async fetchAccount(conn) {
      if (!conn) throw new Error('Connect LMAX to read account data')
      const auth = lmaxAuthFor(cfg, conn)
      const [walletRes, posRes] = await Promise.all([
        lmaxKeyedRequest(auth, { method: 'GET', path: '/v1/account/wallets' }) as Promise<{
          account_id?: string
          wallets?: LmaxWallet[]
        }>,
        lmaxKeyedRequest(auth, { method: 'GET', path: '/v1/account/positions' }) as Promise<{
          positions?: LmaxPosition[]
        }>
      ])
      const wallet = (walletRes.wallets ?? []).slice().sort((a, b) => numOr(b.balance, 0) - numOr(a.balance, 0))[0]
      const open = (posRes.positions ?? []).filter((p) => numOr(p.open_quantity, 0) !== 0).length
      return {
        provider: cfg.id,
        accountId: String(walletRes.account_id ?? conn.meta?.accountId ?? ''),
        currency: wallet?.currency ?? '',
        balance: numOr(wallet?.cash, 0),
        nav: numOr(wallet?.balance, 0),
        unrealizedPL: 0,
        realizedPL: 0,
        marginUsed: 0,
        marginAvailable: numOr(wallet?.balance, 0),
        openPositionCount: open,
        openTradeCount: open
      } satisfies AccountSummary
    },
    async fetchPositions(conn) {
      if (!conn) throw new Error('Connect LMAX to read positions')
      const auth = lmaxAuthFor(cfg, conn)
      const res = (await lmaxKeyedRequest(auth, { method: 'GET', path: '/v1/account/positions' })) as {
        positions?: LmaxPosition[]
      }
      return (res.positions ?? [])
        .filter((p) => numOr(p.open_quantity, 0) !== 0)
        .map((p) => {
          const qty = numOr(p.open_quantity, 0)
          const units = p.side === 'ASK' ? -qty : qty
          const cost = numOr(p.open_cost, 0)
          return {
            provider: cfg.id,
            symbol: String(p.instrument_id ?? ''),
            units,
            side: units > 0 ? 'long' : units < 0 ? 'short' : 'flat',
            averagePrice: qty ? Math.abs(cost / qty) : 0,
            unrealizedPL: 0,
            realizedPL: 0,
            marginUsed: 0
          } satisfies Position
        })
    },
    async placeOrder(params, conn) {
      if (!conn) throw new Error('Connect LMAX to trade')
      if (!Number.isFinite(params.units) || params.units === 0) throw new Error('Order units must be non-zero')
      const isLimit = params.type === 'limit'
      if (isLimit && !params.price) throw new Error('Limit orders require a price')
      const auth = lmaxAuthFor(cfg, conn)
      const instrument = lmaxInstrumentId(params.symbol, cfg.defaultSymbol)
      const body: Record<string, string> = {
        instrument_id: instrument,
        type: isLimit ? 'LIMIT' : 'MARKET',
        side: params.units > 0 ? 'BID' : 'ASK',
        quantity: String(Math.abs(params.units)),
        instruction_id: lmaxInstructionId(),
        time_in_force: TIF_MAP[(params.tif || (isLimit ? 'GTC' : 'IOC')).toUpperCase()] ?? 'IMMEDIATE_OR_CANCEL'
      }
      if (isLimit) body.price = String(params.price)
      const res = (await lmaxKeyedRequest(auth, {
        method: 'POST',
        path: '/v1/account/place-order',
        body
      })) as LmaxOrderResponse
      return mapLmaxOrder(cfg.id, res, instrument)
    },
    async closePosition(params, conn) {
      if (!conn) throw new Error('Connect LMAX to trade')
      const auth = lmaxAuthFor(cfg, conn)
      const instrument = lmaxInstrumentId(params.symbol, cfg.defaultSymbol)
      // Read the open position to size + side the closing order (close-order flattens
      // an instrument position when given no instruction id).
      const posRes = (await lmaxKeyedRequest(auth, { method: 'GET', path: '/v1/account/positions' })) as {
        positions?: LmaxPosition[]
      }
      const pos = (posRes.positions ?? []).find((p) => p.instrument_id === instrument && numOr(p.open_quantity, 0) !== 0)
      if (!pos) throw new Error(`No open LMAX position to close on ${instrument}`)
      const heldSide = pos.side === 'ASK' ? 'short' : 'long'
      if (params.side && params.side !== heldSide) throw new Error(`No ${params.side} LMAX position on ${instrument}`)
      const closeSide = heldSide === 'long' ? 'ASK' : 'BID' // opposite side flattens
      const res = (await lmaxKeyedRequest(auth, {
        method: 'POST',
        path: '/v1/account/close-order',
        body: {
          instrument_id: instrument,
          closing_instruction_id: lmaxInstructionId(),
          side: closeSide,
          quantity: String(numOr(pos.open_quantity, 0))
        }
      })) as LmaxOrderResponse
      return mapLmaxOrder(cfg.id, res, instrument)
    }
  }
}
