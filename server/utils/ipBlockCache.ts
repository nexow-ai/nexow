// The account deny list, cached, so it can be consulted on EVERY authenticated
// request instead of only on the device heartbeat.
//
// Without this the block was honest but slow: a session already signed in from a
// newly-blocked address kept working against every other route until its next
// heartbeat evicted it — and a client that simply never heartbeats was never
// evicted at all. The middleware that fixes that (server/middleware/1.ipblock.ts)
// runs on every request, which is exactly the shape that cannot afford a database
// round trip, hence this.
//
// TTL, not invalidation, is the real bound. `invalidate()` clears the entry in the
// isolate that handled the mutation, but on Workers every isolate holds its own
// Map, so a block added on one can be up to CACHE_TTL_MS stale on another. That is
// the same trade the rate limiter already makes (server/utils/rateLimit.ts) and it
// is acceptable HERE because the heartbeat — the path that actually ends the
// session — reads the table directly and is never served from this cache.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

/** How long a fetched deny list may be reused. Short: the whole point is that a
 *  block takes effect promptly, and the read is one indexed query on a tiny table. */
export const CACHE_TTL_MS = 30_000
/** Bound the map so a long-lived isolate can't accumulate an entry per user seen. */
const MAX_ENTRIES = 5_000

export interface CachedBlock {
  ip: string
}

interface Entry {
  blocks: CachedBlock[]
  fetchedAt: number
}

const _cache = new Map<string, Entry>()

/** Drop this account's cached list — called after a block is added or removed. */
export function invalidateIpBlocks(userId: string): void {
  _cache.delete(userId)
}

/** Test seam / operational reset. */
export function resetIpBlockCache(): void {
  _cache.clear()
}

function prune(now: number): void {
  for (const [key, entry] of _cache) {
    if (now - entry.fetchedAt >= CACHE_TTL_MS) _cache.delete(key)
  }
  // Still oversized after dropping the stale ones (many live users in one isolate):
  // evict oldest-first until it fits.
  if (_cache.size <= MAX_ENTRIES) return
  const byAge = [..._cache.entries()].sort((a, b) => a[1].fetchedAt - b[1].fetchedAt)
  for (const [key] of byAge.slice(0, _cache.size - MAX_ENTRIES)) _cache.delete(key)
}

/**
 * This account's deny list, from cache when fresh.
 *
 * Returns null when the list could not be read — deliberately distinct from `[]`
 * (an account with no blocks). The middleware treats null as "don't know" and lets
 * the request through: a database hiccup must not 403 every request on the site,
 * and the heartbeat's own fail-CLOSED read still ends the session within a tick.
 * The two directions are the layering, not an inconsistency.
 */
export async function cachedIpBlocks(
  supabase: SupabaseClient<Database>,
  userId: string,
  now: number = Date.now()
): Promise<CachedBlock[] | null> {
  const hit = _cache.get(userId)
  if (hit && now - hit.fetchedAt < CACHE_TTL_MS) return hit.blocks

  const { data, error } = await supabase.from('user_ip_blocks').select('ip').eq('user_id', userId)
  if (error) {
    // Keep serving a stale list rather than nothing — it is strictly closer to the
    // truth than "no blocks", and it stops a flapping database from opening the gate.
    return hit?.blocks ?? null
  }

  const blocks = (data ?? []).map((row) => ({ ip: row.ip }))
  _cache.set(userId, { blocks, fetchedAt: now })
  if (_cache.size > MAX_ENTRIES) prune(now)
  return blocks
}
