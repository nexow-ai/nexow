// What a site looks like, for the widgets panel's preview of an embed widget.
//
// An embedded page cannot be photographed from here — it is a cross-origin frame,
// and the widget's own capture is of the hidden sandbox underneath it (see
// useWidgetEmbeds). What the page publishes ABOUT itself can be read though, and
// that is what an unfurl returns: og:image, title, favicon. It is the same
// snapshot a shared link gets in the feed, through the same auth-gated,
// SSRF-gated route (server/utils/linkPreview.ts) — no second way in.
//
// Resolved lazily (a preview only opens when a thumbnail is clicked) and cached
// for the session, keyed by URL: twenty rows of the same site cost one request,
// and a failure is cached as "nothing" so a signed-out user's panel does not
// re-ask on every open.

export interface SiteSnapshot {
  url: string
  title?: string
  description?: string
  thumbnailUrl?: string
  iconUrl?: string
  siteName?: string
  /** The unfurl returns these too; chat link cards rebuild a full link card from them. */
  provider?: string
  canonicalUrl?: string
  authorName?: string
}

// In-flight requests, so two rows opened in the same tick share one round trip.
// Module scope rather than useState: promises are not serialisable payload.
const inFlight = new Map<string, Promise<SiteSnapshot | null>>()

export function useSitePreview() {
  // `null` = resolved and there is nothing to show (blocked, signed out, no og:
  // tags). An absent key = not asked yet.
  const cache = useState<Record<string, SiteSnapshot | null>>('nexow-site-previews', () => ({}))
  const resolving = useState<Record<string, boolean>>('nexow-site-previews-loading', () => ({}))

  function snapshotFor(url: string): SiteSnapshot | null | undefined {
    return cache.value[url]
  }

  function isResolving(url: string): boolean {
    return !!resolving.value[url]
  }

  async function resolveSite(url: string): Promise<SiteSnapshot | null> {
    if (!import.meta.client) return null
    if (url in cache.value) return cache.value[url] ?? null
    const running = inFlight.get(url)
    if (running) return running

    resolving.value = { ...resolving.value, [url]: true }
    const request = $fetch<SiteSnapshot>('/api/boards/resolve-link', {
      method: 'POST',
      body: { url }
    })
      .then((preview) => preview ?? null)
      // Signed out (401), refused by the gate (400), or simply a page that
      // unfurls to nothing: all mean "no picture", which the caller renders as
      // the site's identity card rather than an error.
      .catch(() => null)
      .then((snapshot) => {
        cache.value = { ...cache.value, [url]: snapshot }
        const next = { ...resolving.value }
        delete next[url]
        resolving.value = next
        inFlight.delete(url)
        return snapshot
      })

    inFlight.set(url, request)
    return request
  }

  return { snapshotFor, isResolving, resolveSite }
}
