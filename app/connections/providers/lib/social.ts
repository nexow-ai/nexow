// Shared helpers for the SOCIAL-feed connectors (Telegram / X / YouTube /
// Discord). Every social venue is proxy-only: its token must never reach the
// browser-run widget, and the platform APIs are not CORS-open to our origin, so
// each adapter POSTs to its own stateless Nitro route at /api/connections/<venue>
// (the token transits the server but is never persisted — same shape as the
// database connectors). These helpers keep the four adapters short and uniform.

/** Clamp a requested feed size to [1, max] with a default when unset/NaN. */
export function clampFeedLimit(limit: number | undefined, def = 25, max = 100): number {
  const n = Math.floor(Number(limit ?? def))
  if (!Number.isFinite(n)) return def
  return Math.min(Math.max(n, 1), max)
}

/** POST to a social venue's stateless Nitro proxy and return the platform JSON. */
export async function socialProxy<T = unknown>(
  venue: string,
  body: Record<string, unknown>
): Promise<T> {
  return (await $fetch<unknown>(`/api/connections/${venue}`, { method: 'POST', body })) as T
}

/** Strip a leading '@' and surrounding whitespace from a channel/handle input. */
export function normalizeHandle(channel: string | undefined | null): string {
  return (channel ?? '').trim().replace(/^@+/, '')
}

/**
 * GET a public, KEYLESS social API through the guarded open-HTTP proxy
 * (/api/connections/http). The keyless social venues (Reddit, Hacker News,
 * Bluesky, Mastodon, StockTwits) have no token to hide, but their APIs are not
 * all CORS-open to our origin — and the shared proxy adds the SSRF guards,
 * response caching and request coalescing every widget fetch already gets, so
 * they need no per-venue Nitro route. Upstream non-2xx statuses come back as a
 * venue-named Error so a widget surfaces something actionable.
 */
export async function openSocialJson<T = unknown>(
  venueName: string,
  url: string,
  opts: { cacheSeconds?: number } = {}
): Promise<T> {
  const res = (await $fetch<unknown>('/api/connections/http', {
    method: 'POST',
    body: { url, as: 'json', cacheSeconds: opts.cacheSeconds ?? 30 }
  })) as { status?: number; data?: unknown }
  if (!res || typeof res.status !== 'number') throw new Error(`${venueName} returned an unreadable response`)
  if (res.status >= 400) throw new Error(`${venueName} returned HTTP ${res.status}`)
  return res.data as T
}

/** Parse an ISO-8601 (or `YYYY-MM-DD HH:mm:ss UTC`) timestamp to unix SECONDS.
 *  0 when absent/unparseable — never falls back to Date.now, so feed mappers
 *  stay pure and deterministic. */
export function isoToEpochSeconds(iso: string | undefined | null): number {
  if (!iso) return 0
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000)
}
