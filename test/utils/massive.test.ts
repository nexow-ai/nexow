// @vitest-environment node
//
// Pure-logic tests for the browser-safe Massive (ex Polygon.io) mappers in
// app/connections/providers/massive.ts: the interval -> { multiplier, timespan }
// plan, poll cadence, and the aggregate -> Candle mapping. No Nuxt environment
// needed — the `~` alias resolves via vitest.config.ts. Anything that needs the
// network / a key lives in the proxy and is not exercised here.

import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  isMassiveFuturesSymbol,
  mapMassiveBars,
  mapMassiveFuturesBars,
  massive,
  massivePlanFor,
  massivePollMs
} from '~/connections/providers/massive'

describe('massivePlanFor', () => {
  it('maps intraday intervals to minute/hour multipliers', () => {
    expect(massivePlanFor('1m')).toMatchObject({ multiplier: 1, timespan: 'minute' })
    expect(massivePlanFor('5m')).toMatchObject({ multiplier: 5, timespan: 'minute' })
    expect(massivePlanFor('30m')).toMatchObject({ multiplier: 30, timespan: 'minute' })
    expect(massivePlanFor('1h')).toMatchObject({ multiplier: 1, timespan: 'hour' })
    expect(massivePlanFor('4h')).toMatchObject({ multiplier: 4, timespan: 'hour' })
  })

  it('maps day/week/month to multiplier 1 with the right timespan', () => {
    expect(massivePlanFor('1d')).toMatchObject({ multiplier: 1, timespan: 'day' })
    expect(massivePlanFor('1w')).toMatchObject({ multiplier: 1, timespan: 'week' })
    expect(massivePlanFor('1M')).toMatchObject({ multiplier: 1, timespan: 'month' })
  })

  it('falls back to 1d for unmapped or missing input', () => {
    expect(massivePlanFor('3h')).toMatchObject({ multiplier: 1, timespan: 'day' })
    expect(massivePlanFor(undefined)).toMatchObject({ multiplier: 1, timespan: 'day' })
  })
})

describe('massivePollMs', () => {
  it('polls intraday faster than daily and coarser', () => {
    expect(massivePollMs('1m')).toBe(15_000)
    expect(massivePollMs('1h')).toBe(15_000)
    expect(massivePollMs('1d')).toBe(60_000)
    expect(massivePollMs('1w')).toBe(60_000)
  })
})

describe('mapMassiveBars', () => {
  it('maps epoch-ms timestamps to unix seconds and reads OHLCV', () => {
    const candles = mapMassiveBars([
      { t: 1_700_000_000_000, o: 100, h: 110, l: 90, c: 105, v: 42 }
    ])
    expect(candles).toEqual([{ time: 1_700_000_000, open: 100, high: 110, low: 90, close: 105, volume: 42 }])
  })

  it('sorts ascending by time (Massive returns sort=desc) and tolerates undefined', () => {
    const candles = mapMassiveBars([
      { t: 2_000_000_000_000, o: 2, h: 2, l: 2, c: 2, v: 1 },
      { t: 1_000_000_000_000, o: 1, h: 1, l: 1, c: 1, v: 1 }
    ])
    expect(candles.map((c) => c.time)).toEqual([1_000_000_000, 2_000_000_000])
    expect(mapMassiveBars(undefined)).toEqual([])
  })

  it('drops rows with a missing timestamp or non-finite price', () => {
    const candles = mapMassiveBars([
      { t: 1_700_000_000_000, o: 100, h: 110, l: 90, c: 105, v: 42 },
      { o: 1, h: 2, l: 0, c: 1, v: 1 }, // no timestamp
      { t: 1_700_000_100_000, o: undefined, h: 2, l: 0, c: 1, v: 1 } // no open
    ])
    expect(candles).toHaveLength(1)
  })

  it('defaults a missing volume to 0', () => {
    const [c] = mapMassiveBars([{ t: 1_700_000_000_000, o: 1, h: 1, l: 1, c: 1 }])
    expect(c?.volume).toBe(0)
  })
})

