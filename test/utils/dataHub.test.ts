// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Candle, DataParams } from '~/connections/contract'
import {
  hubHistory,
  hubSubscribe,
  hubLock,
  hubUnlock,
  resetDataHub,
  dataHubStreamCount,
  dataHubStats,
  type HubProvider
} from '~/connections/dataHub'

const PARAMS: DataParams = { symbol: 'BTCUSDT', interval: '1h' }
const CANDLE: Candle = { time: 1, open: 1, high: 2, low: 0, close: 1.5 }

/** A fake streaming provider: records each upstream subscribe and lets a test push
 *  ticks / a terminal error into the most recently opened stream. */
function makeStreamProvider(id = 'binance') {
  const opens: { params: DataParams }[] = []
  const unsubs: ReturnType<typeof vi.fn>[] = []
  let emit: ((c: Candle) => void) | null = null
  let fail: ((m: string) => void) | null = null
  const provider: HubProvider = {
    id,
    fetchHistory: async () => [],
    subscribe: (params, _conn, cb, onError) => {
      opens.push({ params })
      emit = cb
      fail = onError ?? null
      const unsub = vi.fn()
      unsubs.push(unsub)
      return unsub
    }
  }
  return {
    provider,
    opens,
    unsubs,
    tick: (c: Candle) => emit?.(c),
    error: (m: string) => fail?.(m)
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  resetDataHub()
  delete (globalThis as { document?: unknown }).document
  vi.useRealTimers()
})

describe('hubSubscribe — multiplexing', () => {
  it('opens one upstream for many subscribers on the same key and fans out ticks', () => {
    const s = makeStreamProvider()
    const cb1 = vi.fn()
    const cb2 = vi.fn()
    const u1 = hubSubscribe(s.provider, PARAMS, null, cb1)
    const u2 = hubSubscribe(s.provider, PARAMS, null, cb2)

    expect(s.opens.length).toBe(1)
    expect(dataHubStreamCount()).toBe(1)

    s.tick(CANDLE)
    expect(cb1).toHaveBeenCalledWith(CANDLE)
    expect(cb2).toHaveBeenCalledWith(CANDLE)

    // Ref-counted teardown: the upstream survives until the LAST subscriber leaves.
    u1()
    expect(s.unsubs[0]).not.toHaveBeenCalled()
    u2()
    expect(s.unsubs[0]).toHaveBeenCalledTimes(1)
    expect(dataHubStreamCount()).toBe(0)
  })

  it('replays the last candle to a late joiner', () => {
    const s = makeStreamProvider()
    hubSubscribe(s.provider, PARAMS, null, vi.fn())
    s.tick(CANDLE)

    const late = vi.fn()
    hubSubscribe(s.provider, PARAMS, null, late)
    expect(late).toHaveBeenCalledWith(CANDLE)
    // Still only one upstream.
    expect(s.opens.length).toBe(1)
  })

  it('keeps distinct (symbol/interval) streams separate', () => {
    const s = makeStreamProvider()
    hubSubscribe(s.provider, { symbol: 'BTCUSDT', interval: '1h' }, null, vi.fn())
    hubSubscribe(s.provider, { symbol: 'ETHUSDT', interval: '1h' }, null, vi.fn())
    hubSubscribe(s.provider, { symbol: 'BTCUSDT', interval: '5m' }, null, vi.fn())
    expect(s.opens.length).toBe(3)
    expect(dataHubStreamCount()).toBe(3)
  })

  it('separates the same feed on different connections/accounts', () => {
    const s = makeStreamProvider()
    hubSubscribe(s.provider, { ...PARAMS, connectionId: 'a' }, null, vi.fn())
    hubSubscribe(s.provider, { ...PARAMS, connectionId: 'b' }, null, vi.fn())
    expect(s.opens.length).toBe(2)
  })

  it('drops the stream on a terminal upstream error and re-opens on a later subscribe', () => {
    const s = makeStreamProvider()
    const onError = vi.fn()
    hubSubscribe(s.provider, PARAMS, null, vi.fn(), onError)
    expect(dataHubStreamCount()).toBe(1)

    s.error('auth failed')
    expect(onError).toHaveBeenCalledWith('auth failed')
    expect(dataHubStreamCount()).toBe(0)

    // A fresh subscribe after a terminal error opens a new upstream (retry).
    hubSubscribe(s.provider, PARAMS, null, vi.fn())
    expect(s.opens.length).toBe(2)
    expect(dataHubStreamCount()).toBe(1)
  })

  it('unsubscribe after a terminal error is a safe no-op', () => {
    const s = makeStreamProvider()
    const unsub = hubSubscribe(s.provider, PARAMS, null, vi.fn())
    s.error('boom')
    expect(() => unsub()).not.toThrow()
  })
})

