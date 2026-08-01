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
import { binanceSymbol } from '~/connections/providers/binance'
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
import { LIVE, NET, corsAllowed, expectRealCandles, lazyShared, liveGet } from './liveHelpers'

const nowSec = () => Math.floor(Date.now() / 1000)

// ---------------------------------------------------------------------------
// Binance — DIRECT. binanceHistory (binance.ts:159) fetches keyless klines
// straight from the browser at api.binance.com and maps rows with toCandle.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: binance (browser-direct keyless klines)', () => {
  it('fetches real klines with permissive CORS and maps to sane ascending candles', NET, async () => {
    const symbol = binanceSymbol('BTC/USDT')
    const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=1h&limit=50`
    const { status, acao, json } = await liveGet(url)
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
  it('/api/v1/trade/bucketed returns real buckets that map to fresh candles', NET, async () => {
    const symbol = bitmexSymbol('BTC/USD') // -> XBTUSD
    const interval = '1h'
    const binSize = bitmexBinSize(interval)
    const url = `https://www.bitmex.com/api/v1/trade/bucketed?binSize=${binSize}&symbol=${symbol}&count=50&reverse=true&partial=true`
    const { status, json } = await liveGet(url)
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
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: kalshi (keyless candlesticks via proxy transport)', () => {
  interface KalshiMarketRow {
    ticker?: string
    volume_fp?: string
    floor_strike?: number
    open_time?: string
    close_time?: string
  }
  const discovery = lazyShared(async () => {
    // The daily BTC-price series always has open, actively traded strikes. The
    // series also carries HOURLY markets that may have opened minutes ago (no
    // completed candle periods yet), so prefer the highest-volume market that
    // has already been trading for a couple of hours and hasn't closed.
    const mkts = await liveGet('https://api.elections.kalshi.com/trade-api/v2/markets?limit=200&status=open&series_ticker=KXBTCD')
    const all = ((mkts.json as { markets?: KalshiMarketRow[] }).markets ?? []).filter((m) => m.ticker)
    expect(all.length).toBeGreaterThan(0)
    const now = Date.now()
    const seasoned = all.filter(
      (m) => Date.parse(m.open_time ?? '') <= now - 2 * 3600 * 1000 && Date.parse(m.close_time ?? '') > now
    )
    const rows = seasoned.length ? seasoned : all
    const best = [...rows].sort((a, b) => Number(b.volume_fp ?? 0) - Number(a.volume_fp ?? 0))[0]!
    const ticker = kalshiTicker(best.ticker)
    const series = kalshiSeriesTicker(ticker)
    const periodMinutes = kalshiPeriodInterval('1h')
    const end = nowSec()
    const start = end - periodMinutes * 60 * 24
    const url =
      `https://api.elections.kalshi.com/trade-api/v2/series/${encodeURIComponent(series)}` +
      `/markets/${encodeURIComponent(ticker)}/candlesticks?start_ts=${start}&end_ts=${end}&period_interval=${periodMinutes}`
    const candles = await liveGet(url)
    return { ticker, candles }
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
    // end_period_ts is still unix seconds and recent.
    const newest = Math.max(...rows.map((r) => Number(r.end_period_ts ?? 0)))
    expect(nowSec() - newest).toBeLessThanOrEqual(3 * 3600)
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

  it.each(cases)('$name /v1/instruments carries every symbol the adapter advertises', NET, async ({ host, provider }) => {
    const { status, acao, json } = await catalogs.get(host)!()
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

  it.each(cases)('$name /v1/ticker either quotes live or reports a closed session', NET, async (c) => {
    const instrument = lmaxInstrumentId(c.symbol, c.fallback)
    const { status, acao, json } = await tickers.get(c.host)!()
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
