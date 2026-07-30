// DEV.to — read the latest developer articles, one tag's articles, or one
// author's articles via the public Forem API v1. A SOCIAL connector
// (kind=social): it serves a FEED of posts, not candles, so it implements the
// optional `fetchFeed` capability, and a widget reads it with
// ctx.data.feed({ provider: 'devto' }) — the latest articles —
// ctx.data.feed({ provider: 'devto', query: 'rust' }) — one tag — or
// ctx.data.feed({ provider: 'devto', channel: 'ben' }) — one author.
//
// KEYLESS: the published-article endpoints need no token (an API key only
// unlocks a user's own drafts, which this read-only connector does not touch),
// so connecting stores no credential. Reads go through the shared guarded
// open-HTTP proxy (/api/connections/http) — no per-venue Nitro route. The
// article mapper below is pure and unit-tested.
//
// `query` IS A TAG, NOT FULL TEXT. The public API exposes no full-text search —
// only `tag=`, `username=` and `top=` filters — so a query is matched as a tag
// (lowercased, '#' stripped). That is the honest reading of what the platform
// serves; the venue still advertises `social search` because tag lookup is the
// keyword-shaped surface a widget author expects to reach.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, isoToEpochSeconds, normalizeHandle, openSocialJson } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). /api/articles returns a bare ARRAY of
// articles; the raw shape below covers only the fields we read.
// ---------------------------------------------------------------------------

interface DevtoUser {
  name?: string
  username?: string
}

interface DevtoArticle {
  id?: number
  title?: string
  description?: string
  url?: string
  published_at?: string
  published_timestamp?: string
  comments_count?: number
  public_reactions_count?: number
  positive_reactions_count?: number
  cover_image?: string | null
  tag_list?: string[] | string
  user?: DevtoUser
}

/** The article's tags as a normalized array — the API returns `tag_list` as an
 *  array on the list endpoint but as a comma-joined string on some responses. */
function tagsOf(article: DevtoArticle): string[] {
  const raw = article.tag_list
  if (Array.isArray(raw)) return raw.filter(Boolean)
  if (typeof raw === 'string') return raw.split(',').map((t) => t.trim()).filter(Boolean)
  return []
}

/** Map an articles response to SocialPosts: DEV.to already returns newest first,
 *  so we keep its order and cap to `limit`. Tolerates a nullish/non-array body. */
export function mapDevtoArticles(
  raw: DevtoArticle[] | null | undefined,
  opts: { limit?: number } = {}
): SocialPost[] {
  const articles = Array.isArray(raw) ? raw : []
  const posts: SocialPost[] = []
  for (const a of articles) {
    if (!a || a.id == null) continue
    const tags = tagsOf(a)
    const text = [a.title ?? '', a.description ?? '', tags.length ? tags.map((t) => `#${t}`).join(' ') : '']
      .filter(Boolean)
      .join('\n\n')
    const post: SocialPost = {
      id: String(a.id),
      provider: 'devto',
      author: a.user?.name || a.user?.username || undefined,
      handle: a.user?.username || undefined,
      channel: tags[0] ? `#${tags[0]}` : undefined,
      text,
      createdAt: isoToEpochSeconds(a.published_at ?? a.published_timestamp),
      url: a.url || undefined
    }
    const metrics: SocialMetrics = {}
    const reactions = a.public_reactions_count ?? a.positive_reactions_count
    if (typeof reactions === 'number') metrics.likes = reactions
    if (typeof a.comments_count === 'number') metrics.replies = a.comments_count
    if (Object.keys(metrics).length) post.metrics = metrics
    if (a.cover_image) post.media = [a.cover_image]
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit, 25, 100))
}

/** Normalize a tag: strip '#' and whitespace, lowercase (DEV.to tags are all
 *  lowercase and the filter is case-sensitive). */
export function normalizeDevtoTag(query: string | undefined | null): string {
  return (query ?? '').trim().replace(/^#+/, '').toLowerCase()
}

/** The public URL a feed request resolves to (pure, for tests): a tag listing
 *  when `query` is set, an author listing when `channel` is set, else the
 *  latest articles. */
export function devtoFeedUrl(params: { query?: string; channel?: string; limit?: number }): string {
  const limit = clampFeedLimit(params.limit, 25, 100)
  const base = `https://dev.to/api/articles?per_page=${limit}`
  const tag = normalizeDevtoTag(params.query)
  if (tag) return `${base}&tag=${encodeURIComponent(tag)}`
  const user = normalizeHandle(params.channel)
  if (user) return `${base}&username=${encodeURIComponent(user)}`
  return base
}

export const devto: MarketProvider = {
  id: 'devto',
  name: 'DEV Community',
  description:
    'Developer community (DEV.to), read through the public Forem API. A SOCIAL connector, not a market feed: read the latest articles with ctx.data.feed({ provider: "devto" }), one tag with ctx.data.feed({ provider: "devto", query: "rust" }), or one author with ({ channel: "username" }). Keyless — no credential to add. Note `query` is matched as a TAG; the public API has no full-text search.',
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate() {
    // Keyless: the connect-time check just proves the public articles API is
    // reachable through the proxy.
    const raw = await openSocialJson<DevtoArticle[]>('DEV Community', devtoFeedUrl({ limit: 1 }), { cacheSeconds: 0 })
    if (!Array.isArray(raw)) throw new Error('DEV Community did not answer with articles — try again later')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    const channel = params.channel ?? conn?.meta?.channel ?? ''
    const raw = await openSocialJson<DevtoArticle[]>(
      'DEV Community',
      devtoFeedUrl({ query: params.query, channel, limit: params.limit })
    )
    return mapDevtoArticles(raw, { limit: params.limit })
  },
  // DEV.to is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'DEV Community is a social connector — read articles with ctx.data.feed({ provider: "devto" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'DEV Community is a social connector — read articles with ctx.data.feed({ provider: "devto" }), not history()/subscribe().'
    )
    return () => {}
  }
}