describe('hubHistory — coalescing + TTL cache', () => {
  it('coalesces concurrent identical fetches into one upstream call', async () => {
    let calls = 0
    const deferred: ((v: Candle[]) => void)[] = []
    const provider: HubProvider = {
      id: 'binance',
      subscribe: () => () => {},
      fetchHistory: () => {
        calls++
        return new Promise<Candle[]>((res) => deferred.push(res))
      }
    }
    const p1 = hubHistory(provider, PARAMS, null)
    const p2 = hubHistory(provider, PARAMS, null)
    expect(calls).toBe(1)

    deferred[0]!([CANDLE])
    await expect(p1).resolves.toEqual([CANDLE])
    await expect(p2).resolves.toEqual([CANDLE])
    expect(dataHubStats().historyCoalesced).toBe(1)
    expect(dataHubStats().historyMisses).toBe(1)
  })

  it('serves from the TTL cache within the window, then refetches after it expires', async () => {
    let calls = 0
    const provider: HubProvider = {
      id: 'binance',
      subscribe: () => () => {},
      fetchHistory: async () => {
        calls++
        return [CANDLE]
      }
    }
    await hubHistory(provider, PARAMS, null)
    expect(calls).toBe(1)
    expect(dataHubStats().historyMisses).toBe(1)
    expect(dataHubStats().historyHits).toBe(0)

    // Within the 5s TTL: served from cache, no new fetch.
    await hubHistory(provider, PARAMS, null)
    expect(calls).toBe(1)
    expect(dataHubStats().historyHits).toBe(1)

    // Past the TTL: refetch.
    await vi.advanceTimersByTimeAsync(6_000)
    await hubHistory(provider, PARAMS, null)
    expect(calls).toBe(2)
  })

  it('keys the cache by limit (different candle counts do not share)', async () => {
    let calls = 0
    const provider: HubProvider = {
      id: 'binance',
      subscribe: () => () => {},
      fetchHistory: async () => {
        calls++
        return [CANDLE]
      }
    }
    await hubHistory(provider, { ...PARAMS, limit: 100 }, null)
    await hubHistory(provider, { ...PARAMS, limit: 500 }, null)
    expect(calls).toBe(2)
  })

  it('does not cache errors', async () => {
    let calls = 0
    const provider: HubProvider = {
      id: 'binance',
      subscribe: () => () => {},
      fetchHistory: async () => {
        calls++
        throw new Error('boom')
      }
    }
    await expect(hubHistory(provider, PARAMS, null)).rejects.toThrow('boom')
    await expect(hubHistory(provider, PARAMS, null)).rejects.toThrow('boom')
    expect(calls).toBe(2)
  })
})

describe('visibility pause', () => {
  function installFakeDocument() {
    let handler: (() => void) | null = null
    const doc = {
      hidden: false,
      addEventListener: (type: string, h: () => void) => {
        if (type === 'visibilitychange') handler = h
      },
      removeEventListener: (type: string, h: () => void) => {
        if (type === 'visibilitychange' && handler === h) handler = null
      },
      fire: () => handler?.()
    }
    ;(globalThis as { document?: unknown }).document = doc
    return doc
  }

  it('tears upstreams down when the tab is backgrounded past the grace window and re-opens on return', async () => {
    const doc = installFakeDocument()
    const s = makeStreamProvider()
    hubSubscribe(s.provider, PARAMS, null, vi.fn())
    expect(s.opens.length).toBe(1)

    // Hidden, but within the grace window: still live.
    doc.hidden = true
    doc.fire()
    await vi.advanceTimersByTimeAsync(29_000)
    expect(s.unsubs[0]).not.toHaveBeenCalled()

    // Past the grace window: upstream torn down (subscriber kept).
    await vi.advanceTimersByTimeAsync(2_000)
    expect(s.unsubs[0]).toHaveBeenCalledTimes(1)
    expect(dataHubStreamCount()).toBe(1)

    // Back to visible: the upstream re-opens.
    doc.hidden = false
    doc.fire()
    expect(s.opens.length).toBe(2)
  })

  it('a quick hide/show within the grace window does not tear the upstream down', async () => {
    const doc = installFakeDocument()
    const s = makeStreamProvider()
    hubSubscribe(s.provider, PARAMS, null, vi.fn())

    doc.hidden = true
    doc.fire()
    await vi.advanceTimersByTimeAsync(5_000)
    doc.hidden = false
    doc.fire()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(s.unsubs[0]).not.toHaveBeenCalled()
    expect(s.opens.length).toBe(1)
  })
})

