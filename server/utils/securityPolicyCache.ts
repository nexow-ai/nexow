// The account's ENFORCED security policy, cached, so the location guard can be
// consulted on every authenticated request instead of only on the device heartbeat.
//
// Same shape and the same trade-offs as ipBlockCache (read that first): a short TTL
// rather than invalidation, a bounded map, and "couldn't read it" reported as null
// so the middleware can fail OPEN while the heartbeat — the path that actually ends
// a session — reads the table directly and fails CLOSED.
//
// One thing this cache does that the deny-list cache doesn't: it resolves the TIER
// alongside the policy and returns the EFFECTIVE policy, so a lapsed Sponsor stops
// being refused within one TTL rather than staying locked out until they notice.
// That's why the two reads are cached together — caching the policy without the
// entitlement that qualifies it would let them drift apart.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { effectivePolicy, readSecurityPolicy, readSecurityTier } from './securityRows'
import type { AppearanceTier } from '~/billing/entitlements'
import type { SecurityPolicy } from '~/utils/security/securityContract'

export const POLICY_CACHE_TTL_MS = 30_000
const MAX_ENTRIES = 5_000

export interface CachedPolicy {
  tier: AppearanceTier
  /** The policy as enforced — paid fields already zeroed for a lapsed plan. */
  policy: SecurityPolicy
}

interface Entry extends CachedPolicy {
  fetchedAt: number
}

const _cache = new Map<string, Entry>()

/** Drop this account's cached policy — called after a policy save. */
export function invalidateSecurityPolicy(userId: string): void {
  _cache.delete(userId)
}

/** Test seam / operational reset. */
export function resetSecurityPolicyCache(): void {
  _cache.clear()
}

function prune(now: number): void {
  for (const [key, entry] of _cache) {
    if (now - entry.fetchedAt >= POLICY_CACHE_TTL_MS) _cache.delete(key)
  }
  if (_cache.size <= MAX_ENTRIES) return
  const byAge = [..._cache.entries()].sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)
  for (const [key] of byAge.slice(0, _cache.size - MAX_ENTRIES)) _cache.delete(key)
}

/**
 * This account's enforced policy, from cache when fresh. Null when it could not be
 * read at all — the middleware treats that as "don't know" and lets the request
 * through rather than 403-ing the whole site over a database hiccup.
 */
export async function cachedSecurityPolicy(
  supabase: SupabaseClient<Database>,
  userId: string,
  now: number = Date.now()
): Promise<CachedPolicy | null> {
  const hit = _cache.get(userId)
  if (hit && now - hit.fetchedAt < POLICY_CACHE_TTL_MS) return { tier: hit.tier, policy: hit.policy }

  try {
    const [tier, stored] = await Promise.all([
      readSecurityTier(supabase, userId),
      readSecurityPolicy(supabase, userId)
    ])
    const entry: Entry = { tier, policy: effectivePolicy(stored, tier), fetchedAt: now }
    _cache.set(userId, entry)
    if (_cache.size > MAX_ENTRIES) prune(now)
    return { tier: entry.tier, policy: entry.policy }
  } catch {
    // Serving a stale policy beats serving none: it is strictly closer to the truth
    // than "no guard", and it stops a flapping database from opening the gate.
    return hit ? { tier: hit.tier, policy: hit.policy } : null
  }
}
