// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { classifyPollError, pollingSubscribe } from '~/connections/providers/lib/poll'

describe('classifyPollError', () => {
  it('treats 401/403 as fatal auth errors', () => {
    expect(classifyPollError({ status: 401 }).fatal).toBe(true)
    expect(classifyPollError({ statusCode: 403 }).fatal).toBe(true)
  })

  it('treats Alpha Vantage quota notes as fatal', () => {
    const note = 'Thank you for using Alpha Vantage! Our standard API rate limit is 25 requests per day.'
    expect(classifyPollError(new Error(note)).fatal).toBe(true)
  })

  it('treats invalid-key messages as fatal', () => {
    expect(classifyPollError(new Error('Alpha Vantage API key is invalid or rate-limited')).fatal).toBe(true)
  })

  it('treats transient network/5xx/429 errors as non-fatal (retry)', () => {
    expect(classifyPollError({ status: 429 }).fatal).toBe(false)
    expect(classifyPollError({ status: 503 }).fatal).toBe(false)
    expect(classifyPollError(new Error('network timeout')).fatal).toBe(false)
  })
})

describe('pollingSubscribe', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('delivers fetched values and re-arms at the base cadence on success', async () => {
    const onValue = vi.fn()
    let n = 0
    const stop = pollingSubscribe<number>({ fetchLast: async () => ++n, onValue, baseMs: 1000 })
    await vi.advanceTimersByTimeAsync(0) // first poll
    expect(onValue).toHaveBeenCalledWith(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(onValue).toHaveBeenCalledWith(2)
    stop()
  })

  it('stops and surfaces onError on a fatal error (no further polls)', async () => {
    const onValue = vi.fn()
    const onError = vi.fn()
    const fetchLast = vi.fn(async () => {
      throw { status: 401 }
    })
    pollingSubscribe<number>({ fetchLast, onValue, baseMs: 1000, onError })
    await vi.advanceTimersByTimeAsync(0)
    expect(onError).toHaveBeenCalledTimes(1)
    const calls = fetchLast.mock.calls.length
    // No re-arm after a fatal error.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fetchLast.mock.calls.length).toBe(calls)
    expect(onValue).not.toHaveBeenCalled()
  })

  it('backs off (does not surface) on transient errors and keeps retrying', async () => {
    const onError = vi.fn()
    const fetchLast = vi.fn(async () => {
      throw { status: 503 }
    })
    const stop = pollingSubscribe<number>({ fetchLast, onValue: () => {}, baseMs: 1000, onError })
    await vi.advanceTimersByTimeAsync(0)
    expect(onError).not.toHaveBeenCalled()
    // After the first failure, the next poll is delayed beyond baseMs (backoff).
    const after1 = fetchLast.mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchLast.mock.calls.length).toBe(after1) // not yet — backed off past 1s
    await vi.advanceTimersByTimeAsync(4000)
    expect(fetchLast.mock.calls.length).toBeGreaterThan(after1)
    stop()
  })
})
