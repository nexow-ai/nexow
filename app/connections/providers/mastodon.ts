// Mastodon — read an instance's trending statuses, a hashtag timeline, or one
// account's posts via the public Mastodon REST API. A SOCIAL connector
// (kind=social): it serves a FEED of statuses, not candles, so it implements
// the optional `fetchFeed` capability, and a widget reads it with
// ctx.data.feed({ provider: 'mastodon' }) — what's trending on the instance —
// ctx.data.feed({ provider: 'mastodon', query: '#fintech' }) — a hashtag
// timeline — or ctx.data.feed({ provider: 'mastodon', channel: '@user' }) —
// one account's posts.
//
// THE DEFAULT IS TRENDS, NOT THE PUBLIC TIMELINE. `/api/v1/timelines/public` is
// the obvious default and the one every tutorial shows, but verified against the
// live API on 2026-07-29 both mastodon.social and mastodon.online answer it with
// 422 `{"error":"This method requires an authenticated user"}` — recent Mastodon
// releases gate unauthenticated timeline reads by default. `/api/v1/trends/statuses`
// is still public on those instances, carries the same status shape, and is a
// better "show me this instance" feed anyway.
//
// KEYLESS: the public timeline endpoints need no token on open instances, so
// connecting stores no credential — only which INSTANCE to read (defaults to
// mastodon.social; the fediverse is many servers, so the instance is the one
// piece of connect-time configuration). Reads go through the shared guarded
// open-HTTP proxy (/api/connections/http) — no per-venue Nitro route. The
// status mapper below is pure and unit-tested; statuses carry their text as
// HTML, so a small tag-stripper normalizes it to plain text.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, isoToEpochSeconds, normalizeHandle, openSocialJson } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). Timeline endpoints return `[status]`;
// the raw shape below covers only the fields we read.
// ---------------------------------------------------------------------------

interface MastodonAccount {
  username?: string
  acct?: string
  display_name?: string
}

interface MastodonStatus {
  id?: string
  created_at?: string
  /** Status body — HTML, not plain text. */
  content?: string
  url?: string
  account?: MastodonAccount
  favourites_count?: number
  replies_count?: number
  reblogs_count?: number
  media_attachments?: { preview_url?: string; url?: string }[]
  /** Set when this status is a boost; the boosted status carries the content. */
  reblog?: MastodonStatus | null
}

/** Strip a Mastodon status body down to plain text: paragraph/line-break tags
 *  become newlines, every other tag is dropped, and the handful of entities the
 *  API emits are decoded. Exported for tests. */
export function stripMastodonHtml(html: string | undefined | null): string {
  if (!html) return ''
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim()
}

/** Map a timeline response to SocialPosts: Mastodon already returns newest
 *  first, so we keep its order and cap to `limit`. A boost maps to the BOOSTED
 *  status's content/author (that is what a reader sees), keyed by the outer id. */
export function mapMastodonStatuses(
  raw: MastodonStatus[] | null | undefined,
  opts: { limit?: number } = {}
): SocialPost[] {
  const statuses = Array.isArray(raw) ? raw : []
  const posts: SocialPost[] = []
  for (const s of statuses) {
    if (!s || s.id == null) continue
    const src = s.reblog ?? s
    const account = src.account
    const post: SocialPost = {
      id: String(s.id),
      provider: 'mastodon',
      author: account?.display_name || account?.username || undefined,
      handle: account?.acct || account?.username || undefined,
      text: stripMastodonHtml(src.content),
      createdAt: isoToEpochSeconds(src.created_at ?? s.created_at),
      url: src.url || undefined
    }
    const metrics: SocialMetrics = {}
    if (typeof src.favourites_count === 'number') metrics.likes = src.favourites_count
    if (typeof src.replies_count === 'number') metrics.replies = src.replies_count
    if (typeof src.reblogs_count === 'number') metrics.reposts = src.reblogs_count
    if (Object.keys(metrics).length) post.metrics = metrics
    const media = (src.media_attachments ?? []).map((m) => m.preview_url || m.url || '').filter(Boolean)
    if (media.length) post.media = media
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit))
}

