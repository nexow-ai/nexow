// Short-TTL response cache + in-flight coalescing for PUBLIC connector reads.
//
// The browser-side data hub (app/connectors/dataHub.ts) already collapses
// duplicate history/subscribe fan-out WITHIN one tab. This is its server-side
// counterpart: it collapses duplicate PUBLIC market-data reads arriving at the
// proxy from different tabs / browsers / users within a short window, so the
// operator's shared egress IP makes O(distinct public endpoints) upstream calls
// instead of O(requests) — the concrete defence against a busy fleet getting the
// egress IP rate-limited or banned (SCALABILITY_BACKLOG #4, #33).
//
// STRICTLY public reads only. A route opts in per request and MUST pass a key that
// contains no credentials and everything that changes the response (venue, market,
// environment, path, query). Signed / account / order / DB calls never come here —
// they stay per-caller and uncached. Because the key excludes the API key and the
// data is public, sharing one response across callers is correct.
//
// In-memory + per-process, like the rate limiter: a warm single instance (or a
// warm serverless isolate) benefits; cold isolates simply miss. Swap for a shared
// store (Redis / unstorage) if a multi-instance host needs cross-node coalescing.
// See SCALABILITY_FINDINGS.md #1-4.

interface CacheEntry {
  /** Epoch ms the value was stored. */
  at: number
  value: unknown
}

/** Default freshness window for a cached public read. Deliberately short: long
 *  enough to absorb a burst of identical polls/loads, short enough that live data
 *  never looks meaningfully stale. Routes may override per call. */
export const PUBLIC_READ_TTL_MS = 2_500

const MAX_ENTRIES = 500
const MAX_AGE_MS = 60_000

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<unknown>>()

function prune(now: number): void {
  for (const [k, v] of cache) {
    if (now - v.at >= MAX_AGE_MS) cache.delete(k)
  }
  // Still over budget after dropping stale entries → evict oldest-inserted (Map
  // preserves insertion order) until back under the cap.
  while (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export interface CachedProxyFetchOptions<T> {
  /** Credential-free identity of the response. Same key ⇒ shareable. */
  key: string
  /** Freshness window in ms. */
  ttlMs: number
  /** Produce the value (upstream call + any success-shaping). MUST throw on
   *  failure so errors are never cached. */
  fetch: () => Promise<T>
  /** Injectable clock for tests. */
  now?: () => number
}

/**
 * Return a fresh cached value for `key`, else coalesce onto any identical in-flight
 * request, else run `fetch()` once and cache its result. Errors are never cached
 * and reject every coalesced caller.
 */
export async function cachedProxyFetch<T>(opts: CachedProxyFetchOptions<T>): Promise<T> {
  const nowFn = opts.now ?? Date.now
  const { key, ttlMs } = opts

  const hit = cache.get(key)
  if (hit && nowFn() - hit.at < ttlMs) return hit.value as T

  const flight = inflight.get(key)
  if (flight) return flight as Promise<T>

  const p = opts
    .fetch()
    .then((value) => {
      prune(nowFn())
      cache.set(key, { at: nowFn(), value })
      return value
    })
  inflight.set(key, p)
  try {
    return await p
  } finally {
    inflight.delete(key)
  }
}

/** Test-only: clear all cache + in-flight state. */
export function resetProxyCache(): void {
  cache.clear()
  inflight.clear()
}
