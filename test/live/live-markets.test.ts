// @vitest-environment node
//
// LIVE market-venue verification: every PUBLIC (keyless) data path in
// app/connections/providers/* is exercised against the venue's REAL endpoint —
// the exact URL/shape the adapter builds — and the response is pushed through
// the adapter's own exported mappers wherever they are exported.
//
// Transport legend (mirrors docs/browser-direct-connectors.md + lib/direct.ts):
//   DIRECT  — the adapter fetches the venue from the BROWSER; we also assert
//             CORS (Access-Control-Allow-Origin '*' or our origin) on the real
//             response, because without it the adapter's fetch cannot be read.
//   PROXY   — the adapter routes through the Nitro proxy (server-side fetch);
//             CORS is irrelevant, so we only assert the upstream data is real.
//
// Gated: only runs with NEXOW_LIVE=1 (hermetic CI collects + skips).

import { describe, it, expect } from 'vitest'
import { toCandle } from '~/connections/candles'
import { BINANCE_SPOT_DATA_HOSTS, binanceSymbol, isBinanceRestrictedStatus } from '~/connections/providers/binance'
import { coinbaseGranularity, coinbaseProduct, mapCoinbaseCandles } from '~/connections/providers/coinbase'
import {
  extractOHLC,
  krakenFuturesResolution,
  krakenFuturesSymbol,
  krakenInterval,
  krakenRestPair,
  mapKrakenFuturesCandles,
  mapKrakenOHLC
} from '~/connections/providers/kraken'
import { bitmexBinSize, bitmexBucketStart, bitmexSymbol } from '~/connections/providers/bitmex'
import {
  deribitInstrument,
  deribitResolution,
  deribitResolutionSeconds,
  mapDeribitChart
} from '~/connections/providers/deribit'
import {
  parsePolymarketSymbol,
  pickOutcomeToken,
  polymarketFidelityMinutes,
  pricePointToCandle,
  type PricePoint
} from '~/connections/providers/polymarket'
import { kalshiPeriodInterval, kalshiSeriesTicker, kalshiTicker, mapKalshiCandles } from '~/connections/providers/kalshi'
import {
  LMAX_DIGITAL_HOST,
  LMAX_FX_HOST,
  lmaxClosedMessage,
  lmaxInstrumentId,
  lmaxInstrumentsUrl,
  lmaxIntervalSeconds,
  lmaxTickerPrice,
  seedCandlesFromTicker,
  type LmaxInstrument,
  type LmaxTicker
} from '~/connections/providers/lib/lmaxApi'
import { lmax } from '~/connections/providers/lmax'
import { lmaxDigital } from '~/connections/providers/lmax-digital'
import { mapOkxCandles, okxBar, okxInstId, type OkxCandleRow } from '~/connections/providers/okx'
import {
  BYBIT_PUBLIC_REST_HOSTS,
  bybitCategoryForSymbol,
  bybitInterval,
  bybitKlineUrl,
  bybitSymbol,
  isBybitRestrictedStatus,
  mapBybitKlines,
  type BybitKlineRow
} from '~/connections/providers/bybit'
import { kucoinSymbol, kucoinType, mapKucoinCandles, type KucoinCandleRow } from '~/connections/providers/kucoin'
import {
  hyperliquidCoin,
  hyperliquidInterval,
  hyperliquidIntervalSeconds,
  mapHyperliquidCandles,
  type HyperliquidRawCandle
} from '~/connections/providers/hyperliquid'
import {
  CCXT_BROWSER_EXCHANGES,
  ccxtExchangeOptions,
  ccxtSymbol,
  ccxtTimeframe,
  mapCcxtOhlcv,
  resolveCcxtExchangeId,
  type CcxtOhlcvRow
} from '~/connections/providers/ccxt'
import { jupiterChartInterval, jupiterMint, mapJupiterCandles, type JupiterChartBar } from '~/connections/providers/jupiter'
import {
  CAKE_BSC,
  mapPancakeswapBuckets,
  pancakeswapChartUrl,
  pancakeswapPeriod,
  parsePancakeswapSymbol,
  type PancakeswapBucket
} from '~/connections/providers/pancakeswap'
import {
  curveIntervalSeconds,
  curvePricePointToCandle,
  curveTokenInterval,
  parseCurveSymbol,
  type CurvePricePoint
} from '~/connections/providers/curve-finance'
import {
  parsePredictitSymbol,
  pickPredictitContract,
  predictit,
  predictitContractToCandle,
  predictitIntervalSeconds,
  type PredictitContract
} from '~/connections/providers/predictit'
import { KUCOIN_BASE_URL } from '~~/server/utils/kucoin'
import {
  LIVE,
  NET,
  corsAllowed,
  egressRefusedStatus,
  expectRealCandles,
  lazyShared,
  liveGet,
  livePost,
  skipIfEgressRefused,
  skipIfTransientServerError
} from './liveHelpers'

const nowSec = () => Math.floor(Date.now() / 1000)

// ---------------------------------------------------------------------------
// Binance — DIRECT. binanceHistory fetches keyless klines from the browser at
// data-api.binance.vision (api.binance.com is 451 from restricted locations)
// and maps rows with toCandle.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: binance (browser-direct keyless klines)', () => {
  it('fetches real klines with permissive CORS and maps to sane ascending candles', NET, async () => {
    const symbol = binanceSymbol('BTC/USDT')
    let status = 0
    let acao: string | null = null
    let json: unknown
    for (const host of BINANCE_SPOT_DATA_HOSTS) {
      const url = `${host}/api/v3/klines?symbol=${symbol}&interval=1h&limit=50`
      const got = await liveGet(url)
      status = got.status
      acao = got.acao
      json = got.json
      if (got.status === 200 || !isBinanceRestrictedStatus(got.status)) break
    }
    expect(status).toBe(200)
    // Browser-direct requirement: the response must be readable cross-origin.
    expect(corsAllowed(acao), `Binance klines ACAO was ${acao}`).toBe(true)
    const rows = json as unknown[][]
    expect(Array.isArray(rows)).toBe(true)
    // Same mapping as binanceHistory (the inline mapper is not exported).
    const candles = rows
      .map((r) =>
        toCandle({ time: Math.floor(Number(r[0]) / 1000), open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] })
      )
      .filter((c): c is NonNullable<typeof c> => c !== null)
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600 })
  })
})

