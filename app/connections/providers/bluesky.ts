// Bluesky — read the Discover feed, an account's posts, or a keyword search via
// the PUBLIC Bluesky AppView (public.api.bsky.app), which serves the app.bsky.*
// read XRPC endpoints without authentication. A SOCIAL connector (kind=social):
// it serves a FEED of posts, not candles, so it implements the optional
// `fetchFeed` capability, and a widget reads it with
// ctx.data.feed({ provider: 'bluesky' }) — the Discover feed —
// ctx.data.feed({ provider: 'bluesky', query }) — post search — or
// ctx.data.feed({ provider: 'bluesky', channel: 'handle.bsky.social' }) — one
// account's timeline.
//
// KEYLESS: the public AppView needs no token, so connecting stores no
// credential. Reads go through the shared guarded open-HTTP proxy
// (/api/connections/http) — no per-venue Nitro route. The post mapper below is
// pure and unit-tested.
//
// NO KEYWORD SEARCH. `app.bsky.feed.searchPosts` is NOT in the public AppView's
// unauthenticated set — verified against the live API on 2026-07-29, it answers
// 403 regardless of User-Agent, while getFeed and getAuthorFeed answer 200. So
// this venue advertises no `social search` facet and a `query` is refused with a
// message that names the two paths that do work, rather than surfacing a bare
// upstream 403.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, isoToEpochSeconds, normalizeHandle, openSocialJson } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). searchPosts returns `{ posts: [post] }`;
// getAuthorFeed / getFeed return `{ feed: [{ post }] }`. The mapper accepts
// both. A post's web URL is derived from its AT-URI record key:
// at://<did>/app.bsky.feed.post/<rkey> → bsky.app/profile/<handle>/post/<rkey>.
// ---------------------------------------------------------------------------

interface BskyAuthor {
  did?: string
  handle?: string
  displayName?: string
}

interface BskyPost {
  uri?: string
  author?: BskyAuthor
  record?: { text?: string; createdAt?: string }
  embed?: { images?: { thumb?: string; fullsize?: string }[] }
  likeCount?: number
  replyCount?: number
  repostCount?: number
}

interface BskyFeedResponse {
  posts?: BskyPost[]
  feed?: { post?: BskyPost }[]
}

/** Map a searchPosts / getAuthorFeed / getFeed response to SocialPosts: the
 *  AppView already returns newest/rank order, so we keep it and cap to `limit`. */
export function mapBlueskyPosts(
  raw: BskyFeedResponse | null | undefined,
  opts: { limit?: number } = {}
): SocialPost[] {
  const items = Array.isArray(raw?.posts)
    ? raw!.posts!
    : Array.isArray(raw?.feed)
      ? raw!.feed!.map((f) => f?.post).filter((p): p is BskyPost => !!p)
      : []
  const posts: SocialPost[] = []
  for (const p of items) {
    if (!p || !p.uri) continue
    const handle = p.author?.handle
    const rkey = p.uri.split('/').pop()
    const post: SocialPost = {
      id: p.uri,
      provider: 'bluesky',
      author: p.author?.displayName || handle || undefined,
      handle: handle || undefined,
      text: p.record?.text ?? '',
      createdAt: isoToEpochSeconds(p.record?.createdAt),
      url: handle && rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : undefined
    }
    const metrics: SocialMetrics = {}
    if (typeof p.likeCount === 'number') metrics.likes = p.likeCount
    if (typeof p.replyCount === 'number') metrics.replies = p.replyCount
    if (typeof p.repostCount === 'number') metrics.reposts = p.repostCount
    if (Object.keys(metrics).length) post.metrics = metrics
    const media = (p.embed?.images ?? []).map((i) => i.thumb || i.fullsize || '').filter(Boolean)
    if (media.length) post.media = media
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit))
}

/** Normalize a Bluesky actor: strip '@', keep DIDs as-is, and default a bare
 *  name (no dot) onto the .bsky.social domain. */
export function normalizeBskyActor(channel: string | undefined | null): string {
  const h = normalizeHandle(channel)
  if (!h || h.startsWith('did:') || h.includes('.')) return h
  return `${h}.bsky.social`
}

/** The Bluesky Discover feed generator — the keyless "what's hot" default. */
const DISCOVER_FEED = 'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/whats-hot'

/** The public AppView URL a feed request resolves to (pure, for tests): an author
 *  feed when `channel` is set, else the Discover feed. (Keyword search is not
 *  reachable keyless — see the header note.) */
export function blueskyFeedUrl(params: { channel?: string; limit?: number }): string {
  const limit = clampFeedLimit(params.limit, 25, 100)
  const base = 'https://public.api.bsky.app/xrpc'
  const actor = normalizeBskyActor(params.channel)
  if (actor) {
    return `${base}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=${limit}&filter=posts_no_replies`
  }
  return `${base}/app.bsky.feed.getFeed?feed=${encodeURIComponent(DISCOVER_FEED)}&limit=${limit}`
}

export const bluesky: MarketProvider = {
  id: 'bluesky',
  name: 'Bluesky',
  description:
    'Open social network, read through the public Bluesky AppView API. A SOCIAL connector, not a market feed: read the Discover feed with ctx.data.feed({ provider: "bluesky" }) or one account with ctx.data.feed({ provider: "bluesky", channel: "handle.bsky.social" }). Keyless — no credential to add. Keyword search is not available (the public AppView serves searchPosts to authenticated clients only).',
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate() {
    // Keyless: the connect-time check just proves the public AppView is
    // reachable through the proxy.
    const raw = await openSocialJson<BskyFeedResponse>('Bluesky', blueskyFeedUrl({ limit: 1 }), { cacheSeconds: 0 })
    if (!Array.isArray(raw?.feed)) throw new Error('Bluesky did not answer with a feed — try again later')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    if (params.query) {
      throw new Error(
        'Bluesky keyword search needs an authenticated session, which this connector does not hold. Pass a channel (a handle) for that account\'s posts, or omit both for the Discover feed.'
      )
    }
    const channel = params.channel ?? conn?.meta?.channel ?? ''
    const raw = await openSocialJson<BskyFeedResponse>('Bluesky', blueskyFeedUrl({ channel, limit: params.limit }))
    return mapBlueskyPosts(raw, { limit: params.limit })
  },
  // Bluesky is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Bluesky is a social connector — read posts with ctx.data.feed({ provider: "bluesky" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Bluesky is a social connector — read posts with ctx.data.feed({ provider: "bluesky" }), not history()/subscribe().'
    )
    return () => {}
  }
}
