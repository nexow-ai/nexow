// CCXT — unified PUBLIC market data over many centralized exchanges via the
// `ccxt` npm library, running BROWSER-SIDE. The library is heavy, so it is
// loaded with a lazy `await import('ccxt')` — never a top-level import — which
// Vite splits into its own chunk, fetched only when a CCXT connection is
// actually used. `conn.meta.exchangeId` picks the exchange class.
//
// v1 scope: KEYLESS public data only (fetchOHLCV → candles, polled live). API
// keys / trading are NOT wired — every supported exchange here has (or will
// have) a dedicated Nexow connector whose proxy keeps secrets off the browser;
// wiring keys through browser-side ccxt would mean raw HMAC secrets in JS, the
// key-downgrade this codebase refuses (see ./lib/direct on Binance/Coinbase).
//
// Browser CORS reality: ccxt assumes a server runtime, but many exchanges DO
// serve CORS-open public REST. The allow-list below is exchanges whose public
// kline endpoints answered our origin's CORS probes (curl with
// `Origin: http://localhost:3000`, 2026-07-29):
//   binance   ACAO `*`          okx        echoes origin
//   bybit     echoes origin     bitget     ACAO `*`
//   cryptocom echoes origin
// kucoin / gate / mexc sent NO ACAO (a node run would succeed where the browser
// is CORS-blocked, so node success is never proof) — those and every other id
// are rejected with the supported list rather than failing mysteriously.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

/** Exchanges whose PUBLIC data is proven CORS-open for browser calls (see
 *  header). Extending this list requires a fresh curl probe with an Origin
 *  header — never just a node-side ccxt success. */
export const CCXT_BROWSER_EXCHANGES = ['binance', 'okx', 'bybit', 'bitget', 'cryptocom'] as const

/** Timeframes shared by every allow-listed exchange, in ccxt's own vocabulary
 *  (which Nexow's interval strings already match). */
export const CCXT_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']

/** Resolve a Nexow interval to a ccxt timeframe (default 1h). */
export function ccxtTimeframe(interval?: string): string {
  const i = (interval || '1h').trim()
  return CCXT_INTERVALS.includes(i) ? i : '1h'
}

/** Constructor opts for a browser-side ccxt exchange. Binance's default
 *  `api.binance.com` host returns HTTP 451 from restricted locations (US /
 *  GitHub-hosted runners); public OHLCV goes through Binance's market-data-only
 *  host instead (same payload, CORS `*`). */
export function ccxtExchangeOptions(exchangeId: string): Record<string, unknown> {
  const opts: Record<string, unknown> = { enableRateLimit: true }
  if (exchangeId === 'binance') {
    opts.urls = { api: { public: 'https://data-api.binance.vision/api/v3' } }
  }
  return opts
}

/** Normalize + gate the exchange id: lower-cased, must be on the proven
 *  browser-safe list. Throws listing the supported ids otherwise. */
export function resolveCcxtExchangeId(exchangeId?: string): string {
  const id = (exchangeId || '').trim().toLowerCase()
  if (!id) {
    throw new Error(`Set an Exchange ID on this CCXT connection (supported: ${CCXT_BROWSER_EXCHANGES.join(', ')})`)
  }
  if (!(CCXT_BROWSER_EXCHANGES as readonly string[]).includes(id)) {
    throw new Error(
      `CCXT in the browser supports ${CCXT_BROWSER_EXCHANGES.join(', ')} (public data CORS-verified). "${id}" would be blocked by the exchange's CORS policy — if Nexow has a dedicated ${id} connector, use that instead.`
    )
  }
  return id
}

/** Normalize a market symbol to ccxt's unified BASE/QUOTE form: 'btc/usdt',
 *  'BTC-USDT' and 'btc_usdt' all become 'BTC/USDT'; a bare concatenated pair is
 *  passed through upper-cased for ccxt to resolve. */
export function ccxtSymbol(symbol?: string): string {
  const s = (symbol || 'BTC/USDT').trim().toUpperCase()
  return s.replace(/[-_]/g, '/')
}

/** One ccxt OHLCV row: [epoch ms, open, high, low, close, volume]. */
export type CcxtOhlcvRow = (number | undefined | null)[]