// ---------------------------------------------------------------------------
// Coinbase — PROXY + KEYED for REST candles. coinbaseCandles (coinbase.ts:205)
// hits /api/v3/brokerage/products/{id}/candles through the Nitro proxy with an
// ES256 JWT minted server-side; there is NO keyless REST candle path in the
// adapter (the keyless surface is the public ticker WebSocket, out of scope
// here). So: (1) prove the keyed endpoint is alive by its 401 shape, and
// (2) validate mapCoinbaseCandles against the KEYLESS public sibling endpoint
// (/api/v3/brokerage/market/products/…/candles) which serves the identical
// candle payload shape.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: coinbase (proxied keyed candles; mapper checked on the keyless sibling)', () => {
  const product = coinbaseProduct('BTC/USD')
  const { gran, seconds } = coinbaseGranularity('1h')

  it('keyed candles endpoint is alive (401 without the server-minted JWT)', NET, async () => {
    const end = nowSec()
    const start = end - 24 * 3600
    const url = `https://api.coinbase.com/api/v3/brokerage/products/${product}/candles?start=${start}&end=${end}&granularity=${gran}`
    const { status } = await liveGet(url)
    // Keyless read is impossible by design — the adapter proxies with a JWT.
    expect(status).toBe(401)
  })

  it('public market-data sibling returns real candles that mapCoinbaseCandles parses', NET, async () => {
    // REVIEW NOTE (report, not a bug): Coinbase now serves a KEYLESS public
    // candles endpoint under /api/v3/brokerage/market/… with the same payload
    // shape as the keyed one the adapter uses. It sends no ACAO (so it is not
    // browser-direct-able), but via the proxy it could lift the key requirement
    // for charts. The adapter today requires a connection for fetchHistory.
    const end = nowSec()
    const start = end - 24 * seconds
    const url = `https://api.coinbase.com/api/v3/brokerage/market/products/${product}/candles?start=${start}&end=${end}&granularity=${gran}`
    const { status, json } = await liveGet(url)
    expect(status).toBe(200)
    const res = json as { candles?: Parameters<typeof mapCoinbaseCandles>[0] }
    const candles = mapCoinbaseCandles(res.candles ?? [])
    expectRealCandles(candles, { min: 10, freshWithinSec: 2 * 3600 })
  })
})

// ---------------------------------------------------------------------------
// Kraken — PROXY. krakenHistory / krakenFuturesHistory route the keyless OHLC
// REST reads through /api/connections/kraken (kraken.ts:321-393); the upstream
// endpoints themselves are keyless, so we verify them directly. No CORS
// assertion (proxy transport). Observed 2026-07-28: api.kraken.com now
// REFLECTS Origin on public REST — a drift from the docs' "no ACAO" matrix —
// recorded as an informational finding, not asserted (CF-colo variance).
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: kraken (keyless OHLC via proxy transport)', () => {
  it('spot /0/public/OHLC returns real candles through extractOHLC + mapKrakenOHLC', NET, async () => {
    const pair = krakenRestPair('BTC/USD')
    const interval = krakenInterval('1h')
    const url = `https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${interval}`
    const { status, json } = await liveGet(url)
    expect(status).toBe(200)
    const body = json as { error?: unknown[]; result?: Record<string, unknown> }
    expect(body.error ?? []).toEqual([])
    const candles = mapKrakenOHLC(extractOHLC(body.result ?? {}))
    expectRealCandles(candles, { min: 100, freshWithinSec: 2 * 3600 })
  })

  it('futures /api/charts/v1 returns real candles through mapKrakenFuturesCandles', NET, async () => {
    const symbol = krakenFuturesSymbol('pf_xbtusd')
    const { res, sec } = krakenFuturesResolution('1h')
    const to = nowSec()
    const from = to - 48 * sec
    const url = `https://futures.kraken.com/api/charts/v1/trade/${symbol}/${res}?from=${from}&to=${to}`
    const { status, json } = await liveGet(url)
    expect(status).toBe(200)
    const body = json as { candles?: Parameters<typeof mapKrakenFuturesCandles>[0] }
    const candles = mapKrakenFuturesCandles(body.candles ?? [])
    expectRealCandles(candles, { min: 20, freshWithinSec: 2 * 3600 })
  })
})

