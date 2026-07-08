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
  return (await $fetch(`/api/connections/${venue}`, { method: 'POST', body })) as T
}

/** Strip a leading '@' and surrounding whitespace from a channel/handle input. */
export function normalizeHandle(channel: string | undefined | null): string {
  return (channel ?? '').trim().replace(/^@+/, '')
}