// ---------------------------------------------------------------------------------
// App Lock: a locked app must not keep talking to venues on the user's behalf.
//
// The hub is the one place that keeps upstreams alive independently of any widget —
// ref-counted by stream key, with the resolved ProviderConnection captured in the
// entry — so locking the glass would otherwise leave authenticated sockets streaming
// behind it. Modelled on the hidden-tab pause rather than a teardown: entries and
// subscribers survive, so unlocking resumes without widgets having to remount.
// ---------------------------------------------------------------------------------

describe('hubLock / hubUnlock', () => {
  it('closes live upstreams but keeps the subscriptions', () => {
    const s = makeStreamProvider()
    const cb = vi.fn()
    hubSubscribe(s.provider, PARAMS, null, cb)
    expect(s.opens.length).toBe(1)

    hubLock()
    expect(s.unsubs[0]).toHaveBeenCalled()
    // The entry survives — a teardown would strand the widget's unsub handle.
    expect(dataHubStreamCount()).toBe(1)

    hubUnlock()
    expect(s.opens.length).toBe(2)
  })

  it('does not replay a pre-lock candle to someone who joins after unlock', () => {
    const s = makeStreamProvider()
    hubSubscribe(s.provider, PARAMS, null, vi.fn())
    s.tick(CANDLE)

    hubLock()
    hubUnlock()

    // Late joiners are normally replayed the last candle so they aren't blank until
    // the next tick. That candle predates the lock, so replaying it would show venue
    // data captured before the glass went up.
    const late = vi.fn()
    hubSubscribe(s.provider, PARAMS, null, late)
    expect(late).not.toHaveBeenCalled()
  })

  it('refuses a NEW subscribe an upstream while locked, and opens it on unlock', () => {
    const s = makeStreamProvider()
    hubLock()
    hubSubscribe(s.provider, PARAMS, null, vi.fn())

    // The subscription is recorded, but nothing reaches the venue.
    expect(dataHubStreamCount()).toBe(1)
    expect(s.opens.length).toBe(0)

    hubUnlock()
    expect(s.opens.length).toBe(1)
  })

  it('refuses history — including the keyless case — while locked', async () => {
    const provider: HubProvider = {
      id: 'binance',
      fetchHistory: vi.fn(async () => [CANDLE]),
      subscribe: () => vi.fn()
    }
    hubLock()
    await expect(hubHistory(provider, PARAMS, null)).rejects.toThrow(/locked/i)
    expect(provider.fetchHistory).not.toHaveBeenCalled()

    hubUnlock()
    await expect(hubHistory(provider, PARAMS, null)).resolves.toEqual([CANDLE])
  })

  it('drops the TTL history cache, which needs no upstream to be readable', async () => {
    const provider: HubProvider = {
      id: 'binance',
      fetchHistory: vi.fn(async () => [CANDLE]),
      subscribe: () => vi.fn()
    }
    await hubHistory(provider, PARAMS, null)
    expect(provider.fetchHistory).toHaveBeenCalledTimes(1)
    // Proof it WAS cached: a second call inside the TTL doesn't re-fetch.
    await hubHistory(provider, PARAMS, null)
    expect(provider.fetchHistory).toHaveBeenCalledTimes(1)

    hubLock()
    hubUnlock()
    await hubHistory(provider, PARAMS, null)
    expect(provider.fetchHistory).toHaveBeenCalledTimes(2)
  })

  it('does not fight the hidden-tab pause', async () => {
    let handler: (() => void) | null = null
    const doc = {
      hidden: false,
      addEventListener: (type: string, h: () => void) => {
        if (type === 'visibilitychange') handler = h
      },
      removeEventListener: () => {},
      fire: () => handler?.()
    }
    ;(globalThis as { document?: unknown }).document = doc

    const s = makeStreamProvider()
    hubSubscribe(s.provider, PARAMS, null, vi.fn())
    expect(s.opens.length).toBe(1)

    // Background the tab past the grace window, THEN lock.
    doc.hidden = true
    doc.fire()
    await vi.advanceTimersByTimeAsync(31_000)
    expect(s.unsubs[0]).toHaveBeenCalledTimes(1)

    hubLock()
    // Unlocking while the tab is still hidden must not re-open sockets the
    // background pause is meant to keep closed.
    hubUnlock()
    expect(s.opens.length).toBe(1)

    // Coming back to a visible, unlocked tab does re-open.
    doc.hidden = false
    doc.fire()
    expect(s.opens.length).toBe(2)
  })
})