// ---------------------------------------------------------------------------
// BitMEX — PROXY. bitmexHistory (bitmex.ts:204) routes the keyless
// /trade/bucketed read through /api/connections/bitmex because BitMEX REST
// serves no CORS headers at all (confirmed live 2026-07-28: no ACAO). No CORS
// assertion. The row mapper is inline, so we replicate it with the exported
// bitmexBucketStart/bitmexBinSize + toCandle.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: bitmex (keyless bucketed trades via proxy transport)', () => {
  it('/api/v1/trade/bucketed returns real buckets that map to fresh candles', NET, async (ctx) => {
    const symbol = bitmexSymbol('BTC/USDT') // -> XBT_USDT (spot; the swaps settled)
    expect(symbol, 'BitMEX only lists spot now — a concatenated symbol is a settled contract').toBe('XBT_USDT')
    const interval = '1h'
    const binSize = bitmexBinSize(interval)
    const url = `https://www.bitmex.com/api/v1/trade/bucketed?binSize=${binSize}&symbol=${symbol}&count=50&reverse=true&partial=true`
    const { status, json } = await liveGet(url)
    // BitMEX now refuses US cloud IPs with 403 (same class as Bybit). Skip — a region
    // block is not "the keyless bucketed endpoint retired".
    skipIfEgressRefused(ctx, 'BitMEX', status)
    expect(status).toBe(200)
    const rows = json as { timestamp: string; open?: number; high?: number; low?: number; close?: number; volume?: number }[]
    expect(Array.isArray(rows)).toBe(true)
    const candles = rows
      .map((b) =>
        toCandle({
          time: bitmexBucketStart(b.timestamp, interval),
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume
        })
      )
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .sort((a, b) => a.time - b.time)
    // partial:true includes the forming bucket, so the newest start is < 1h old.
    // gappyOpen: BitMEX defines a bucket's open as the PREVIOUS bucket's close,
    // so after a price gap open can sit outside the bucket's own high/low —
    // observed live 2026-07-29 (high 64712.6 < open 64738.3). Venue quirk, not
    // a mapper bug; the chart renders it as-is.
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600, gappyOpen: true })
  })
})

// ---------------------------------------------------------------------------
// Deribit — PROXY for candle history, DIRECT for the live chart WebSocket.
// The chart endpoint serves no ACAO (see the CORS test below), which is exactly
// why deribitHistory now posts to /api/connections/deribit's keyless passthrough
// instead of fetching the venue from the browser. These tests still exercise the
// upstream URL the proxy calls, so a venue-side change is caught here.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: deribit (keyless candles via proxy transport)', () => {
  const chart = lazyShared(async () => {
    const instrument = deribitInstrument('btc') // -> BTC-PERPETUAL
    const resolution = deribitResolution('1h')
    const end = Date.now()
    const start = end - 49 * deribitResolutionSeconds(resolution) * 1000
    const qs = new URLSearchParams({
      instrument_name: instrument,
      start_timestamp: String(start),
      end_timestamp: String(end),
      resolution
    })
    return liveGet(`https://www.deribit.com/api/v2/public/get_tradingview_chart_data?${qs}`)
  })

  it('the upstream chart URL returns real data mapDeribitChart parses', NET, async () => {
    const { status, json } = await chart()
    expect(status).toBe(200)
    const body = json as { result?: Parameters<typeof mapDeribitChart>[0] }
    const candles = mapDeribitChart(body.result)
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600 })
  })

  it('the chart endpoint serves NO ACAO — which is why history is proxied', NET, async () => {
    // Observed live 2026-07-28/29 and re-verified 2026-07-29, across origins:
    //   GET /api/v2/public/get_time                       -> ACAO reflects Origin
    //   GET /api/v2/public/get_tradingview_chart_data?…   -> NO ACAO at all
    // A browser gets the bytes and refuses to let JS read them, so fetching this
    // endpoint browser-direct made Deribit chart history fail in the real app
    // while passing every non-browser test. deribitHistory therefore routes
    // through the proxy's keyless passthrough. If this test starts FAILING,
    // Deribit restored CORS here and the direct path could come back — re-review
    // (and update docs/browser-direct-connectors.md) before changing transport.
    const { acao } = await chart()
    expect(corsAllowed(acao), `chart ACAO is now ${acao} — Deribit may have fixed CORS`).toBe(false)
    // Contrast probe proving CORS is endpoint-specific, not network-wide:
    const time = await liveGet('https://www.deribit.com/api/v2/public/get_time')
    expect(time.status).toBe(200)
    expect(corsAllowed(time.acao), `get_time ACAO was ${time.acao}`).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Polymarket — DIRECT. resolveTokenId (polymarket.ts:244) queries Gamma and
// polymarketCandles (polymarket.ts:275) queries CLOB /prices-history, both
// keyless from the browser. A live top-volume market is discovered instead of
// hardcoding a slug that would expire.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: polymarket (browser-direct Gamma + CLOB prices-history)', () => {
  interface GammaMarket {
    slug?: string
    clobTokenIds?: unknown
    outcomes?: unknown
  }
  const discovery = lazyShared(async () => {
    const url = 'https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=1&order=volumeNum&ascending=false'
    const res = await liveGet(url)
    const market = (res.json as GammaMarket[])[0]
    return { res, market }
  })

  it('Gamma resolves a live market to an outcome token (CORS *)', NET, async () => {
    const { res, market } = await discovery()
    expect(res.status).toBe(200)
    expect(corsAllowed(res.acao), `Gamma ACAO was ${res.acao}`).toBe(true)
    expect(market?.slug).toBeTruthy()
    // The adapter's slug parsing + Gamma's JSON-string-encoded arrays:
    const parsed = parsePolymarketSymbol(`${market!.slug}:Yes`)
    expect(parsed.slug).toBe(market!.slug!.toLowerCase())
    const token = pickOutcomeToken(market!.clobTokenIds, market!.outcomes, parsed.outcome)
    expect(token).toMatch(/^\d{16,}$/)
  })

  it('CLOB prices-history returns a real probability series (CORS *)', NET, async () => {
    const { market } = await discovery()
    const token = pickOutcomeToken(market!.clobTokenIds, market!.outcomes, 'Yes')
    const fidelity = polymarketFidelityMinutes('1h')
    const endTs = nowSec()
    const startTs = endTs - fidelity * 60 * 72
    const url = `https://clob.polymarket.com/prices-history?market=${token}&startTs=${startTs}&endTs=${endTs}&fidelity=${fidelity}`
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `CLOB ACAO was ${acao}`).toBe(true)
    const history = (json as { history?: PricePoint[] }).history ?? []
    const candles = history.map(pricePointToCandle).filter((c): c is NonNullable<typeof c> => c !== null)
    expectRealCandles(candles, { min: 5 })
    // Probability prices live in [0, 1].
    for (const c of candles) {
      expect(c.close).toBeGreaterThanOrEqual(0)
      expect(c.close).toBeLessThanOrEqual(1)
    }
  })
})

