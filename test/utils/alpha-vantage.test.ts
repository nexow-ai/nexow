// @vitest-environment node
//
// Alpha Vantage adapter behaviour, driven through the public provider methods
// with the global `$fetch` (the Nitro proxy hop) stubbed — per
// docs/provider-capabilities.md, the map* helpers stay private.
//
// The case that matters here: `outputsize=full` is a PREMIUM-only option on
// Alpha Vantage, and `history()`'s default limit of 300 asks for it. A free key
// therefore failed on the plainest possible call and drew an empty chart.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { alphaVantage, avIsPremiumNote } from '~/connections/providers/alpha-vantage'

const conn = { providerId: 'alpha_vantage', apiKey: 'k', meta: {} }

/** Two daily bars in Alpha Vantage's date-keyed shape. */
const DAILY_SERIES = {
  'Time Series (Daily)': {
    '2026-08-06': { '1. open': '10', '2. high': '12', '3. low': '9', '4. close': '11', '5. volume': '100' },
    '2026-08-07': { '1. open': '11', '2. high': '13', '3. low': '10', '4. close': '12', '5. volume': '200' }
  }
}

const PREMIUM_NOTE = {
  Information: 'Thank you for using Alpha Vantage! This is a premium endpoint and outputsize=full is available to premium keys.'
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('avIsPremiumNote', () => {
  it('separates the premium refusal from an ordinary rate-limit note', () => {
    expect(avIsPremiumNote('… is available to premium keys.')).toBe(true)
    expect(avIsPremiumNote('Our standard API rate limit is 25 requests per day.')).toBe(false)
  })
})

describe('alphaVantage.fetchHistory outputsize', () => {
  it('asks for compact when the limit fits in 100 bars', async () => {
    const mock = vi.fn(async () => DAILY_SERIES)
    vi.stubGlobal('$fetch', mock)

    await alphaVantage.fetchHistory({ symbol: 'IBM', interval: '1d', limit: 50 }, conn)

    expect(mock).toHaveBeenCalledTimes(1)
    const [, opts] = mock.mock.calls[0] as unknown as [string, { body: { params: Record<string, unknown> } }]
    expect(opts.body.params.outputsize).toBe('compact')
  })

  it('falls back to compact when a free key refuses full, instead of an empty chart', async () => {
    const mock = vi.fn(async (_url: string, opts?: { body?: { params?: Record<string, unknown> } }) =>
      opts?.body?.params?.outputsize === 'full' ? PREMIUM_NOTE : DAILY_SERIES
    )
    vi.stubGlobal('$fetch', mock)

    // The default limit (300) is what makes this the plainest possible call.
    const candles = await alphaVantage.fetchHistory({ symbol: 'IBM', interval: '1d' }, conn)

    expect(candles).toHaveLength(2)
    expect(candles[0]!.close).toBe(11)
    // It tried full first, then retried compact rather than throwing.
    const sizes = mock.mock.calls.map(
      (c) => (c as unknown as [string, { body: { params: Record<string, unknown> } }])[1].body.params.outputsize
    )
    expect(sizes).toEqual(['full', 'compact'])
  })

  it('still surfaces a non-premium failure (e.g. rate limit) rather than masking it', async () => {
    const mock = vi.fn(async () => ({ Note: 'Our standard API rate limit is 25 requests per day.' }))
    vi.stubGlobal('$fetch', mock)

    await expect(alphaVantage.fetchHistory({ symbol: 'IBM', interval: '1d' }, conn)).rejects.toThrow(/rate limit/)
    // No pointless retry — the second call would fail the same way.
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it('keeps full when the key actually has it', async () => {
    const mock = vi.fn(async () => DAILY_SERIES)
    vi.stubGlobal('$fetch', mock)

    await alphaVantage.fetchHistory({ symbol: 'IBM', interval: '1d', limit: 300 }, conn)

    expect(mock).toHaveBeenCalledTimes(1)
    const [, opts] = mock.mock.calls[0] as unknown as [string, { body: { params: Record<string, unknown> } }]
    expect(opts.body.params.outputsize).toBe('full')
  })
})