describe('isMassiveFuturesSymbol', () => {
  it('detects the explicit F: prefix and plain CME contract codes', () => {
    expect(isMassiveFuturesSymbol('F:GCJ5')).toBe(true)
    expect(isMassiveFuturesSymbol('GCJ5')).toBe(true)
    expect(isMassiveFuturesSymbol('ESZ25')).toBe(true)
    expect(isMassiveFuturesSymbol('clf6')).toBe(true)
  })

  it('leaves stocks, prefixed assets and empty symbols alone', () => {
    expect(isMassiveFuturesSymbol('AAPL')).toBe(false)
    expect(isMassiveFuturesSymbol('X:BTCUSD')).toBe(false)
    expect(isMassiveFuturesSymbol('C:EURUSD')).toBe(false)
    expect(isMassiveFuturesSymbol('I:SPX')).toBe(false)
    expect(isMassiveFuturesSymbol('O:AAPL250620C00190000')).toBe(false)
    expect(isMassiveFuturesSymbol('')).toBe(false)
  })
})

describe('mapMassiveFuturesBars', () => {
  it('maps nanosecond window_start to unix seconds and reads named OHLCV', () => {
    const candles = mapMassiveFuturesBars([
      { window_start: 1_700_000_000_000_000_000, open: 10, high: 12, low: 9, close: 11, volume: 42 }
    ])
    expect(candles).toEqual([{ time: 1_700_000_000, open: 10, high: 12, low: 9, close: 11, volume: 42 }])
  })

  it('sorts ascending and drops rows without a timestamp or price', () => {
    const candles = mapMassiveFuturesBars([
      { window_start: 2e18, open: 2, high: 2, low: 2, close: 2, volume: 1 },
      { window_start: 1e18, open: 1, high: 1, low: 1, close: 1, volume: 1 },
      { open: 3, high: 3, low: 3, close: 3, volume: 1 } // no timestamp
    ])
    expect(candles.map((c) => c.time)).toEqual([1e9, 2e9])
    expect(mapMassiveFuturesBars(undefined)).toEqual([])
  })
})

// The futures/economy capabilities, driven through the public provider methods
// with $fetch stubbed (proxy branch — see the options-chain block below).
describe('massive futures candles routing', () => {
  const conn = { providerId: 'massive', apiKey: 'k', meta: {} }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('routes a futures symbol to /futures/v1/aggs with a session resolution and ns window', async () => {
    const mock = vi.fn(async (_url: string, _opts?: any) => ({
      status: 'OK',
      results: [{ window_start: 1_700_000_000_000_000_000, open: 10, high: 12, low: 9, close: 11, volume: 5 }]
    }))
    vi.stubGlobal('$fetch', mock)

    const candles = await massive.fetchHistory({ symbol: 'F:GCJ5', interval: '1d', limit: 10 }, conn)
    expect(candles).toEqual([{ time: 1_700_000_000, open: 10, high: 12, low: 9, close: 11, volume: 5 }])

    const [url, opts] = mock.mock.calls[0] as [string, { body: { path: string; params: Record<string, unknown> } }]
    expect(url).toBe('/api/connections/massive')
    expect(opts.body.path).toBe('/futures/v1/aggs/GCJ5')
    expect(opts.body.params.resolution).toBe('1session')
    expect(opts.body.params.sort).toBe('window_start.desc')
    // Nanosecond lower bound built by string concat (ms * 1e6 overflows floats).
    expect(String(opts.body.params['window_start.gte'])).toMatch(/^\d+000000$/)
  })

  it('keeps non-futures symbols on the /v2/aggs family', async () => {
    const mock = vi.fn(async (_url: string, _opts?: any) => ({ status: 'OK', results: [] }))
    vi.stubGlobal('$fetch', mock)
    await massive.fetchHistory({ symbol: 'AAPL', interval: '1d', limit: 10 }, conn)
    const [, opts] = mock.mock.calls[0] as [string, { body: { path: string } }]
    expect(opts.body.path).toMatch(/^\/v2\/aggs\/ticker\/AAPL\/range\/1\/day\//)
  })
})

describe('massive.fetchEconomic', () => {
  const conn = { providerId: 'massive', apiKey: 'k', meta: {} }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps a dataset to its /fed path and normalizes rows to { date, values }', async () => {
    const mock = vi.fn(async (_url: string, _opts?: any) => ({
      status: 'OK',
      results: [
        { date: '2026-07-01', yield_10_year: 4.2, yield_2_year: 3.9, note: 'text ignored', missing: null },
        { yield_10_year: 4.1 } // no date -> dropped
      ]
    }))
    vi.stubGlobal('$fetch', mock)

    const rows = await massive.fetchEconomic!(
      { dataset: 'treasury_yields', dateGte: '2026-01-01', sort: 'desc', limit: 10 },
      conn
    )
    expect(rows).toEqual([{ date: '2026-07-01', values: { yield_10_year: 4.2, yield_2_year: 3.9 } }])

    const [, opts] = mock.mock.calls[0] as [string, { body: { path: string; params: Record<string, unknown> } }]
    expect(opts.body.path).toBe('/fed/v1/treasury-yields')
    expect(opts.body.params).toMatchObject({ 'date.gte': '2026-01-01', sort: 'date.desc', limit: 10 })
  })

  it('rejects an unknown dataset with the valid list, without calling upstream', async () => {
    const mock = vi.fn()
    vi.stubGlobal('$fetch', mock)
    await expect(massive.fetchEconomic!({ dataset: 'gdp' }, conn)).rejects.toThrow(/treasury_yields/)
    expect(mock).not.toHaveBeenCalled()
    await expect(massive.fetchEconomic!({ dataset: 'inflation' }, null)).rejects.toThrow(/Connect Massive/)
  })
})

