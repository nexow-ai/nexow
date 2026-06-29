// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '~~/server/utils/rateLimit'

describe('hitRateLimit', () => {
  it('opens a fresh window on the first hit and counts down remaining', () => {
    const store = new Map<string, RateLimitState>()
    const r = hitRateLimit(store, 'k', 3, 1000, 0)
    expect(r.allowed).toBe(true)
    expect(r.remaining).toBe(2)
    expect(r.resetAt).toBe(1000)
    expect(r.retryAfter).toBe(0)
    expect(store.get('k')).toEqual({ count: 1, resetAt: 1000 })
  })

  it('allows up to the limit within a window, then blocks', () => {
    const store = new Map<string, RateLimitState>()
    expect(hitRateLimit(store, 'k', 3, 1000, 0).allowed).toBe(true) // 1
    expect(hitRateLimit(store, 'k', 3, 1000, 100).allowed).toBe(true) // 2
    expect(hitRateLimit(store, 'k', 3, 1000, 200).remaining).toBe(0) // 3 — last allowed
    const blocked = hitRateLimit(store, 'k', 3, 1000, 300) // 4 — over
    expect(blocked.allowed).toBe(false)
    expect(blocked.remaining).toBe(0)
    expect(blocked.retryAfter).toBe(1) // ceil((1000-300)/1000)
  })

  it('does not keep inflating the count once blocked', () => {
    const store = new Map<string, RateLimitState>()
    for (let i = 0; i < 5; i++) hitRateLimit(store, 'k', 2, 1000, 0)
    expect(store.get('k')!.count).toBe(2) // capped at the limit, not 5
  })

  it('resets after the window elapses', () => {
    const store = new Map<string, RateLimitState>()
    hitRateLimit(store, 'k', 1, 1000, 0)
    expect(hitRateLimit(store, 'k', 1, 1000, 500).allowed).toBe(false)
    const after = hitRateLimit(store, 'k', 1, 1000, 1000) // window boundary
    expect(after.allowed).toBe(true)
    expect(after.resetAt).toBe(2000) // brand new window
  })

  it('tracks distinct keys independently', () => {
    const store = new Map<string, RateLimitState>()
    hitRateLimit(store, 'a', 1, 1000, 0)
    const b = hitRateLimit(store, 'b', 1, 1000, 0)
    expect(b.allowed).toBe(true) // a's exhaustion doesn't affect b
    expect(hitRateLimit(store, 'a', 1, 1000, 0).allowed).toBe(false)
  })
})

describe('pruneRateLimit', () => {
  it('removes only windows that have elapsed', () => {
    const store = new Map<string, RateLimitState>([
      ['stale', { count: 5, resetAt: 500 }],
      ['live', { count: 1, resetAt: 2000 }]
    ])
    pruneRateLimit(store, 1000)
    expect(store.has('stale')).toBe(false)
    expect(store.has('live')).toBe(true)
  })
})