/** Map ccxt OHLCV rows to normalized candles (ms → unix seconds). */
export function mapCcxtOhlcv(rows: CcxtOhlcvRow[] | undefined): Candle[] {
  return (rows ?? [])
    .map((r) => {
      const ms = r?.[0]
      return toCandle({
        time: typeof ms === 'number' && Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined,
        open: r?.[1],
        high: r?.[2],
        low: r?.[3],
        close: r?.[4],
        volume: r?.[5]
      })
    })
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

/** Intraday polls fast; daily+ relaxed (ccxt's own rate limiter also throttles). */
export function ccxtPollMs(interval?: string): number {
  const tf = ccxtTimeframe(interval)
  return tf.endsWith('m') || tf.endsWith('h') ? 15_000 : 60_000
}

// --- Lazy library + instance cache -------------------------------------------
// Not unit-tested (live HTTP + heavy lib); the pure helpers above are.

/** Minimal structural view of a ccxt exchange — keeps this module free of any
 *  static `ccxt` reference so the lazy chunk split can't regress. */
interface CcxtExchangeLike {
  loadMarkets: () => Promise<unknown>
  fetchOHLCV: (symbol: string, timeframe?: string, since?: number, limit?: number) => Promise<CcxtOhlcvRow[]>
}

// One instance per exchange id, kept as a promise so concurrent widgets share
// the import + loadMarkets work instead of racing their own.
const instances = new Map<string, Promise<CcxtExchangeLike>>()

function ccxtInstance(exchangeId: string): Promise<CcxtExchangeLike> {
  const id = resolveCcxtExchangeId(exchangeId)
  let inst = instances.get(id)
  if (!inst) {
    inst = (async () => {
      const mod = (await import('ccxt')) as unknown as Record<string, unknown> & { default?: Record<string, unknown> }
      const lib = (mod.default ?? mod) as Record<string, unknown>
      const Ctor = lib[id] as (new (opts: Record<string, unknown>) => CcxtExchangeLike) | undefined
      if (typeof Ctor !== 'function') throw new Error(`The installed ccxt build has no "${id}" exchange`)
      const ex = new Ctor(ccxtExchangeOptions(id))
      await ex.loadMarkets()
      return ex
    })()
    inst.catch(() => instances.delete(id)) // don't cache a failed boot
    instances.set(id, inst)
  }
  return inst
}

function exchangeIdOf(conn: ProviderConnection | null): string {
  return resolveCcxtExchangeId(conn?.meta?.exchangeId)
}

function ccxtErr(err: unknown, fallback: string): Error {
  const e = err as { message?: string }
  return new Error(e?.message || fallback)
}

async function ccxtCandles(conn: ProviderConnection | null, params: DataParams, limit: number): Promise<Candle[]> {
  const ex = await ccxtInstance(exchangeIdOf(conn))
  let rows: CcxtOhlcvRow[]
  try {
    rows = await ex.fetchOHLCV(ccxtSymbol(params.symbol), ccxtTimeframe(params.interval), undefined, limit)
  } catch (err) {
    throw ccxtErr(err, 'CCXT market-data request failed')
  }
  const candles = mapCcxtOhlcv(rows)
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const ccxt: MarketProvider = {
  id: 'ccxt',
  name: 'CCXT',
  description:
    'Unified crypto OHLCV via the ccxt library, browser-side and keyless — one symbol/interval vocabulary across the CORS-proven exchanges (binance, okx, bybit, bitget, cryptocom). Public data only: account and trading belong to each venue’s dedicated connector.',
  spec: {
    symbolFormat:
      'ccxt unified pair BASE/QUOTE (BTC-USDT / btc_usdt also accepted); the exchange comes from the connection’s Exchange ID, not the symbol',
    symbolExamples: ['BTC/USDT', 'ETH/USDT', 'SOL/USDT'],
    intervals: CCXT_INTERVALS
  },
  // The exchange id is configuration, not a credential — public data needs no key.
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }): Promise<ValidateResult> {
    if (apiKey || meta.secret || meta.passphrase) {
      throw new Error(
        'CCXT here is public market data only — leave the key fields empty. For account data or trading, connect the exchange’s dedicated venue (its proxy keeps your secret off the browser).'
      )
    }
    // Booting the exchange (lazy import + loadMarkets) proves the id is valid
    // AND its public API is reachable from this browser.
    await ccxtInstance(resolveCcxtExchangeId(meta.exchangeId))
    return {}
  },
  async fetchHistory(params, conn) {
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
    return ccxtCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await ccxtCandles(conn, { ...params, limit: 2 }, 2)).at(-1),
      onValue: cb,
      baseMs: ccxtPollMs(params.interval),
      onError
    })
  }
}
