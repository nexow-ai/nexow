// Lemmy — read a fediverse instance's hot posts, one community's posts, or a
// keyword search via the public Lemmy REST API (v3). A SOCIAL connector
// (kind=social): it serves a FEED of posts, not candles, so it implements the
// optional `fetchFeed` capability, and a widget reads it with
// ctx.data.feed({ provider: 'lemmy' }) — the instance's hot posts —
// ctx.data.feed({ provider: 'lemmy', query: 'bitcoin' }) — a post search — or
// ctx.data.feed({ provider: 'lemmy', channel: 'technology' }) — one community.
//
// KEYLESS: the read endpoints need no token on open instances, so connecting
// stores no credential — only which INSTANCE to read (defaults to lemmy.world;
// like Mastodon the fediverse is many servers, so the instance is the one piece
// of connect-time configuration). Reads go through the shared guarded open-HTTP
// proxy (/api/connections/http) — no per-venue Nitro route. The post mapper
// below is pure and unit-tested.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, isoToEpochSeconds, normalizeHandle, openSocialJson } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). /post/list returns `{ posts: [view] }`
// and /search returns `{ posts: [view], comments, communities, users }` — the
// same post-view shape either way, so one mapper covers both. Each view nests
// `post` (the content), `creator` (the author), `community` and `counts`
// (engagement); the raw shapes below cover only the fields we read.
// ---------------------------------------------------------------------------

interface LemmyCreator {
  name?: string
  display_name?: string
  actor_id?: string
}

interface LemmyCommunity {
  name?: string
  title?: string
}

interface LemmyPost {
  id?: number
  name?: string
  body?: string
  url?: string
  ap_id?: string
  published?: string
  thumbnail_url?: string
}

interface LemmyCounts {
  comments?: number
  score?: number
  upvotes?: number
}

interface LemmyPostView {
  post?: LemmyPost
  creator?: LemmyCreator
  community?: LemmyCommunity
  counts?: LemmyCounts
}

interface LemmyListResponse {
  posts?: LemmyPostView[]
}

/** A federated author handle: 'name@instance' when the creator is remote (their
 *  actor_id names another instance), else the bare name. */
function creatorHandle(creator: LemmyCreator | undefined): string | undefined {
  const name = creator?.name
  if (!name) return undefined
  const actor = creator.actor_id
  if (!actor) return name
  try {
    return `${name}@${new URL(actor).hostname}`
  } catch {
    return name
  }
}

/** Map a post-list / search response to SocialPosts: Lemmy already returns them
 *  in the requested sort order, so we keep it and cap to `limit`. Tolerates a
 *  nullish/partial body ([]). */
export function mapLemmyPosts(raw: LemmyListResponse | null | undefined, opts: { limit?: number } = {}): SocialPost[] {
  const views = Array.isArray(raw?.posts) ? raw!.posts! : []
  const posts: SocialPost[] = []
  for (const view of views) {
    const p = view?.post
    if (!p || p.id == null) continue
    // A link post carries its target in `url`; a text post carries `body`. Keep
    // the title first either way so a feed reads sensibly.
    const text = [p.name ?? '', p.body ?? p.url ?? ''].filter(Boolean).join('\n\n')
    const community = view.community?.name
    const post: SocialPost = {
      id: String(p.id),
      provider: 'lemmy',
      author: view.creator?.display_name || view.creator?.name || undefined,
      handle: creatorHandle(view.creator),
      channel: community ? `c/${community}` : undefined,
      text,
      createdAt: isoToEpochSeconds(p.published),
      // ap_id is the canonical federated permalink (it points at the ORIGIN
      // instance, which is where the discussion actually lives).
      url: p.ap_id || undefined
    }
    const metrics: SocialMetrics = {}
    if (typeof view.counts?.upvotes === 'number') metrics.likes = view.counts.upvotes
    else if (typeof view.counts?.score === 'number') metrics.likes = view.counts.score
    if (typeof view.counts?.comments === 'number') metrics.replies = view.counts.comments
    if (Object.keys(metrics).length) post.metrics = metrics
    if (p.thumbnail_url) post.media = [p.thumbnail_url]
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit, 25, 50))
}

/** Normalize an instance input ('lemmy.world', 'https://lemm.ee/') to a bare
 *  hostname; empty falls back to lemmy.world. */
export function normalizeLemmyInstance(instance: string | undefined | null): string {
  const raw = (instance ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  return raw || 'lemmy.world'
}

/** Strip 'c/' / '/c/' / '@' prefixes from a community input. A community may be
 *  federated ('technology@lemmy.world'), which the API accepts as-is. */
export function normalizeCommunity(channel: string | undefined | null): string {
  return normalizeHandle((channel ?? '').trim().replace(/^\/?c\//i, ''))
}

/** The public URL a feed request resolves to (pure, for tests): post search when
 *  `query` is set, a community listing when `channel` is set, else the
 *  instance's hot posts. */
export function lemmyFeedUrl(params: { instance?: string; query?: string; channel?: string; limit?: number }): string {
  const limit = clampFeedLimit(params.limit, 25, 50)
  const host = normalizeLemmyInstance(params.instance)
  if (params.query) {
    return `https://${host}/api/v3/search?q=${encodeURIComponent(params.query)}&limit=${limit}&type_=Posts&sort=New`
  }
  const community = normalizeCommunity(params.channel)
  if (community) {
    return `https://${host}/api/v3/post/list?limit=${limit}&sort=Hot&community_name=${encodeURIComponent(community)}`
  }
  return `https://${host}/api/v3/post/list?limit=${limit}&sort=Hot`
}

export const lemmy: MarketProvider = {
  id: 'lemmy',
  name: 'Lemmy',
  description:
    'Federated link-aggregator communities (the fediverse\'s Reddit), read through the public Lemmy API of the instance you choose (defaults to lemmy.world). A SOCIAL connector, not a market feed: read hot posts with ctx.data.feed({ provider: "lemmy" }), search with ctx.data.feed({ provider: "lemmy", query: "..." }), or read one community with ({ channel: "technology" }). Keyless — no credential to add.',
  requiresKey: false,
  fields: [
    {
      key: 'instance',
      label: 'Instance',
      type: 'text',
      placeholder: 'lemmy.world (optional)',
      optional: true
    }
  ],
  scopes: ['data'],
  multiAccount: false,
  async validate({ meta }) {
    // Keyless: the connect-time check proves the CHOSEN instance answers its
    // post list through the proxy — a typo'd instance, or one that gates
    // unauthenticated reads, fails here at connect time rather than inside every
    // widget later.
    const url = lemmyFeedUrl({ instance: meta?.instance, limit: 1 })
    const raw = await openSocialJson<LemmyListResponse>('Lemmy', url, { cacheSeconds: 0 })
    if (!Array.isArray(raw?.posts)) {
      throw new Error(`${normalizeLemmyInstance(meta?.instance)} did not answer with posts`)
    }
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    const channel = params.channel ?? conn?.meta?.channel ?? ''
    const raw = await openSocialJson<LemmyListResponse>(
      'Lemmy',
      lemmyFeedUrl({ instance: conn?.meta?.instance, query: params.query, channel, limit: params.limit })
    )
    return mapLemmyPosts(raw, { limit: params.limit })
  },
  // Lemmy is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Lemmy is a social connector — read posts with ctx.data.feed({ provider: "lemmy" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Lemmy is a social connector — read posts with ctx.data.feed({ provider: "lemmy" }), not history()/subscribe().'
    )
    return () => {}
  }
}