// ---------------------------------------------------------------------------
// Kalshi — PROXY (fully proxy-only; kalshi.ts routes even keyless candlesticks
// through /api/connections/kalshi -> api.elections.kalshi.com). No CORS
// assertion. A live, traded BTC-strike market is discovered instead of
// hardcoding a ticker that would expire.
//
// TWO THINGS ABOUT KALSHI'S CANDLESTICKS ARE COUNTER-INTUITIVE, and getting
// either wrong makes this block fail against a perfectly healthy venue:
//
//   * `volume_fp` IS "0.00" ON EVERY OPEN MARKET. Cumulative volume only lands
//     after settlement, so ranking open markets by it sorts an all-zero list and
//     silently returns whichever strike came back first — usually an untraded
//     one whose last candle is hours old. `volume_24h_fp` (and open_interest_fp)
//     are the fields that actually show trading, so rank by that.
//   * A PERIOD ONLY APPEARS ONCE IT HAS COMPLETED. KXBTCD's liquidity lives in
//     its HOURLY markets, which exist for 60 minutes — so period_interval=60
//     (our '1h') returns ZERO rows for exactly the markets people trade, while
//     the quiet day-long strikes return stale ones. Asking for 1-MINUTE periods
//     is what reads a live market live: seconds-old candles on the busiest one.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: kalshi (keyless candlesticks via proxy transport)', () => {
  interface KalshiMarketRow {
    ticker?: string
    volume_24h_fp?: string
    open_interest_fp?: string
    floor_strike?: number
    open_time?: string
    close_time?: string
  }
  const discovery = lazyShared(async () => {
    // The BTC-price series trades around the clock, so a market with 24h volume
    // exists at any hour — including weekends, when the equity/FX venues are shut.
    const mkts = await liveGet('https://api.elections.kalshi.com/trade-api/v2/markets?limit=200&status=open&series_ticker=KXBTCD')
    const all = ((mkts.json as { markets?: KalshiMarketRow[] }).markets ?? []).filter((m) => m.ticker)
    expect(all.length).toBeGreaterThan(0)
    const traded = all
      .filter((m) => Number(m.volume_24h_fp ?? 0) > 0)
      .sort((a, b) => Number(b.volume_24h_fp ?? 0) - Number(a.volume_24h_fp ?? 0))
    expect(traded.length, 'no open KXBTCD market reports 24h volume — the venue or the field drifted').toBeGreaterThan(0)
    const periodMinutes = kalshiPeriodInterval('1m')
    expect(periodMinutes).toBe(1)
    const end = nowSec()
    const start = end - 3600 * 24
    const read = async (row: KalshiMarketRow) => {
      const ticker = kalshiTicker(row.ticker)
      const series = kalshiSeriesTicker(ticker)
      const url =
        `https://api.elections.kalshi.com/trade-api/v2/series/${encodeURIComponent(series)}` +
        `/markets/${encodeURIComponent(ticker)}/candlesticks?start_ts=${start}&end_ts=${end}&period_interval=${periodMinutes}`
      return { ticker, candles: await liveGet(url) }
    }
    // Right on the hour boundary the busiest market can have just closed while its
    // successor has not printed a candle yet, so take the freshest of the top few
    // rather than betting the whole block on rank 1.
    const tops = await Promise.all(traded.slice(0, 3).map(read))
    const newestOf = (r: (typeof tops)[number]) => {
      const rows = (r.candles.json as { candlesticks?: Record<string, unknown>[] }).candlesticks ?? []
      return rows.length ? Math.max(...rows.map((x) => Number(x.end_period_ts ?? 0))) : 0
    }
    return [...tops].sort((a, b) => newestOf(b) - newestOf(a))[0]!
  })

  it('candlesticks endpoint serves real quote/price data for a live market', NET, async () => {
    const { candles } = await discovery()
    expect(candles.status).toBe(200)
    const rows = (candles.json as { candlesticks?: Record<string, unknown>[] }).candlesticks ?? []
    expect(rows.length).toBeGreaterThan(0)
    // Prove the data is real by parsing the shape Kalshi serves TODAY: every
    // OHLC sub-object now carries *_dollars string fields (see the pinned
    // finding below). At least one period must quote a finite yes_ask close.
    const quoted = rows.filter((r) => {
      const ask = r.yes_ask as Record<string, string> | null | undefined
      const price = r.price as Record<string, string> | null | undefined
      const close = Number(ask?.close_dollars ?? price?.close_dollars)
      return Number.isFinite(close) && close >= 0 && close <= 1
    })
    expect(quoted.length).toBeGreaterThan(0)
    // end_period_ts is still unix seconds, and on a market trading right now the
    // newest 1-minute period is minutes old. A wider window here would let a
    // frozen feed pass as healthy, which is the failure this block exists to catch.
    const newest = Math.max(...rows.map((r) => Number(r.end_period_ts ?? 0)))
    expect(nowSec() - newest, 'the busiest KXBTCD market has no recent candle — feed may be stalled').toBeLessThanOrEqual(30 * 60)
  })

  it('mapKalshiCandles parses today\'s dollar-string payload into cent candles', NET, async () => {
    // Kalshi's candlesticks stopped serving the integer-cent OHLC fields; a row
    // now looks like:
    //   { end_period_ts, volume_fp: "14455.58",
    //     price:   { open_dollars: "0.4400", close_dollars: "0.4900", … },
    //     yes_bid: { open_dollars: "0.4300", … }, yes_ask: { … } }
    // The mapper read only the old keys, so every field resolved undefined,
    // toCandle dropped every row, and Kalshi charts rendered EMPTY. It now reads
    // *_dollars (×100 → cents) with the legacy keys as fallback. This test is the
    // regression guard against that drift recurring in either direction.
    const { candles } = await discovery()
    const rows = (candles.json as { candlesticks?: unknown[] }).candlesticks ?? []
    expect(rows.length).toBeGreaterThan(0)
    const mapped = mapKalshiCandles(rows as Parameters<typeof mapKalshiCandles>[0])
    expect(mapped.length, 'mapKalshiCandles dropped every live row — payload drifted again').toBeGreaterThan(0)
    // Kalshi prices are probabilities: 0–100 cents, and OHLC must be coherent.
    for (const c of mapped) {
      for (const v of [c.open, c.high, c.low, c.close]) {
        expect(Number.isFinite(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(100)
      }
      expect(c.high).toBeGreaterThanOrEqual(c.low)
    }
  })
})

