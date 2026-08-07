// A coarse, dependency-free fixed-window rate limiter.
//
// Pure on purpose: the caller owns the store Map and supplies `now`, so the
// policy is deterministic and unit-testable without timers or globals. The Nitro
// middleware (server/middleware/0.guard.ts) wires it to live requests with a
// module-level store and Date.now().
//
// This is the COARSE limiter: a per-IP flood guard on the hot path, where a round
// trip per request would cost more than the extra precision buys, and where a
// budget that multiplies by instance count is merely blunter than intended.
// Budgets that ARE the security control — guessing at one account — use the
// cluster-wide counter in ./sharedRateLimit.ts instead, and fall back to this one
// when the database cannot be reached. See SCALABILITY_FINDINGS.md #1-4.

export interface RateLimitState {
  /** Requests counted in the current window. */
  count: number
  /** Epoch ms when the current window ends and the count resets. */
  resetAt: number
}

export interface RateLimitResult {
  allowed: boolean
  /** Requests still permitted in the current window (0 when blocked). */
  remaining: number
  /** Epoch ms the current window resets. */
  resetAt: number
  /** Whole seconds the client should wait before retrying (0 when allowed). */
  retryAfter: number
}

/**
 * Record one request against `key` and decide whether it is within `limit` per
 * `windowMs`. Mutates `store` in place. A new or expired window starts fresh.
 */
export function hitRateLimit(
  store: Map<string, RateLimitState>,
  key: string,
  limit: number,
  windowMs: number,
  now: number
): RateLimitResult {
  const entry = store.get(key)

  // No window yet, or the previous one has elapsed → open a fresh window.
  if (!entry || now >= entry.resetAt) {
    const resetAt = now + windowMs
    store.set(key, { count: 1, resetAt })
    return { allowed: true, remaining: limit - 1, resetAt, retryAfter: 0 }
  }

  // Window is full → block without incrementing further.
  if (entry.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      resetAt: entry.resetAt,
      retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    }
  }

  // Within the window → count it.
  entry.count += 1
  return { allowed: true, remaining: limit - entry.count, resetAt: entry.resetAt, retryAfter: 0 }
}

/**
 * Drop expired windows so the store doesn't grow unbounded across many distinct
 * keys (IPs). Cheap to call opportunistically when the store gets large.
 */
export function pruneRateLimit(store: Map<string, RateLimitState>, now: number): void {
  for (const [key, entry] of store) {
    if (now >= entry.resetAt) store.delete(key)
  }
}