describe('massive rate gate', () => {
  const conn = { providerId: 'massive', apiKey: 'k', meta: {} }

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('retries a 429 with backoff and succeeds on the second attempt', async () => {
    vi.useFakeTimers()
    const mock = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 429, data: { statusMessage: 'too many' } })
      .mockResolvedValueOnce({ status: 'OK', results: [] })
    vi.stubGlobal('$fetch', mock)

    const promise = massive.restGet!({ path: '/v2/reference/news' }, conn)
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(promise).resolves.toEqual({ status: 'OK', results: [] })
    expect(mock).toHaveBeenCalledTimes(2)
  })

  it('gives up after the retry budget and surfaces the venue error', async () => {
    vi.useFakeTimers()
    const mock = vi.fn().mockRejectedValue({ statusCode: 429, statusMessage: 'quota' })
    vi.stubGlobal('$fetch', mock)

    const promise = massive.restGet!({ path: '/v2/reference/news' }, conn)
    // Swallow the eventual rejection race with the timer advance.
    promise.catch(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(promise).rejects.toMatchObject({ statusCode: 429 })
    expect(mock).toHaveBeenCalledTimes(3) // initial + 2 retries
  })

  it('caps concurrent requests at the gate size', async () => {
    let active = 0
    let peak = 0
    const resolvers: (() => void)[] = []
    const mock = vi.fn(() => {
      active++
      peak = Math.max(peak, active)
      return new Promise((resolve) => {
        resolvers.push(() => {
          active--
          resolve({ status: 'OK', results: [] })
        })
      })
    })
    vi.stubGlobal('$fetch', mock)

    const calls = Array.from({ length: 10 }, () => massive.restGet!({ path: '/v2/reference/news' }, conn))
    // Drain: release whichever requests are in flight until all 10 resolve.
    while (resolvers.length || mock.mock.calls.length < 10) {
      await Promise.resolve()
      resolvers.shift()?.()
      await Promise.resolve()
    }
    await Promise.all(calls)
    expect(peak).toBeLessThanOrEqual(4)
    expect(mock).toHaveBeenCalledTimes(10)
  })
})

describe('massive.restGet', () => {
  const conn = { providerId: 'massive', apiKey: 'k', meta: {} }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('forwards an arbitrary read path + params through the proxy and returns raw JSON', async () => {
    const raw = { status: 'OK', results: [{ title: 'AAPL beats' }], next_url: 'https://…' }
    const mock = vi.fn(async (_url: string, _opts?: any) => raw)
    vi.stubGlobal('$fetch', mock)

    const res = await massive.restGet!(
      { path: '/v2/reference/news', params: { ticker: 'AAPL', limit: 5, expired: false } },
      conn
    )
    expect(res).toBe(raw)

    const [url, opts] = mock.mock.calls[0] as [string, { body: { path: string; params: Record<string, unknown> } }]
    expect(url).toBe('/api/connections/massive')
    expect(opts.body.path).toBe('/v2/reference/news')
    // Booleans ride as strings; strings/numbers pass through untouched.
    expect(opts.body.params).toEqual({ ticker: 'AAPL', limit: 5, expired: 'false' })
  })

  it('rejects relative/traversal paths client-side and surfaces body errors', async () => {
    const mock = vi.fn(async (_url: string, _opts?: any) => ({ status: 'ERROR', error: 'not entitled' }))
    vi.stubGlobal('$fetch', mock)

    await expect(massive.restGet!({ path: 'v2/reference/news' }, conn)).rejects.toThrow(/absolute REST path/)
    await expect(massive.restGet!({ path: '/v2/../secrets' }, conn)).rejects.toThrow(/absolute REST path/)
    expect(mock).not.toHaveBeenCalled()

    await expect(massive.restGet!({ path: '/v2/reference/news' }, conn)).rejects.toThrow(/not entitled/)
    await expect(massive.restGet!({ path: '/v2/reference/news' }, null)).rejects.toThrow(/Connect Massive/)
  })
})

