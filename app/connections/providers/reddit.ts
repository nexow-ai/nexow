// Reddit — read posts from a subreddit or search across Reddit via the public
// JSON listing API (append .json to any listing URL). A SOCIAL connector
// (kind=social): it serves a FEED of posts, not candles, so it implements the
// optional `fetchFeed` capability, and a widget reads it with
// ctx.data.feed({ provider: 'reddit', channel: 'r/wallstreetbets' }) — a
// subreddit's hot posts — or ctx.data.feed({ provider: 'reddit', query }) — a
// site-wide keyword search.
//
// KEYLESS: every listing endpoint used here is public, so connecting stores no
// credential. The API is not CORS-open to our origin, so reads go through the
// shared guarded open-HTTP proxy (/api/connections/http) — no per-venue Nitro
// route. The listing mapper below is pure and unit-tested.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, openSocialJson } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). Every listing endpoint returns
// `{ data: { children: [{ data: post }] } }`; the raw shape below covers only
// the fields we read. `raw_json=1` is passed everywhere so text arrives
// unescaped (Reddit otherwise HTML-encodes &, < and > in JSON).
// ---------------------------------------------------------------------------

interface RedditPostData {
  id?: string
  title?: string
  selftext?: string
  author?: string
  subreddit?: string
  permalink?: string
  created_utc?: number
  ups?: number
  num_comments?: number
  thumbnail?: string
}

interface RedditListing {
  data?: { children?: { data?: RedditPostData }[] }
}

/** Map a listing response to SocialPosts: Reddit already returns rank/newest
 *  order, so we keep it and just cap to `limit`. Tolerates a nullish body. */
export function mapRedditPosts(raw: RedditListing | null | undefined, opts: { limit?: number } = {}): SocialPost[] {
  const children = Array.isArray(raw?.data?.children) ? raw!.data!.children! : []
  const posts: SocialPost[] = []
  for (const child of children) {
    const p = child?.data
    if (!p || p.id == null) continue
    const text = [p.title ?? '', p.selftext ?? ''].filter(Boolean).join('\n\n')
    const post: SocialPost = {
      id: String(p.id),
      provider: 'reddit',
      author: p.author || undefined,
      handle: p.author || undefined,
      channel: p.subreddit ? `r/${p.subreddit}` : undefined,
      text,
      createdAt: typeof p.created_utc === 'number' ? Math.floor(p.created_utc) : 0,
      url: p.permalink ? `https://www.reddit.com${p.permalink}` : undefined
    }
    const metrics: SocialMetrics = {}
    if (typeof p.ups === 'number') metrics.likes = p.ups
    if (typeof p.num_comments === 'number') metrics.replies = p.num_comments
    if (Object.keys(metrics).length) post.metrics = metrics
    // Reddit's thumbnail field doubles as a placeholder enum ('self', 'default',
    // 'nsfw', …) — only a real https URL is media.
    if (p.thumbnail?.startsWith('https://')) post.media = [p.thumbnail]
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit))
}

/** Strip 'r/' / '/r/' / '@' prefixes and whitespace from a subreddit input. */
export function normalizeSubreddit(channel: string | undefined | null): string {
  return (channel ?? '').trim().replace(/^\/?(r\/|@)/i, '')
}

/** The public listing URL a feed request resolves to (pure, for tests):
 *  keyword search when `query` is set, else the subreddit's hot listing. */
export function redditFeedUrl(params: { query?: string; channel?: string; limit?: number }): string {
  const limit = clampFeedLimit(params.limit, 25, 100)
  if (params.query) {
    const q = encodeURIComponent(params.query)
    return `https://www.reddit.com/search.json?q=${q}&limit=${limit}&sort=new&raw_json=1`
  }
  const sub = encodeURIComponent(normalizeSubreddit(params.channel) || 'popular')
  return `https://www.reddit.com/r/${sub}/hot.json?limit=${limit}&raw_json=1`
}

export const reddit: MarketProvider = {
  id: 'reddit',
  name: 'Reddit',
  description:
    'Community discussion platform, read through the public Reddit JSON API. A SOCIAL connector, not a market feed: read a subreddit\'s hot posts with ctx.data.feed({ provider: "reddit", channel: "r/wallstreetbets" }) or search site-wide with ctx.data.feed({ provider: "reddit", query: "..." }). Keyless — no credential to add.',
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate() {
    // Keyless: the connect-time check just proves the public listing API is
    // reachable through the proxy (r/popular always exists).
    const raw = await openSocialJson<RedditListing>('Reddit', redditFeedUrl({ channel: 'popular', limit: 1 }), {
      cacheSeconds: 0
    })
    if (!raw?.data) throw new Error('Reddit did not answer with a listing — try again later')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    const channel = params.channel ?? conn?.meta?.channel ?? ''
    const raw = await openSocialJson<RedditListing>(
      'Reddit',
      redditFeedUrl({ query: params.query, channel, limit: params.limit })
    )
    return mapRedditPosts(raw, { limit: params.limit })
  },
  // Reddit is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Reddit is a social connector — read posts with ctx.data.feed({ provider: "reddit" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Reddit is a social connector — read posts with ctx.data.feed({ provider: "reddit" }), not history()/subscribe().'
    )
    return () => {}
  }
}
