// Reddit — read posts from a subreddit or search across Reddit via the Reddit
// listing API. A SOCIAL connector (kind=social): it serves a FEED of posts, not
// candles, so it implements the optional `fetchFeed` capability, and a widget
// reads it with ctx.data.feed({ provider: 'reddit', channel: 'r/wallstreetbets' })
// — a subreddit's hot posts — or ctx.data.feed({ provider: 'reddit', query }) —
// a site-wide keyword search.
//
// WHY THIS NEEDS A KEY (it did not used to). This connector first shipped against
// the public JSON listings (`www.reddit.com/r/<sub>/hot.json`), which is how every
// Reddit tutorial still starts. Verified against the live API on 2026-07-29: those
// return **403** for generic clients regardless of User-Agent, and the `.rss`
// fallback — which does answer — **429s after a handful of requests per IP**. Our
// production egress is datacenter IPs, which Reddit throttles hardest, so a
// keyless build would have looked fine in tests and failed in users' hands. An app
// credential (free, from reddit.com/prefs/apps) is the transport Reddit actually
// supports, and it lifts the limit to 100 requests/minute.
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/reddit, which exchanges the Client ID + Secret for a
// short-lived app-only token server-side, so the secret never reaches the
// browser-run widget (see DIRECT_BLOCKED_VENUES). The connection stores the
// Client ID as apiKey and the Client Secret as meta.secret, mirroring Spotify.
// The listing mapper below is pure and unit-tested; the network lives in the proxy.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, socialProxy } from './lib/social'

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

/** The oauth.reddit.com path + params a feed request resolves to (pure, for
 *  tests): keyword search when `query` is set, else the subreddit's hot listing. */
export function redditFeedRequest(params: { query?: string; channel?: string; limit?: number }): {
  path: string
  params: Record<string, string | number>
} {
  const limit = clampFeedLimit(params.limit, 25, 100)
  if (params.query) {
    return { path: '/search', params: { q: params.query, limit, sort: 'new', type: 'link' } }
  }
  const sub = normalizeSubreddit(params.channel) || 'popular'
  return { path: `/r/${sub}/hot`, params: { limit } }
}

function redditCall(
  clientId: string,
  clientSecret: string,
  path: string,
  params: Record<string, unknown> = {}
): Promise<unknown> {
  return socialProxy('reddit', { clientId, clientSecret, path, params })
}

export const reddit: MarketProvider = {
  id: 'reddit',
  name: 'Reddit',
  description:
    'Community discussion platform, read through the Reddit listing API. A SOCIAL connector, not a market feed: read a subreddit\'s hot posts with ctx.data.feed({ provider: "reddit", channel: "r/wallstreetbets" }) or search site-wide with ctx.data.feed({ provider: "reddit", query: "..." }). Authenticated with a free Client ID + Secret from reddit.com/prefs/apps (app-only, read-only) — Reddit no longer serves its public JSON listings to unauthenticated clients.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const secret = meta?.secret ?? ''
    if (!apiKey || !secret) throw new Error('Reddit needs both a Client ID and a Client Secret')
    // A cheap authenticated read proves the client-credentials token mints and works.
    const req = redditFeedRequest({ channel: 'popular', limit: 1 })
    const raw = (await redditCall(apiKey, secret, req.path, req.params)) as RedditListing
    if (!raw?.data) throw new Error('Reddit Client ID / Secret is invalid')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    if (!conn) throw new Error('Connect Reddit to read posts')
    const secret = conn.meta?.secret ?? ''
    const channel = params.channel ?? conn.meta?.channel ?? ''
    const req = redditFeedRequest({ query: params.query, channel, limit: params.limit })
    const raw = (await redditCall(conn.apiKey, secret, req.path, req.params)) as RedditListing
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
