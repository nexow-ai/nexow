// YouTube — search videos or read a channel's uploads via the YouTube Data API
// v3. Like Telegram this is a SOCIAL connector (kind=social): it serves a FEED of
// videos, not candles, so it implements the optional `fetchFeed` capability
// instead of meaningful fetchHistory/subscribe, and a widget reads from it with
// ctx.data.feed({ provider: 'youtube', query: '...' }) or ({ channel: 'UC...' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/youtube. The Data API keys every call with a `key` query param
// that must never reach the browser-run widget, so there is no browser-direct
// toggle (see DIRECT_BLOCKED_VENUES). The search mapper below is pure and
// unit-tested; the network lives in the proxy.

import type { Candle, DataParams, SocialFeedParams, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, normalizeHandle, socialProxy } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). search.list returns
// `{ items: [{ id: { videoId }, snippet: {...} }] }`. We normalize each search
// result into a SocialPost; the raw shapes below cover only the fields we read.
// ---------------------------------------------------------------------------

interface YtThumbnail {
  url?: string
}

interface YtThumbnails {
  default?: YtThumbnail
  medium?: YtThumbnail
  high?: YtThumbnail
}

interface YtSnippet {
  title?: string
  description?: string
  channelTitle?: string
  channelId?: string
  publishedAt?: string
  thumbnails?: YtThumbnails
}

interface YtItem {
  id?: { videoId?: string }
  snippet?: YtSnippet
}

interface YtSearchResponse {
  items?: YtItem[]
}

/** Parse an ISO-8601 timestamp to unix SECONDS. 0 when absent or unparseable —
 *  never Date.now, so a missing publishedAt stays deterministic. */
function toEpochSeconds(iso: string | undefined): number {
  if (!iso) return 0
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000)
}

/** Map a search.list response to SocialPosts, capped to `limit`. The API already
 *  returns newest-first when order=date, so no re-sort. Items without a videoId
 *  (channel/playlist hits) are skipped. Tolerates a nullish/failed body ([]). */
export function mapYouTubeSearch(
  raw: YtSearchResponse | null | undefined,
  opts: { limit?: number } = {}
): SocialPost[] {
  const items = Array.isArray(raw?.items) ? raw!.items! : []
  const posts: SocialPost[] = []
  for (const item of items) {
    const videoId = item?.id?.videoId
    if (!videoId) continue
    const snippet = item.snippet ?? {}
    const thumbs = snippet.thumbnails ?? {}
    const media = [thumbs.high?.url ?? thumbs.medium?.url ?? thumbs.default?.url].filter(Boolean) as string[]
    const post: SocialPost = {
      id: videoId,
      provider: 'youtube',
      author: snippet.channelTitle || undefined,
      handle: snippet.channelId || undefined,
      channel: snippet.channelTitle || undefined,
      text: snippet.title ?? '',
      createdAt: toEpochSeconds(snippet.publishedAt),
      url: `https://www.youtube.com/watch?v=${videoId}`
    }
    if (media.length) post.media = media
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit, 10, 50))
}

async function ytCall(apiKey: string, path: string, params: Record<string, unknown> = {}): Promise<unknown> {
  return socialProxy('youtube', { apiKey, path, params })
}

export const youtube: MarketProvider = {
  id: 'youtube',
  name: 'YouTube',
  description:
    'Video platform, read through the YouTube Data API v3. A SOCIAL connector, not a market feed: search videos or read a channel\'s uploads with ctx.data.feed({ provider: "youtube", query: "..." }) or ({ channel: "UC..." }). Add a Google API key with YouTube Data API v3 access.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // videos.list?chart=mostPopular is the canonical cheap key check: a bad key or
    // one without Data API v3 access errors (surfaced by the proxy); a working key
    // returns an `items` array.
    const res = (await ytCall(apiKey, '/videos', {
      part: 'id',
      chart: 'mostPopular',
      maxResults: 1
    })) as { items?: unknown[] }
    if (!Array.isArray(res?.items)) {
      throw new Error('YouTube API key is invalid or lacks Data API v3 access')
    }
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    if (!conn) throw new Error('Connect YouTube to read videos')
    // YouTube caps search.list at maxResults=50; clamp to that.
    const limit = clampFeedLimit(params.limit, 10, 50)
    const search: Record<string, unknown> = { part: 'snippet', type: 'video', maxResults: limit, order: 'date' }
    if (params.query) {
      search.q = params.query
    } else {
      const channel = params.channel ?? conn.meta?.channel ?? ''
      if (!channel) throw new Error('Pass a query or a channel id (UC...) to read from YouTube')
      // Keep the channel id as-is (a UC... id); only strip a stray leading '@'.
      search.channelId = normalizeHandle(channel)
    }
    const raw = (await ytCall(conn.apiKey, '/search', search)) as YtSearchResponse
    return mapYouTubeSearch(raw, { limit: params.limit })
  },
  // YouTube is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'YouTube is a social connector — read videos with ctx.data.feed({ provider: "youtube" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'YouTube is a social connector — read videos with ctx.data.feed({ provider: "youtube" }), not history()/subscribe().'
    )
    return () => {}
  }
}
