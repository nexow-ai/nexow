// OKX — crypto spot, margin, perpetual swaps, futures and options, data + trading.
//
// Public market data is keyless and CORS-friendly (verified: /api/v5 echoes our
// origin in Access-Control-Allow-Origin), so candle history is fetched straight
// from the browser and live candles stream over the public business WebSocket —
// exactly like Binance. Account/trading endpoints are SIGNED (HMAC-SHA256 base64
// over timestamp + method + path + body, with an API passphrase header) and
// routed through the Nitro proxy at /api/connections/okx so the secret never
// signs in the browser. Demo trading is OKX's simulated-trading mode: same host,
// same signature, plus an `x-simulated-trading: 1` header the proxy adds for
// 'practice' connections.
//
// Quirks this adapter normalizes:
//  - Instruments are dash-separated (`BTC-USDT`, `BTC-USDT-SWAP`, dated
//    `BTC-USD-240329`); a concatenated `BTCUSDT` is split on a known quote.
//  - Bar strings are case-sensitive: minutes lowercase (`1m`) but hours/days
//    UPPERCASE (`1H`, `4H`, `1D`).
//  - /market/candles returns NEWEST-first arrays of strings
//    `[ts(ms), o, h, l, c, vol, ...]` — reversed into ascending candles.
//  - Spot MARKET BUY orders size in the QUOTE currency by default; we pass
//    `tgtCcy: 'base_ccy'` so `units` always means base size, like every venue.
//  - One credential reaches one unified account (no per-market key pairs).
//
// The pure symbol/bar/order mappers below are browser-safe and unit-tested.
// Anything that needs the secret (HMAC signing) lives server-side in
// `server/utils/okx.ts` — never import that here.

import type { Candle, DataParams, OrderParams, OrderResult, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Pure symbol / bar / order mappers (browser-safe, no key material).
// ---------------------------------------------------------------------------

// Common quote currencies, longest-first so 'USDT' wins over 'USD' when splitting
// the base off a concatenated symbol (e.g. BTCUSDT -> BTC-USDT).
const QUOTE_CCYS = ['USDT', 'USDC', 'USD', 'BTC', 'ETH', 'OKB', 'EUR', 'TRY', 'BRL']

/** Canonical OKX instrument id: dash-separated uppercase (`BTC-USDT`,
 *  `BTC-USDT-SWAP`). Other separators are converted to dashes; a concatenated
 *  `BTCUSDT` is split on a known quote suffix. Defaults to BTC-USDT. */
export function okxInstId(symbol: string): string {
  const raw = (symbol || 'BTC-USDT').trim().toUpperCase().replace(/[/_\s]+/g, '-')
  if (!raw) return 'BTC-USDT'
  if (raw.includes('-')) return raw
  for (const q of QUOTE_CCYS) {
    if (raw.length > q.length && raw.endsWith(q)) return `${raw.slice(0, -q.length)}-${q}`
  }
  return raw
}

/** Whether an instrument is a derivative (SWAP, dated future `-YYMMDD`, or an
 *  option) rather than plain spot. Drives tdMode and the close-position path. */
export function okxIsDerivative(instId: string): boolean {
  return instId.split('-').length > 2
}

// Interval string -> OKX bar. Case-sensitive: minutes are lowercase, hours/days
// UPPERCASE (candle channels reuse the same string: candle1m, candle1H, ...).
const BAR_MAP: Record<string, string> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '2h': '2H',
  '4h': '4H',
  '1d': '1D'
}

/** Resolve an interval string to an OKX bar (defaults to 1H). */
export function okxBar(interval?: string): string {
  return BAR_MAP[(interval || '1h').trim()] ?? '1H'
}

/** One /market/candles row: `[ts(ms), o, h, l, c, vol, volCcy, volCcyQuote,
 *  confirm]`, all strings, NEWEST first. */
export type OkxCandleRow = unknown[]

/** Map OKX candle rows to ascending normalized candles (ts ms -> unix seconds),
 *  dropping any non-finite row rather than charting a NaN. */
export function mapOkxCandles(rows: OkxCandleRow[] | undefined): Candle[] {
  return (rows ?? [])
    .map((r) =>
      toCandle({ time: Math.floor(Number(r[0]) / 1000), open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] })
    )
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.time - b.time)
}