// ---------------------------------------------------------------------------
// LMAX Exchange + LMAX Digital — public data is browser-direct, but candles are
// SYNTHESIZED from the TICKER WebSocket (lmaxApi.ts): there is NO OHLC/candle
// REST endpoint on the venue at all, and driving a long-lived WS from this
// HTTP-oriented suite would test our reconnect plumbing, not the venue — so the
// WS stream is intentionally SKIPPED. What fetchHistory actually calls over
// HTTP is the /v1/ticker/{instrument} snapshot (the seed bar), so that is what
// we verify — data + CORS — on both hosts. Keep the request count LOW: LMAX
// rate limiting is brutal (429s an IP for up to an hour), so each host is read
// exactly twice (instruments once, ticker once) and both reads are shared.
//
// THIS SUITE USED TO FAIL EVERY WEEKEND, which is the whole point of the
// rewrite. It asserted `status === 200` on the FX ticker; LMAX answers a CLOSED
// session with `204 No Content`, so the test broke on Saturdays while the app
// silently rendered an empty chart with no explanation. Both halves are now
// pinned properly:
//   - the SET of instruments the public host carries is asserted against the
//     adapter's own spec.symbolExamples (a stale example 404s — `gbp-usd` was
//     advertised and does not exist on this host),
//   - the ticker is accepted as EITHER a live quote (session open) or a 204
//     (session closed), and each branch is verified for what the adapter does
//     with it: seed a real bar, or raise the terminal "market closed" error
//     rather than an empty series.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: lmax + lmax digital (browser-direct ticker seed; WS synth skipped)', () => {
  const cases = [
    {
      name: 'LMAX Exchange (FX)',
      host: LMAX_FX_HOST,
      symbol: 'EUR/USD',
      fallback: 'eur-usd',
      provider: lmax,
      /** FX/metals/index instruments trade on a session and go quiet at weekends. */
      alwaysQuoting: false
    },
    {
      name: 'LMAX Digital (crypto)',
      host: LMAX_DIGITAL_HOST,
      symbol: 'BTC/USD',
      fallback: 'btc-usd',
      provider: lmaxDigital,
      /** Crypto books quote around the clock — a 204 here IS a real regression. */
      alwaysQuoting: true
    }
  ]

  // One shared read per host keeps us inside LMAX's 1 req/s courtesy budget.
  const catalogs = new Map(cases.map((c) => [c.host, lazyShared(() => liveGet(lmaxInstrumentsUrl(c.host)))]))
  const tickers = new Map(
    cases.map((c) => [c.host, lazyShared(() => liveGet(`${c.host}/v1/ticker/${lmaxInstrumentId(c.symbol, c.fallback)}`))])
  )

  it.for(cases)('$name /v1/instruments carries every symbol the adapter advertises', NET, async ({ host, provider }, ctx) => {
    const { status, acao, json } = await catalogs.get(host)!()
    skipIfTransientServerError(ctx, host, status)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `${host} instruments ACAO was ${acao}`).toBe(true)
    const rows = json as LmaxInstrument[]
    expect(Array.isArray(rows)).toBe(true)
    expect(rows.length).toBeGreaterThan(0)
    const ids = new Set(rows.map((r) => r.instrument_id))
    // The regression guard: the model is handed spec.symbolExamples and charts
    // them verbatim, so an example this host does not carry is a 404 by
    // construction. (`gbp-usd` was advertised on the FX venue and 404s — the
    // public FX host lists only eur-usd/usd-jpy/xau-usd/xti-usd/uk100.)
    for (const example of provider.spec?.symbolExamples ?? []) {
      expect(ids.has(example), `${provider.id} advertises "${example}", which /v1/instruments does not carry`).toBe(true)
    }
  })

  it.for(cases)('$name /v1/ticker either quotes live or reports a closed session', NET, async (c, ctx) => {
    const instrument = lmaxInstrumentId(c.symbol, c.fallback)
    const { status, acao, json } = await tickers.get(c.host)!()
    skipIfTransientServerError(ctx, c.host, status)
    expect(corsAllowed(acao), `${c.host} ACAO was ${acao}`).toBe(true)

    if (status === 204) {
      // Closed session. Legitimate for the session-bound FX host; NOT for crypto.
      expect(c.alwaysQuoting, `${c.name} answered 204 — a 24/7 crypto book should always quote`).toBe(false)
      // What matters is that the adapter SAYS so. Before the fix this path
      // resolved to an empty candle array and the chart sat blank forever.
      expect(lmaxClosedMessage(instrument)).toMatch(/trading session is closed/i)
      return
    }

    expect(status).toBe(200)
    const ticker = json as LmaxTicker
    expect(ticker.instrument_id).toBe(instrument)
    const price = lmaxTickerPrice(ticker)
    expect(price).toBeDefined()
    expect(price!).toBeGreaterThan(0)
    // Ticker timestamp must be recent (7-day slack survives FX weekends).
    const ts = Date.parse(ticker.timestamp ?? '')
    expect(Number.isFinite(ts)).toBe(true)
    expect(Date.now() - ts).toBeLessThanOrEqual(7 * 24 * 3600 * 1000)
    // The adapter's seed bar (what fetchHistory returns) builds from this.
    const seed = seedCandlesFromTicker(ticker, lmaxIntervalSeconds('1h'), nowSec())
    expectRealCandles(seed, { min: 1 })
  })

  it('LMAX has no OHLC history endpoint — the synth path is not a shortcut', NET, async () => {
    // Pinned so a future contributor does not "fix" the synthesized-candle path by
    // assuming a candles endpoint exists. It does not, on either host: the venue
    // serves OHLC over FIX only. If this ever starts answering 200, LMAX shipped a
    // REST candle API and fetchHistory should be rewritten to use it.
    const { status } = await liveGet(`${LMAX_DIGITAL_HOST}/v1/candles/btc-usd`)
    expect(status, 'LMAX now serves REST candles — replace the ticker-synth seed').toBeGreaterThanOrEqual(400)
  })
})

