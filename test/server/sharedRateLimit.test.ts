// @vitest-environment node
//
// The cluster-wide limiter. What matters here is not the arithmetic — Postgres owns
// that — but the seams around it:
//
//   * the RPC's answer is passed through faithfully, including retryAfter;
//   * an unreachable store falls back to the in-process limiter rather than either
//     locking everyone out or removing the ceiling entirely;
//   * the fallback is keyed the same way, so an outage in the middle of a window
//     doesn't hand the caller a fresh budget under a different name;
//   * the sweep runs when a window OPENS (the only time the table can grow) and not
//     on every hit.

import { describe, it, expect, vi } from 'vitest'
import { hitSharedRateLimit, RATE_BUCKET, rateBucketKey } from '~~/server/utils/sharedRateLimit'
import type { RateLimitState } from '~~/server/utils/rateLimit'

type Row = { allowed: boolean; remaining: number; reset_at: string }

function client(handler: (fn: string, args?: Record<string, unknown>) => unknown) {
  const calls: Array<{ fn: string; args?: Record<string, unknown> }> = []
  const supabase = {
    rpc: (fn: string, args?: Record<string, unknown>) => {
      calls.push({ fn, args })
      return Promise.resolve(handler(fn, args))
    }
  }
  return { supabase: supabase as never, calls }
}

const NOW = 1_700_000_000_000

function ok(row: Partial<Row> = {}): { data: Row[]; error: null } {
  return {
    data: [{ allowed: true, remaining: 5, reset_at: new Date(NOW + 60_000).toISOString(), ...row }],
    error: null
  }
}

describe('hitSharedRateLimit', () => {
  it('passes the bucket, limit and window to the database', async () => {
    const { supabase, calls } = client(() => ok())
    await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 10, 3_600_000, new Map(), NOW)
    expect(calls[0]).toEqual({
      fn: 'hit_rate_limit',
      args: { p_bucket: 'mfa-recover:user-1', p_limit: 10, p_window_ms: 3_600_000 }
    })
  })

  it('reports how long to wait when the budget is spent', async () => {
    const { supabase } = client(() => ok({ allowed: false, remaining: 0, reset_at: new Date(NOW + 90_000).toISOString() }))
    const res = await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 10, 3_600_000, new Map(), NOW)
    expect(res.allowed).toBe(false)
    expect(res.retryAfter).toBe(90)
  })

  it('never reports a wait on an allowed attempt', async () => {
    const { supabase } = client(() => ok({ allowed: true, remaining: 3 }))
    const res = await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 10, 3_600_000, new Map(), NOW)
    expect(res.retryAfter).toBe(0)
  })

  it('sweeps when a window opens, and not on later hits in the same window', async () => {
    // remaining === limit - 1 is the first hit of a fresh window — the only moment
    // a row can have been added.
    const first = client(() => ok({ remaining: 9 }))
    await hitSharedRateLimit(first.supabase, RATE_BUCKET.mfaRecover, 'u', 10, 60_000, new Map(), NOW)
    expect(first.calls.map(c => c.fn)).toContain('prune_rate_limits')

    const later = client(() => ok({ remaining: 8 }))
    await hitSharedRateLimit(later.supabase, RATE_BUCKET.mfaRecover, 'u', 10, 60_000, new Map(), NOW)
    expect(later.calls.map(c => c.fn)).not.toContain('prune_rate_limits')
  })

  it('falls back in-process when the store errors, keeping a real ceiling', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { supabase } = client(() => ({ data: null, error: { message: 'connection reset' } }))
    const store = new Map<string, RateLimitState>()

    for (let i = 0; i < 2; i++) {
      const res = await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 2, 60_000, store, NOW)
      expect(res.allowed).toBe(true)
    }
    const over = await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 2, 60_000, store, NOW)
    expect(over.allowed).toBe(false)
    expect(over.retryAfter).toBe(60)
    warn.mockRestore()
  })

  it('falls back under the SAME key, so an outage is not a fresh budget', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { supabase } = client(() => { throw new Error('down') })
    const store = new Map<string, RateLimitState>()
    await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 5, 60_000, store, NOW)
    expect([...store.keys()]).toEqual([rateBucketKey(RATE_BUCKET.mfaRecover, 'user-1')])
    warn.mockRestore()
  })

  it('treats an empty result as a failure rather than an allowance', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { supabase } = client(() => ({ data: [], error: null }))
    const store = new Map<string, RateLimitState>()
    // Falls through to the in-process limiter, which still counts the attempt.
    await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 1, 60_000, store, NOW)
    const second = await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 1, 60_000, store, NOW)
    expect(second.allowed).toBe(false)
    warn.mockRestore()
  })

  it('survives a timestamp it cannot parse', async () => {
    const { supabase } = client(() => ok({ allowed: false, remaining: 0, reset_at: 'not a date' }))
    const res = await hitSharedRateLimit(supabase, RATE_BUCKET.mfaRecover, 'user-1', 10, 60_000, new Map(), NOW)
    expect(res.retryAfter).toBe(60)
    expect(Number.isFinite(res.resetAt)).toBe(true)
  })
})