/** Build OKX place-order params from a widget OrderParams. Signed `units` -> side
 *  + absolute size; spot uses tdMode 'cash' (with `tgtCcy: 'base_ccy'` on market
 *  orders so size is in the BASE currency — OKX sizes spot market buys in the
 *  quote currency by default), derivatives use cross margin. Throws on zero units
 *  or a limit order without a price. */
export function okxOrderParams(params: OrderParams): Record<string, string> {
  if (!Number.isFinite(params.units) || params.units === 0) {
    throw new Error('Order units must be non-zero')
  }
  const isLimit = params.type === 'limit'
  if (isLimit && !params.price) throw new Error('Limit orders require a price')
  const instId = okxInstId(params.symbol)
  const derivative = okxIsDerivative(instId)
  const out: Record<string, string> = {
    instId,
    tdMode: derivative ? 'cross' : 'cash',
    side: params.units > 0 ? 'buy' : 'sell',
    ordType: isLimit ? 'limit' : 'market',
    sz: String(Math.abs(params.units))
  }
  if (isLimit) out.px = String(params.price)
  else if (!derivative) out.tgtCcy = 'base_ccy'
  return out
}

/** The fields we read off one /trade/order response element. */
export interface OkxOrderAck {
  ordId?: string
  sCode?: string
  sMsg?: string
}

/** Map an OKX place-order ack to the normalized OrderResult. OKX acks without
 *  fill detail (the order id + a per-order sCode), so instrument/units come from
 *  the request and a successful ack is 'pending', mirroring Kraken/Coinbase. */
export function mapOkxOrderResult(ack: OkxOrderAck | undefined, req: { symbol: string; units: number }): OrderResult {
  const failed = !!ack?.sCode && ack.sCode !== '0'
  return {
    provider: 'okx',
    status: failed ? 'rejected' : 'pending',
    orderId: ack?.ordId || undefined,
    instrument: okxInstId(req.symbol),
    units: req.units,
    reason: failed ? ack?.sMsg : undefined
  }
}

/** The fields we read off one /account/positions element. */
export interface OkxRawPosition {
  instId?: string
  /** 'long' | 'short' (hedge mode) or 'net' (signed `pos`). */
  posSide?: string
  pos?: string | number
  avgPx?: string | number
  upl?: string | number
  realizedPnl?: string | number
  margin?: string | number
  imr?: string | number
}

/** Map an OKX position to the normalized shape. In net mode `pos` is signed; in
 *  long/short (hedge) mode it is unsigned with `posSide` carrying the sign. */
export function mapOkxPosition(p: OkxRawPosition): Position {
  const raw = numOr(p.pos, 0)
  const units = p.posSide === 'short' ? -Math.abs(raw) : p.posSide === 'long' ? Math.abs(raw) : raw
  return {
    provider: 'okx',
    symbol: String(p.instId ?? ''),
    units,
    side: units > 0 ? 'long' : units < 0 ? 'short' : 'flat',
    averagePrice: numOr(p.avgPx, 0),
    unrealizedPL: numOr(p.upl, 0),
    realizedPL: numOr(p.realizedPnl, 0),
    marginUsed: numOr(p.margin ?? p.imr, 0)
  }
}

// ---------------------------------------------------------------------------
// Public market data — keyless, browser-direct (CORS-friendly).
// ---------------------------------------------------------------------------

const PUBLIC_REST = 'https://www.okx.com'
const PUBLIC_WS = 'wss://ws.okx.com:8443/ws/v5/business'

async function okxHistory(params: DataParams): Promise<Candle[]> {
  const instId = okxInstId(params.symbol)
  const bar = okxBar(params.interval)
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 300)
  const res = await fetch(`${PUBLIC_REST}/api/v5/market/candles?instId=${instId}&bar=${bar}&limit=${limit}`)
  if (!res.ok) throw new Error(`OKX market data error ${res.status} for ${instId}`)
  const json = (await res.json()) as { code?: string; msg?: string; data?: OkxCandleRow[] }
  if (json.code && json.code !== '0') throw new Error(json.msg || `OKX error ${json.code} for ${instId}`)
  return mapOkxCandles(json.data)
}