// ===========================================================================
// The keyless venues added by the 2026-08-02 coverage sweep. Every venue whose
// adapter declares `requiresKey: false` now has a live test here or in
// live-social / live-openData — test/utils/keylessCoverage.test.ts fails the
// hermetic build if that stops being true.
//
// Each test drives the venue through the adapter's OWN exported symbol/interval
// mappers and its OWN candle mapper, so a payload drift breaks the test rather
// than silently emptying a chart (the Kalshi *_dollars lesson).
// ===========================================================================

// ---------------------------------------------------------------------------
// OKX — DIRECT. okxHistory (okx.ts) fetches keyless /api/v5/market/candles
// straight from the browser; CORS is asserted because the adapter depends on it.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: okx (browser-direct keyless candles)', () => {
  it('/api/v5/market/candles maps through mapOkxCandles to fresh candles', NET, async () => {
    const instId = okxInstId('BTC/USDT')
    const bar = okxBar('1h')
    const url = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${bar}&limit=50`
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `OKX ACAO was ${acao}`).toBe(true)
    const body = json as { code?: string; msg?: string; data?: OkxCandleRow[] }
    expect(body.code, body.msg).toBe('0')
    const candles = mapOkxCandles(body.data)
    // OKX serves NEWEST-first; the mapper must have reversed them into ascending.
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600 })
  })
})

// ---------------------------------------------------------------------------
// Bybit — DIRECT. bybitHistory fetches keyless /v5/market/kline from the
// browser (api.bybit.com, then api.bytick.com on 403/451). USDT pairs chart
// as SPOT (bybitCategoryForSymbol), so that is what the URL asserts.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: bybit (browser-direct keyless klines)', () => {
  it('/v5/market/kline maps through mapBybitKlines to fresh candles', NET, async (ctx) => {
    const symbol = bybitSymbol('BTC/USDT')
    const category = bybitCategoryForSymbol(symbol)
    expect(category).toBe('spot')
    const interval = bybitInterval('1h')
    let status = 0
    let acao: string | null = null
    let json: unknown
    for (const host of BYBIT_PUBLIC_REST_HOSTS) {
      const got = await liveGet(bybitKlineUrl(symbol, category, interval, 50, host))
      status = got.status
      acao = got.acao
      json = got.json
      if (got.status === 200 || !isBybitRestrictedStatus(got.status)) break
    }
    // Both documented hosts refused: that is Bybit's region block on the runner's
    // cloud IP (the adapter's own host-walk already exhausted its options), not a
    // change to /v5/market/kline. Skipping keeps a real breakage visible.
    skipIfEgressRefused(ctx, 'Bybit', status)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Bybit ACAO was ${acao}`).toBe(true)
    const body = json as { retCode?: number; retMsg?: string; result?: { list?: BybitKlineRow[] } }
    expect(body.retCode, body.retMsg).toBe(0)
    const candles = mapBybitKlines(body.result?.list)
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600 })
  })
})

// ---------------------------------------------------------------------------
// KuCoin — PROXY. kucoinHistory routes even the keyless read through
// /api/connections/kucoin because KuCoin serves NO CORS headers at all (this
// test re-verifies that, since it is the reason the transport is what it is).
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: kucoin (keyless candles via proxy transport)', () => {
  it('/api/v1/market/candles maps through mapKucoinCandles to fresh candles', NET, async () => {
    const symbol = kucoinSymbol('BTC/USDT')
    const type = kucoinType('1h')
    const url = `${KUCOIN_BASE_URL}/api/v1/market/candles?type=${type}&symbol=${symbol}`
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    // Pinned: no CORS is exactly why kucoinHistory goes through the Nitro proxy.
    // If this flips, KuCoin opened up and the direct path becomes possible.
    expect(corsAllowed(acao), `KuCoin now sends ACAO ${acao} — the proxy hop could be dropped`).toBe(false)
    const body = json as { code?: string; data?: KucoinCandleRow[] }
    expect(body.code).toBe('200000')
    // Rows are `[time, open, CLOSE, high, low, volume, turnover]` — note the o,c,h,l
    // order. A naive OHLC read would silently invert high/low, so this is the guard.
    const candles = mapKucoinCandles(body.data)
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600 })
  })
})

