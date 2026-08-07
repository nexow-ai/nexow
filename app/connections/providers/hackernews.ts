// Hacker News — read the front page, one user's submissions, or a keyword
// search via the Algolia HN Search API. A SOCIAL connector (kind=social): it
// serves a FEED of stories, not candles, so it implements the optional
// `fetchFeed` capability, and a widget reads it with
// ctx.data.feed({ provider: 'hackernews' }) — the current front page —
// ctx.data.feed({ provider: 'hackernews', query }) — a story search — or
// ctx.data.feed({ provider: 'hackernews', channel: 'username' }) — a user's
// latest submissions.
//
// KEYLESS: the Algolia HN endpoints are public, so connecting stores no
// credential. Reads go through the shared guarded open-HTTP proxy
// (/api/connections/http) — no per-venue Nitro route, and the proxy's caching
// coalesces the many-widgets-one-front-page case. The hit mapper below is pure
// and unit-tested.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, isoToEpochSeconds, normalizeHandle, openSocialJson } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). Both search endpoints return
// `{ hits: [hit] }`; the raw shape below covers only the fields we read.
// ---------------------------------------------------------------------------

interface HnHit {
  objectID?: string
  title?: string
  author?: string
  created_at?: string
  created_at_i?: number
  points?: number
  num_comments?: number
  /** The submitted external link, when the story has one (Ask HN etc. don't). */
  url?: string
}

interface HnSearchResponse {
  hits?: HnHit[]
}

/** Map a search response to SocialPosts: Algolia already returns them in rank /
 *  newest order, so we keep it and just cap to `limit`. The post URL is the HN
 *  discussion page (the submitted external link, when present, rides in the
 *  text's second line so both are visible to a widget). */
export function mapHnHits(raw: HnSearchResponse | null | undefined, opts: { limit?: number } = {}): SocialPost[] {
  const hits = Array.isArray(raw?.hits) ? raw!.hits! : []
  const posts: SocialPost[] = []
  for (const h of hits) {
    if (!h || h.objectID == null) continue
    const id = String(h.objectID)
    const text = [h.title ?? '', h.url ?? ''].filter(Boolean).join('\n')
    const createdAt =
      typeof h.created_at_i === 'number' ? Math.floor(h.created_at_i) : isoToEpochSeconds(h.created_at)
    const post: SocialPost = {
      id,
      provider: 'hackernews',
      author: h.author || undefined,
      handle: h.author || undefined,
      text,
      createdAt,
      url: `https://news.ycombinator.com/item?id=${id}`
    }
    const metrics: SocialMetrics = {}
    if (typeof h.points === 'number') metrics.likes = h.points
    if (typeof h.num_comments === 'number') metrics.replies = h.num_comments
    if (Object.keys(metrics).length) post.metrics = metrics
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit))
}

/** The Algolia URL a feed request resolves to (pure, for tests): keyword story
 *  search when `query` is set, a user's submissions when `channel` is set, else
 *  the current front page. */
export function hnFeedUrl(params: { query?: string; channel?: string; limit?: number }): string {
  const limit = clampFeedLimit(params.limit, 25, 100)
  const base = 'https://hn.algolia.com/api/v1'
  if (params.query) {
    return `${base}/search?query=${encodeURIComponent(params.query)}&tags=story&hitsPerPage=${limit}`
  }
  const user = normalizeHandle(params.channel)
  if (user) {
    return `${base}/search_by_date?tags=story,author_${encodeURIComponent(user)}&hitsPerPage=${limit}`
  }
  return `${base}/search?tags=front_page&hitsPerPage=${limit}`
}

export const hackernews: MarketProvider = {
  id: 'hackernews',
  name: 'Hacker News',
  description:
    'Tech news community, read through the Algolia HN Search API. A SOCIAL connector, not a market feed: read the front page with ctx.data.feed({ provider: "hackernews" }), search stories with ctx.data.feed({ provider: "hackernews", query: "..." }), or read a user\'s submissions with ({ channel: "username" }). Keyless — no credential to add.',
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate() {
    // Keyless: the connect-time check just proves the public search API is
    // reachable through the proxy.
    const raw = await openSocialJson<HnSearchResponse>('Hacker News', hnFeedUrl({ limit: 1 }), { cacheSeconds: 0 })
    if (!Array.isArray(raw?.hits)) throw new Error('Hacker News did not answer with stories — try again later')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    const channel = params.channel ?? conn?.meta?.channel ?? ''
    const raw = await openSocialJson<HnSearchResponse>(
      'Hacker News',
      hnFeedUrl({ query: params.query, channel, limit: params.limit })
    )
    return mapHnHits(raw, { limit: params.limit })
  },
  // Hacker News is not a candle source; the two market methods exist only to
  // satisfy the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Hacker News is a social connector — read stories with ctx.data.feed({ provider: "hackernews" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Hacker News is a social connector — read stories with ctx.data.feed({ provider: "hackernews" }), not history()/subscribe().'
    )
    return () => {}
  }
}