/** Normalize an instance input ('mastodon.social', 'https://hachyderm.io/') to
 *  a bare hostname; empty/None falls back to mastodon.social. */
export function normalizeInstance(instance: string | undefined | null): string {
  const raw = (instance ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  return raw || 'mastodon.social'
}

/** The timeline URL a feed request resolves to (pure, for tests): a hashtag
 *  timeline when `query` is set (leading '#' optional), else the instance's
 *  trending statuses. Account feeds need an id lookup first — see fetchFeed. */
export function mastodonFeedUrl(params: { instance?: string; query?: string; limit?: number }): string {
  const limit = clampFeedLimit(params.limit, 20, 40)
  const host = normalizeInstance(params.instance)
  if (params.query) {
    const tag = encodeURIComponent(params.query.trim().replace(/^#+/, ''))
    return `https://${host}/api/v1/timelines/tag/${tag}?limit=${limit}`
  }
  return `https://${host}/api/v1/trends/statuses?limit=${limit}`
}

export const mastodon: MarketProvider = {
  id: 'mastodon',
  name: 'Mastodon',
  description:
    'Federated social network, read through the public Mastodon REST API of the instance you choose (defaults to mastodon.social). A SOCIAL connector, not a market feed: read what is trending with ctx.data.feed({ provider: "mastodon" }), a hashtag with ctx.data.feed({ provider: "mastodon", query: "#fintech" }), or one account with ({ channel: "@user" }). Keyless — no credential to add.',
  requiresKey: false,
  fields: [
    {
      key: 'instance',
      label: 'Instance',
      type: 'text',
      placeholder: 'mastodon.social (optional)',
      optional: true
    }
  ],
  scopes: ['data'],
  multiAccount: false,
  async validate({ meta }) {
    // Keyless: the connect-time check proves the CHOSEN instance answers its
    // trends endpoint through the proxy — a typo'd instance, or one that gates
    // unauthenticated reads, fails here at connect time instead of inside every
    // widget later.
    const url = mastodonFeedUrl({ instance: meta?.instance, limit: 1 })
    const raw = await openSocialJson<MastodonStatus[]>('Mastodon', url, { cacheSeconds: 0 })
    if (!Array.isArray(raw)) {
      throw new Error(`${normalizeInstance(meta?.instance)} did not answer with public statuses`)
    }
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    const instance = conn?.meta?.instance
    const limit = clampFeedLimit(params.limit, 20, 40)
    const channel = params.channel ?? conn?.meta?.channel ?? ''
    if (channel && !params.query) {
      // An account feed needs the account id: lookup by acct (works for both
      // local '@user' and remote '@user@other.instance' forms), then read its
      // statuses.
      const host = normalizeInstance(instance)
      const acct = normalizeHandle(channel)
      const account = await openSocialJson<{ id?: string }>(
        'Mastodon',
        `https://${host}/api/v1/accounts/lookup?acct=${encodeURIComponent(acct)}`
      )
      if (!account?.id) throw new Error(`Mastodon account not found on ${host}: ${channel}`)
      const raw = await openSocialJson<MastodonStatus[]>(
        'Mastodon',
        `https://${host}/api/v1/accounts/${encodeURIComponent(account.id)}/statuses?limit=${limit}&exclude_replies=true`
      )
      return mapMastodonStatuses(raw, { limit: params.limit })
    }
    const raw = await openSocialJson<MastodonStatus[]>(
      'Mastodon',
      mastodonFeedUrl({ instance, query: params.query, limit: params.limit })
    )
    return mapMastodonStatuses(raw, { limit: params.limit })
  },
  // Mastodon is not a candle source; the two market methods exist only to
  // satisfy the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Mastodon is a social connector — read posts with ctx.data.feed({ provider: "mastodon" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Mastodon is a social connector — read posts with ctx.data.feed({ provider: "mastodon" }), not history()/subscribe().'
    )
    return () => {}
  }
}