// ---------------------------------------------------------------------------
// Hyperliquid — DIRECT. The whole public API is one POST endpoint
// (api.hyperliquid.xyz/info) with a `type` discriminator; hyperliquidHistory
// posts `candleSnapshot`. CORS is asserted (the adapter calls it from the
// browser).
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: hyperliquid (browser-direct keyless candleSnapshot)', () => {
  it('POST /info candleSnapshot maps through mapHyperliquidCandles', NET, async () => {
    const coin = hyperliquidCoin('BTC-PERP')
    expect(coin).toBe('BTC')
    const interval = hyperliquidInterval('1h')
    const endTime = Date.now()
    const startTime = endTime - 51 * hyperliquidIntervalSeconds(interval) * 1000
    const { status, acao, json } = await livePost('https://api.hyperliquid.xyz/info', {
      type: 'candleSnapshot',
      req: { coin, interval, startTime, endTime }
    })
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Hyperliquid ACAO was ${acao}`).toBe(true)
    const candles = mapHyperliquidCandles(json as HyperliquidRawCandle[])
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600 })
  })
})

// ---------------------------------------------------------------------------
// CCXT — DIRECT, and the only venue whose transport is a LIBRARY rather than a
// URL this suite can build. So the test drives the real ccxt package the same
// way ccxtCandles does (loadMarkets + fetchOHLCV) and pushes the rows through
// mapCcxtOhlcv. A ccxt release that renames a market or changes the row shape
// breaks here instead of in a user's widget.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: ccxt (library transport over a CORS-proven exchange)', () => {
  it('fetchOHLCV on an allow-listed exchange maps through mapCcxtOhlcv', { timeout: 90_000, retry: 1 }, async (ctx) => {
    const mod = (await import('ccxt')) as unknown as Record<string, unknown> & { default?: Record<string, unknown> }
    const lib = (mod.default ?? mod) as Record<string, unknown>
    // The allow-list is walked rather than pinned to its first entry, for the same
    // reason bybitHistory walks two hosts: the default (binance) answers 451 to a US
    // cloud IP, which says nothing about whether mapCcxtOhlcv still parses ccxt's
    // rows. The FIRST exchange this runner is permitted to reach proves the mapper;
    // the allow-list's completeness is the sibling test's job.
    let rows: CcxtOhlcvRow[] | null = null
    let refused = 0
    for (const candidate of CCXT_BROWSER_EXCHANGES) {
      const exchangeId = resolveCcxtExchangeId(candidate)
      const Ctor = lib[exchangeId] as new (opts: Record<string, unknown>) => {
        loadMarkets: () => Promise<unknown>
        fetchOHLCV: (s: string, tf?: string, since?: number, limit?: number) => Promise<CcxtOhlcvRow[]>
      }
      expect(typeof Ctor, `the installed ccxt build has no "${exchangeId}" exchange`).toBe('function')
      const ex = new Ctor(ccxtExchangeOptions(exchangeId))
      try {
        await ex.loadMarkets()
        rows = await ex.fetchOHLCV(ccxtSymbol('BTC/USDT'), ccxtTimeframe('1h'), undefined, 50)
        break
      } catch (err) {
        // Only a REGION refusal is allowed to move on to the next exchange. A shape
        // change, a renamed market or a dead endpoint still fails, on the spot.
        const status = egressRefusedStatus(err)
        if (!status) throw err
        refused = status
      }
    }
    skipIfEgressRefused(ctx, 'Every allow-listed ccxt exchange', refused)
    const candles = mapCcxtOhlcv(rows ?? [])
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600 })
  })

  it('every allow-listed exchange id still exists in the installed ccxt build', { timeout: 60_000, retry: 1 }, async () => {
    // CCXT_BROWSER_EXCHANGES is an allow-list the adapter refuses to go outside.
    // If ccxt renames or drops one, the connector offers a choice that throws.
    const mod = (await import('ccxt')) as unknown as Record<string, unknown> & { default?: Record<string, unknown> }
    const lib = (mod.default ?? mod) as Record<string, unknown>
    for (const id of CCXT_BROWSER_EXCHANGES) {
      expect(typeof lib[id], `ccxt no longer ships the "${id}" exchange`).toBe('function')
    }
  })
})

// ---------------------------------------------------------------------------
// Jupiter — DIRECT. jupiterCandles reads datapi /v2/charts for an SPL mint;
// jupiterSpotPrice (the keyless validate ping) reads lite-api /price/v3.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: jupiter (browser-direct keyless Solana charts)', () => {
  it('datapi /v2/charts maps through mapJupiterCandles for the wrapped-SOL mint', NET, async () => {
    const mint = jupiterMint('SOL')
    const url =
      `https://datapi.jup.ag/v2/charts/${mint}?interval=${jupiterChartInterval('1h')}` +
      `&to=${Date.now()}&candles=50&type=price`
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Jupiter datapi ACAO was ${acao}`).toBe(true)
    const candles = mapJupiterCandles((json as { candles?: JupiterChartBar[] }).candles)
    expectRealCandles(candles, { min: 40, freshWithinSec: 2 * 3600 })
  })

  it('lite-api /price/v3 quotes the mint — the keyless validate ping', NET, async () => {
    const mint = jupiterMint('SOL')
    const { status, acao, json } = await liveGet(`https://lite-api.jup.ag/price/v3?ids=${mint}`)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Jupiter lite-api ACAO was ${acao}`).toBe(true)
    const price = (json as Record<string, { usdPrice?: number }>)[mint]?.usdPrice
    expect(Number.isFinite(price), 'no usdPrice for the wrapped-SOL mint').toBe(true)
    expect(price!).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// PancakeSwap — PROXY. pancakeswapCandles reads the explorer's cached token
// price chart through /api/connections/http, because the explorer sends no CORS
// headers. Data-only by design (placing a swap would need the wallet's private
// key, which this codebase refuses).
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: pancakeswap (keyless token chart via proxy transport)', () => {
  it('explorer token chart maps through mapPancakeswapBuckets for CAKE on BSC', NET, async () => {
    // The adapter's own default probe target (CAKE on BSC, v3 — deepest liquidity).
    const { chain, address, protocol } = parsePancakeswapSymbol(CAKE_BSC)
    expect({ chain, protocol }).toEqual({ chain: 'bsc', protocol: 'v3' })
    // The URL the adapter itself builds, not a copy of it.
    const url = pancakeswapChartUrl(CAKE_BSC, '1h')
    expect(url).toContain(`/tokens/chart/bsc/${address}/v3/price`)
    expect(url).toContain(`period=${pancakeswapPeriod('1h')}`)
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    // PINNED, and this is the whole reason the transport is what it is. The explorer
    // sits behind Cloudflare and used to reflect our origin on a cache MISS — that
    // flapping is what the 2026-08-02 comment here described. Re-probed 2026-09-17 it
    // sends NO access-control-allow-origin on a HIT *or* a forced MISS, so the venue
    // has genuinely closed the door and the adapter routes through the open-HTTP
    // proxy (docs/browser-direct-connectors.md). A forced MISS is still what we
    // assert against: if THAT ever reflects our origin again, the direct path
    // reopened and this hop can be reconsidered — the KuCoin pin, same shape.
    const fresh = await liveGet(`${url}&cb=live-${status}-${(json as unknown[])?.length ?? 0}`)
    expect(fresh.status, 'PancakeSwap rejected a cache-busted read').toBe(200)
    expect(
      corsAllowed(fresh.acao),
      `PancakeSwap now sends ACAO ${fresh.acao} on a cache MISS (cached-hit ACAO was ${acao}) — the proxy hop could be dropped`
    ).toBe(false)
    const candles = mapPancakeswapBuckets(json as PancakeswapBucket[])
    // The 1W period buckets hourly. The explorer's cache has been seen ~3.4h
    // behind wall clock on a quiet CAKE chart, so allow a 4h window.
    expectRealCandles(candles, { min: 20, freshWithinSec: 4 * 3600 })
  })
})