/** Live candle stream over OKX's public business WebSocket — browser-direct, no
 *  key. Subscribes to `candle{bar}` for the instrument; OKX pushes the forming
 *  candle on each update as the same string-array row the REST API uses. Like the
 *  Binance/Deribit streams we reconnect on close/error with capped exponential
 *  backoff (reset on a clean open) and a `stopped` flag so teardown halts it. */
function okxSubscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const instId = okxInstId(params.symbol)
  const channel = `candle${okxBar(params.interval)}`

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
      ws?.send(JSON.stringify({ op: 'subscribe', args: [{ channel, instId }] }))
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { arg?: { channel?: string; instId?: string }; data?: OkxCandleRow[] }
        // Data frames carry the subscription arg + candle rows; acks/events don't.
        if (msg?.arg?.channel !== channel || msg.arg.instId !== instId) return
        for (const row of msg.data ?? []) {
          const candle = toCandle({
            time: Math.floor(Number(row[0]) / 1000),
            open: row[1],
            high: row[2],
            low: row[3],
            close: row[4],
            volume: row[5]
          })
          if (candle) cb(candle)
        }
      } catch {
        // ignore malformed / non-data frames (subscribe ack, error events, …)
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

interface OkxBalanceDetail {
  ccy?: string
  availBal?: string | number
}
interface OkxBalance {
  totalEq?: string | number
  adjEq?: string | number
  imr?: string | number
  upl?: string | number
  details?: OkxBalanceDetail[]
}
interface OkxAccountConfig {
  uid?: string
  label?: string
  acctLv?: string
}

/** Call the Nitro OKX proxy (it signs with the secret + passphrase). */
async function okxProxy(
  conn: ProviderConnection,
  opts: { method?: 'GET' | 'POST'; path: string; query?: Record<string, string | number>; body?: unknown }
): Promise<unknown> {
  // Explicit <unknown>: with the response left to inference, Nitro's typed $fetch
  // walks every route in the app and overflows the checker's stack.
  const res = (await $fetch<unknown>('/api/connections/okx', {
    method: 'POST',
    body: {
      apiKey: conn.apiKey,
      secret: conn.meta?.secret || '',
      passphrase: conn.meta?.passphrase || '',
      environment: conn.meta?.environment === 'live' ? 'live' : 'practice',
      method: opts.method ?? 'GET',
      path: opts.path,
      query: opts.query ?? {},
      body: opts.body
    }
  })) as { data?: unknown }
  return res.data
}

export const okx: MarketProvider = {
  id: 'okx',
  name: 'OKX',
  description:
    'Crypto spot, perpetual swaps, futures and options. Public market data is keyless; account data and trading need an API key, with a demo (simulated trading) mode.',
  spec: {
    symbolFormat: 'dash-separated: BASE-QUOTE for spot, BASE-QUOTE-SWAP for perpetuals, BASE-QUOTE-YYMMDD for dated futures',
    symbolExamples: ['BTC-USDT', 'ETH-USDT', 'BTC-USDT-SWAP'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d']
  },
  // Data stays keyless; a key is only needed to trade / read account data.
  requiresKey: false,
  fields: [],
  scopes: ['both'],
  environments: [
    { value: 'demo', label: 'Demo (simulated trading)' },
    { value: 'live', label: 'Live' }
  ],
  // One OKX credential reaches one unified account (no per-market key pairs).
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const environment: 'practice' | 'live' = meta.environment === 'live' ? 'live' : 'practice'
    const secret = meta.secret || ''
    const passphrase = meta.passphrase || ''
    if (!apiKey || !secret || !passphrase) throw new Error('OKX API key, secret key and passphrase are required')
    const conn: ProviderConnection = { providerId: 'okx', apiKey, meta: { secret, passphrase, environment } }
    // The balance read doubles as the credential check (wrong key/secret/passphrase
    // or a live key on demo fails auth here with OKX's own message).
    try {
      await okxProxy(conn, { path: '/api/v5/account/balance' })
    } catch (e) {
      const msg = (e as { data?: { message?: string }; statusMessage?: string }).data?.message
      throw new Error(msg || (e as { statusMessage?: string }).statusMessage || 'Invalid OKX API credentials')
    }
    // Enrich with the account's uid / key label when reachable — one credential
    // maps to one unified account, so discovery is a single describe call.
    const accounts: ConnectionAccount[] = []
    try {
      const cfg = (await okxProxy(conn, { path: '/api/v5/account/config' })) as OkxAccountConfig[]
      const c = cfg?.[0]
      if (c?.uid) accounts.push({ id: c.uid, label: c.label || `Account ${c.uid}`, currency: 'USD' })
    } catch {
      // config is enrichment only; the key is already proven valid
    }
    return { environment, accounts }
  },
  fetchHistory: (params) => okxHistory(params),
  subscribe: (params, _conn, cb) => okxSubscribe(params, cb),
  async fetchAccount(conn) {
    if (!conn) throw new Error('Connect OKX to read account data')
    const [bal, positions] = await Promise.all([
      okxProxy(conn, { path: '/api/v5/account/balance' }) as Promise<OkxBalance[]>,
      okxProxy(conn, { path: '/api/v5/account/positions' }) as Promise<OkxRawPosition[]>
    ])
    const b = bal?.[0] ?? {}
    // totalEq is the USD-valued equity of the unified account; back the cash
    // balance out of it by removing the open unrealized P&L.
    const nav = numOr(b.totalEq, 0)
    const upl = numOr(b.upl, 0)
    const open = (positions ?? []).filter((p) => numOr(p.pos, 0) !== 0).length
    return {
      provider: 'okx',
      accountId: conn.meta?.accountId || 'okx',
      currency: 'USD',
      balance: nav - upl,
      nav,
      unrealizedPL: upl,
      realizedPL: 0,
      marginUsed: numOr(b.imr, 0),
      marginAvailable: numOr(b.adjEq, 0),
      openPositionCount: open,
      openTradeCount: open
    }
  },
  async fetchPositions(conn) {
    if (!conn) throw new Error('Connect OKX to read positions')
    const res = (await okxProxy(conn, { path: '/api/v5/account/positions' })) as OkxRawPosition[]
    return (res ?? []).map(mapOkxPosition).filter((p) => p.units !== 0)
  },
  async placeOrder(params, conn) {
    if (!conn) throw new Error('Connect OKX to trade')
    const order = okxOrderParams(params)
    const res = (await okxProxy(conn, { method: 'POST', path: '/api/v5/trade/order', body: order })) as OkxOrderAck[]
    return mapOkxOrderResult(res?.[0], params)
  },
  async closePosition(params, conn) {
    if (!conn) throw new Error('Connect OKX to trade')
    const instId = okxInstId(params.symbol)
    if (okxIsDerivative(instId)) {
      // Flatten the derivative position with OKX's own close-position endpoint
      // (market, reduce-only semantics); its mgnMode/posSide come from the live
      // position so cross/isolated and hedge mode are honoured.
      const positions = (await okxProxy(conn, {
        path: '/api/v5/account/positions',
        query: { instId }
      })) as OkxRawPosition[]
      const pos = (positions ?? []).find((p) => numOr(p.pos, 0) !== 0)
      if (!pos) throw new Error(`No open OKX position for ${instId}`)
      const body: Record<string, string> = { instId, mgnMode: (pos as { mgnMode?: string }).mgnMode || 'cross' }
      if (pos.posSide === 'long' || pos.posSide === 'short') body.posSide = pos.posSide
      await okxProxy(conn, { method: 'POST', path: '/api/v5/trade/close-position', body })
      const held = mapOkxPosition(pos)
      return { provider: 'okx', status: 'pending', instrument: instId, units: -held.units }
    }
    // Spot: closing a "position" means market-selling the available base balance.
    const base = instId.split('-')[0]!
    const bal = (await okxProxy(conn, { path: '/api/v5/account/balance', query: { ccy: base } })) as OkxBalance[]
    const qty = numOr(bal?.[0]?.details?.find((d) => d.ccy === base)?.availBal, 0)
    if (!(qty > 0)) throw new Error(`No ${base} balance to close on OKX spot`)
    const res = (await okxProxy(conn, {
      method: 'POST',
      path: '/api/v5/trade/order',
      body: { instId, tdMode: 'cash', side: 'sell', ordType: 'market', sz: String(qty), tgtCcy: 'base_ccy' }
    })) as OkxOrderAck[]
    return mapOkxOrderResult(res?.[0], { symbol: instId, units: -qty })
  }
}
