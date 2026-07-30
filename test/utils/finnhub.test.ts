// @vitest-environment node
//
// Pure-logic tests for the browser-safe Finnhub mappers in
// app/connections/providers/finnhub.ts: the interval -> resolution plan, the
// symbol -> candle-endpoint routing, poll cadence, and the parallel-array ->
// Candle mapping. No Nuxt environment needed — the `~` alias resolves via
// vitest.config.ts. Anything that needs the network / a key lives in the proxy
// and is not exercised here.

import { describe, it, expect } from 'vitest'
import { finnhubPlanFor, finnhubPollMs, finnhubEndpointFor, mapFinnhubCandles } from '~/connections/providers/finnhub'

describe('finnhubPlanFor', () => {
  it('maps intraday intervals to minute resolutions', () => {
    expect(finnhubPlanFor('1m').resolution).toBe('1')
    expect(finnhubPlanFor('5m').resolution).toBe('5')
    expect(finnhubPlanFor('15m').resolution).toBe('15')
    expect(finnhubPlanFor('30m').resolution).toBe('30')
    expect(finnhubPlanFor('1h').resolution).toBe('60')
  })

  it('maps day/week/month to letter resolutions', () => {
    expect(finnhubPlanFor('1d').resolution).toBe('D')
    expect(finnhubPlanFor('1w').resolution).toBe('W')
    expect(finnhubPlanFor('1M').resolution).toBe('M')
  })

  it('falls back to 1d for unmapped or missing input', () => {
    expect(finnhubPlanFor('4h').resolution).toBe('D')
    expect(finnhubPlanFor(undefined).resolution).toBe('D')
  })
})

describe('finnhubPollMs', () => {
  it('polls intraday faster than daily and coarser', () => {
    expect(finnhubPollMs('1m')).toBe(15_000)
    expect(finnhubPollMs('1h')).toBe(15_000)
    expect(finnhubPollMs('1d')).toBe(60_000)
    expect(finnhubPollMs('1M')).toBe(60_000)
  })
})

describe('finnhubEndpointFor', () => {
  it('routes bare tickers to the stock endpoint', () => {
    expect(finnhubEndpointFor('AAPL')).toBe('/stock/candle')
    expect(finnhubEndpointFor('MSFT')).toBe('/stock/candle')
  })

  it('routes FX-broker prefixes to the forex endpoint', () => {
    expect(finnhubEndpointFor('OANDA:EUR_USD')).toBe('/forex/candle')
    expect(finnhubEndpointFor('fxcm:EUR/USD')).toBe('/forex/candle')
  })

  it('routes any other prefixed symbol to the crypto endpoint', () => {
    expect(finnhubEndpointFor('BINANCE:BTCUSDT')).toBe('/crypto/candle')
    expect(finnhubEndpointFor('COINBASE:BTC-USD')).toBe('/crypto/candle')
  })
})

describe('mapFinnhubCandles', () => {
  it('zips the parallel arrays into candles (times already unix seconds)', () => {
    const candles = mapFinnhubCandles({
      s: 'ok',
      t: [1_700_000_000],
      o: [100],
      h: [110],
      l: [90],
      c: [105],
      v: [42]
    })
    expect(candles).toEqual([{ time: 1_700_000_000, open: 100, high: 110, low: 90, close: 105, volume: 42 }])
  })

  it('sorts ascending by time and tolerates undefined / no_data responses', () => {
    const candles = mapFinnhubCandles({
      s: 'ok',
      t: [2_000_000_000, 1_000_000_000],
      o: [2, 1],
      h: [2, 1],
      l: [2, 1],
      c: [2, 1],
      v: [1, 1]
    })
    expect(candles.map((c) => c.time)).toEqual([1_000_000_000, 2_000_000_000])
    expect(mapFinnhubCandles(undefined)).toEqual([])
    expect(mapFinnhubCandles({ s: 'no_data' })).toEqual([])
  })

  it('drops rows whose price array is misaligned or missing', () => {
    const candles = mapFinnhubCandles({
      s: 'ok',
      t: [1_700_000_000, 1_700_000_060],
      o: [100], // second row has no open
      h: [110, 111],
      l: [90, 91],
      c: [105, 106],
      v: [42, 43]
    })
    expect(candles).toHaveLength(1)
    expect(candles[0]?.time).toBe(1_700_000_000)
  })

  it('defaults a missing volume array to 0', () => {
    const [c] = mapFinnhubCandles({ s: 'ok', t: [1_700_000_000], o: [1], h: [1], l: [1], c: [1] })
    expect(c?.volume).toBe(0)
  })
})
