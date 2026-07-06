// @vitest-environment node
//
// Unit tests for the connector-proxy public-read cache
// (server/utils/proxyCache.ts): in-flight coalescing, short-TTL caching keyed by a
// credential-free key, and never caching errors. Clock is injected so the TTL is
// deterministic without timers.

import { describe, it, expect, beforeEach } from 'vitest'
import { cachedProxyFetch, resetProxyCache, PUBLIC_READ_TTL_MS } from '~~/server/utils/proxyCache'

beforeEach(() => resetProxyCache())

describe('cachedProxyFetch', () => {
  it('coalesces concurrent identical requests into one upstream call', async () => {
    let calls = 0
    const deferred: Array<(v: { ok: boolean }) => void> = []
    const fetch = (): Promise<{ ok: boolean }> => {
      calls++
      return new Promise((res) => deferred.push(res))
    }
    const p1 = cachedProxyFetch({ key: 'k', ttlMs: 1000, fetch, now: () => 0 })
    const p2 = cachedProxyFetch({ key: 'k', ttlMs: 1000, fetch, now: () => 0 })
    expect(calls).toBe(1)

    deferred[0]!({ ok: true })
    expect(await p1).toEqual({ ok: true })
    expect(await p2).toEqual({ ok: true })
  })

  it('serves from cache within the TTL, then refetches after it expires', async () => {
    let calls = 0
    let t = 0
    const fetch = async () => ({ n: ++calls })
    const call = () => cachedProxyFetch({ key: 'k', ttlMs: 1000, fetch, now: () => t })

    expect(await call()).toEqual({ n: 1 })
    t = 500
    expect(await call()).toEqual({ n: 1 }) // still fresh → cached
    expect(calls).toBe(1)
    t = 1500
    expect(await call()).toEqual({ n: 2 }) // expired → refetch
    expect(calls).toBe(2)
  })

  it('keeps distinct keys separate', async () => {
    let calls = 0
    const fetch = async () => ++calls
    await cachedProxyFetch({ key: 'a', ttlMs: 1000, fetch, now: () => 0 })
    await cachedProxyFetch({ key: 'b', ttlMs: 1000, fetch, now: () => 0 })
    expect(calls).toBe(2)
  })

  it('never caches errors (a later identical call retries)', async () => {
    let calls = 0
    const fetch = async (): Promise<number> => {
      calls++
      throw new Error('boom')
    }
    await expect(cachedProxyFetch({ key: 'k', ttlMs: 1000, fetch, now: () => 0 })).rejects.toThrow('boom')
    await expect(cachedProxyFetch({ key: 'k', ttlMs: 1000, fetch, now: () => 0 })).rejects.toThrow('boom')
    expect(calls).toBe(2)
  })

  it('rejects every coalesced caller when the shared fetch fails', async () => {
    let calls = 0
    const deferred: Array<(e: unknown) => void> = []
    const fetch = (): Promise<number> => {
      calls++
      return new Promise((_res, rej) => deferred.push(rej))
    }
    const p1 = cachedProxyFetch({ key: 'k', ttlMs: 1000, fetch, now: () => 0 })
    const p2 = cachedProxyFetch({ key: 'k', ttlMs: 1000, fetch, now: () => 0 })
    expect(calls).toBe(1)

    deferred[0]!(new Error('down'))
    await expect(p1).rejects.toThrow('down')
    await expect(p2).rejects.toThrow('down')
  })

  it('exposes a positive default TTL', () => {
    expect(PUBLIC_READ_TTL_MS).toBeGreaterThan(0)
  })
})
