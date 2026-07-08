// X (Twitter) — read posts from X via the X API v2. Like Telegram this is a
// SOCIAL connector (kind=social): it serves a FEED of tweets, not candles, so it
// implements the optional `fetchFeed` capability instead of meaningful
// fetchHistory/subscribe, and a widget reads from it with
// ctx.data.feed({ provider: 'twitter', query }) — keyword search — or
// ctx.data.feed({ provider: 'twitter', channel: 'handle' }) — an account timeline.
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/twitter. The API is not CORS-open to our origin, and the app-
// only bearer token must never reach the browser-run widget, so there is no
// browser-direct toggle. The bearer header is attached in the proxy, not here. The
// tweet mapper below is pure and unit-tested; the network lives in the proxy.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, normalizeHandle, socialProxy } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). The v2 timeline/search endpoints return
// `{ data: [tweet], includes: { users: [user] } }` — the tweet carries an
// `author_id`, the matching user rides in `includes.users`. We join them and
// normalize each tweet into a SocialPost; the raw shapes below cover only the
// fields we read.
// ---------------------------------------------------------------------------

interface XUser {
  id?: string
  name?: string
  username?: string
}

interface XPublicMetrics {
  like_count?: number
  reply_count?: number
  retweet_count?: number
  impression_count?: number
}

interface XTweet {
  id?: string
  text?: string
  created_at?: string
  author_id?: string
  public_metrics?: XPublicMetrics
}

interface XFeedResponse {
  data?: XTweet[]
  includes?: { users?: XUser[] }
}

/** Parse an ISO-8601 timestamp to unix SECONDS. 0 when absent/unparseable — never
 *  falls back to Date.now, so the mapper stays pure and deterministic. */
function toEpochSeconds(iso: string | undefined): number {
  if (!iso) return 0
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000)
}

/** Map X `public_metrics` onto our SocialMetrics, keeping only numeric fields and
 *  returning undefined when none are present (so the post omits `metrics`). */
function mapMetrics(pm: XPublicMetrics | undefined): SocialMetrics | undefined {
  if (!pm) return undefined
  const metrics: SocialMetrics = {}
  if (typeof pm.like_count === 'number') metrics.likes = pm.like_count
  if (typeof pm.reply_count === 'number') metrics.replies = pm.reply_count
  if (typeof pm.retweet_count === 'number') metrics.reposts = pm.retweet_count
  if (typeof pm.impression_count === 'number') metrics.views = pm.impression_count
  return Object.keys(metrics).length ? metrics : undefined
}

/** Map a v2 timeline/search response to SocialPosts: X already returns newest
 *  first, so we keep its order and just cap to `limit`. Tolerates a nullish/failed
 *  body ([]). */
export function mapTweets(raw: XFeedResponse | null | undefined, opts: { limit?: number } = {}): SocialPost[] {
  const tweets = Array.isArray(raw?.data) ? raw!.data! : []
  const users = Array.isArray(raw?.includes?.users) ? raw!.includes!.users! : []
  // author_id → user, so each tweet can resolve its author's name and handle.
  const byId = new Map<string, XUser>()
  for (const u of users) if (u.id) byId.set(u.id, u)

  const posts: SocialPost[] = []
  for (const t of tweets) {
    if (!t || t.id == null) continue
    const id = String(t.id)
    const user = t.author_id != null ? byId.get(t.author_id) : undefined
    const username = user?.username
    const url = username ? `https://x.com/${username}/status/${id}` : `https://x.com/i/status/${id}`
    const post: SocialPost = {
      id,
      provider: 'twitter',
      author: user?.name || undefined,
      handle: username || undefined,
      text: t.text ?? '',
      createdAt: toEpochSeconds(t.created_at),
      url
    }
    const metrics = mapMetrics(t.public_metrics)
    if (metrics) post.metrics = metrics
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit, 10))
}

async function xCall(apiKey: string, path: string, params: Record<string, unknown> = {}): Promise<unknown> {
  return socialProxy('twitter', { apiKey, path, params })
}

export const x: MarketProvider = {
  id: 'twitter',
  name: 'X (Twitter)',
  description:
    'Social network, read through the X API v2. A SOCIAL connector, not a market feed: read posts with ctx.data.feed({ provider: "twitter", query: "..." }) for a keyword search, or ctx.data.feed({ provider: "twitter", channel: "handle" }) for an account timeline. Add an app-only Bearer token from the X developer portal (API v2 access required).',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // A cheap authenticated read: look up a well-known public account. A bad token
    // or one without API v2 access returns no `.data` (or the proxy surfaces a 401).
    const res = (await xCall(apiKey, '/users/by/username/TwitterDev', {})) as { data?: unknown }
    if (!res?.data) throw new Error('X (Twitter) bearer token is invalid or lacks API v2 access')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    if (!conn) throw new Error('Connect X (Twitter) to read posts')
    const limit = clampFeedLimit(params.limit, 10, 100)
    // X API v2 requires max_results in [5, 100]; a widget may ask for fewer, so we
    // request at least 5 and slice back down to `limit` in the mapper.
    const maxResults = Math.max(limit, 5)

    if (params.query) {
      const raw = (await xCall(conn.apiKey, '/tweets/search/recent', {
        query: params.query,
        max_results: maxResults,
        'tweet.fields': 'created_at,public_metrics,author_id',
        expansions: 'author_id',
        'user.fields': 'username,name'
      })) as XFeedResponse
      return mapTweets(raw, { limit })
    }

    const channel = params.channel ?? conn.meta?.channel ?? ''
    if (!channel) throw new Error('Pass a query or a channel (X handle) to read from X')
    const handle = normalizeHandle(channel)
    // The timeline endpoint is keyed by numeric user id, so resolve the handle first.
    const userRes = (await xCall(conn.apiKey, `/users/by/username/${handle}`, {})) as { data?: XUser }
    const userId = userRes?.data?.id
    if (!userId) throw new Error(`X user not found: ${handle}`)
    const raw = (await xCall(conn.apiKey, `/users/${userId}/tweets`, {
      max_results: maxResults,
      'tweet.fields': 'created_at,public_metrics',
      expansions: 'author_id',
      'user.fields': 'username,name'
    })) as XFeedResponse
    return mapTweets(raw, { limit })
  },
  // X is not a candle source; the two market methods exist only to satisfy the
  // provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'X (Twitter) is a social connector — read posts with ctx.data.feed({ provider: "twitter" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'X (Twitter) is a social connector — read posts with ctx.data.feed({ provider: "twitter" }), not history()/subscribe().'
    )
    return () => {}
  }
}