// ---------------------------------------------------------------------------
// Curve — DIRECT. curveCandles has TWO shapes: one address = a token's USD price
// history (flat candles), three = real pair OHLC inside a pool. The token path is
// the cheap, always-available one, so that is what runs here.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: curve finance (browser-direct keyless price history)', () => {
  it('/v1/usd_price/{chain}/{token}/history maps through curvePricePointToCandle', { timeout: 30_000, retry: 1 }, async () => {
    const parsed = parseCurveSymbol('0x6b175474e89094c44da98b954eedeac495271d0f') // DAI
    expect(parsed.chain).toBe('ethereum')
    const end = nowSec()
    const start = end - curveIntervalSeconds('1h') * 50
    const url =
      `https://prices.curve.finance/v1/usd_price/${parsed.chain}/${parsed.token}/history` +
      `?interval=${curveTokenInterval('1h')}&start=${start}&end=${end}`
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Curve ACAO was ${acao}`).toBe(true)
    const candles = (json as { data?: CurvePricePoint[] }).data
      ?.map(curvePricePointToCandle)
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .sort((a, b) => a.time - b.time)
    expectRealCandles(candles ?? [], { min: 20, freshWithinSec: 6 * 3600 })
    // DAI is a USD stablecoin: a price far off $1 means the mapper read the wrong field.
    for (const c of candles ?? []) expect(Math.abs(c.close - 1)).toBeLessThan(0.2)
  })
})

// ---------------------------------------------------------------------------
// PredictIt — PROXY (no CORS headers), and the one keyless venue with NO history
// at all: fetchHistory throws by design and `subscribe` polls the live price into
// flat candles. Market ids CHURN as markets resolve, so the test DISCOVERS one
// from /all rather than hardcoding an id that would rot.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: predictit (keyless market snapshot via proxy transport)', () => {
  const all = lazyShared(() => liveGet('https://www.predictit.org/api/marketdata/all/'))

  it('/all lists live markets whose contracts price as probabilities', NET, async () => {
    const { status, acao, json } = await all()
    expect(status).toBe(200)
    // Pinned: no CORS is why the adapter reads PredictIt through /api/connections/http.
    expect(corsAllowed(acao), `PredictIt now sends ACAO ${acao} — the proxy hop could be dropped`).toBe(false)
    const markets = (json as { markets?: { id?: number; contracts?: PredictitContract[] }[] }).markets ?? []
    expect(markets.length).toBeGreaterThan(0)

    // Drive the adapter's own parse -> pick -> candle chain on a real market.
    const market = markets.find((m) => (m.contracts ?? []).length > 0)!
    expect(market, 'no PredictIt market carried any contracts').toBeTruthy()
    const parsed = parsePredictitSymbol(String(market.id))
    expect(parsed.marketId).toBe(String(market.id))
    const contract = pickPredictitContract(market.contracts)
    const candle = predictitContractToCandle(contract, nowSec(), predictitIntervalSeconds('1h'))
    expect(candle, 'the picked contract quoted no price at all').toBeTruthy()
    // PredictIt prices are dollars in [0, 1] = implied probability.
    expect(candle!.close).toBeGreaterThan(0)
    expect(candle!.close).toBeLessThanOrEqual(1)
    // Synthesized bars are flat by construction (point-in-time price, not OHLC).
    expect(candle!.open).toBe(candle!.close)
    expect(candle!.high).toBe(candle!.close)
    expect(candle!.low).toBe(candle!.close)
  })

  it('fetchHistory refuses instead of pretending — PredictIt has no history API', NET, () => {
    // The honest-claims guard: this venue's charts come from polling alone, and
    // the adapter SAYS so rather than returning an empty series that reads as a
    // broken connector. (It throws synchronously rather than rejecting; every
    // caller awaits it inside an async function, so both land in the same catch.)
    expect(() => predictit.fetchHistory({ symbol: '7589', interval: '1h' }, null)).toThrow(/no history endpoint/i)
  })
})