// The options-chain capability, driven through the public provider method with
// $fetch stubbed (per docs/provider-capabilities.md — the mapper stays private).
// In this node environment import.meta.client is false, so the call always takes
// the proxy branch; the stub sees the POST body sent to /api/connections/massive.
describe('massive.fetchOptionsChain', () => {
  const conn = { providerId: 'massive', apiKey: 'k', meta: {} }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubFetch(response: unknown) {
    const mock = vi.fn(async (_url: string, _opts?: any) => response)
    vi.stubGlobal('$fetch', mock)
    return mock
  }

  it('lists contracts via the proxy with server-side filters, mapping the venue shape', async () => {
    const mock = stubFetch({
      status: 'OK',
      results: [
        {
          ticker: 'O:AAPL260821C00230000',
          underlying_ticker: 'AAPL',
          contract_type: 'call',
          strike_price: 230,
          expiration_date: '2026-08-21',
          shares_per_contract: 100,
          exercise_style: 'american'
        }
      ]
    })

    const contracts = await massive.fetchOptionsChain!(
      { underlying: 'aapl', type: 'call', expirationGte: '2026-08-01', strikeLte: 250, limit: 50 },
      conn
    )

    expect(contracts).toEqual([
      {
        symbol: 'O:AAPL260821C00230000',
        underlying: 'AAPL',
        type: 'call',
        strike: 230,
        expiration: '2026-08-21',
        sharesPerContract: 100,
        exerciseStyle: 'american'
      }
    ])
    const [url, opts] = mock.mock.calls[0] as [string, { body: { path: string; params: Record<string, unknown> } }]
    expect(url).toBe('/api/connections/massive')
    expect(opts.body.path).toBe('/v3/reference/options/contracts')
    expect(opts.body.params).toMatchObject({
      underlying_ticker: 'AAPL',
      contract_type: 'call',
      'expiration_date.gte': '2026-08-01',
      'strike_price.lte': 250,
      limit: 50
    })
    // A dated filter already scopes the listing — no expired flag on top.
    expect(opts.body.params.expired).toBeUndefined()
  })

  it('defaults to non-expired contracts and clamps limit to the venue maximum', async () => {
    const mock = stubFetch({ status: 'OK', results: [] })
    await massive.fetchOptionsChain!({ underlying: 'AAPL', limit: 99999 }, conn)
    const [, opts] = mock.mock.calls[0] as [string, { body: { params: Record<string, unknown> } }]
    expect(opts.body.params.expired).toBe('false')
    expect(opts.body.params.limit).toBe(1000)
  })

  it('drops malformed rows (missing ticker/strike/expiry or unknown type)', async () => {
    stubFetch({
      status: 'OK',
      results: [
        { ticker: 'O:AAPL260821P00230000', underlying_ticker: 'AAPL', contract_type: 'put', strike_price: 230, expiration_date: '2026-08-21' },
        { underlying_ticker: 'AAPL', contract_type: 'call', strike_price: 1, expiration_date: '2026-08-21' }, // no ticker
        { ticker: 'O:X', underlying_ticker: 'AAPL', contract_type: 'other', strike_price: 1, expiration_date: '2026-08-21' } // unknown type
      ]
    })
    const contracts = await massive.fetchOptionsChain!({ underlying: 'AAPL' }, conn)
    expect(contracts).toHaveLength(1)
    expect(contracts[0]).toMatchObject({ symbol: 'O:AAPL260821P00230000', type: 'put' })
  })

  it('requires a connection and an underlying, and surfaces HTTP-200 body errors', async () => {
    await expect(massive.fetchOptionsChain!({ underlying: 'AAPL' }, null)).rejects.toThrow(/Connect Massive/)

    stubFetch({ status: 'OK', results: [] })
    await expect(massive.fetchOptionsChain!({ underlying: '  ' }, conn)).rejects.toThrow(/underlying/)

    stubFetch({ status: 'NOT_AUTHORIZED', message: 'plan does not include options' })
    await expect(massive.fetchOptionsChain!({ underlying: 'AAPL' }, conn)).rejects.toThrow(/plan does not include options/)
  })
})
