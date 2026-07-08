// Spotify — read the music catalog (new releases + track search) via the Spotify
// Web API. Like the other social connectors this is kind=social: it serves a FEED
// of music items (mapped onto SocialPost), not candles, so it implements
// `fetchFeed` and a widget reads it with ctx.data.feed({ provider: 'spotify' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/spotify. Spotify auth is OAuth2 client-credentials — a Client
// ID + Client Secret are exchanged server-side for a short-lived bearer token — so
// the secret never reaches the browser-run widget (see DIRECT_BLOCKED_VENUES). The
// connection stores the Client ID as apiKey and the Client Secret as meta.secret
// (see toRuntimeConn). The catalog mapper below is pure and unit-tested.

import type { Candle, DataParams, SocialFeedParams, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, socialProxy } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). Track search returns
// `{ tracks: { items: [track] } }` and new-releases returns
// `{ albums: { items: [album] } }`. We normalize both into SocialPosts; the raw
// shapes below cover only the fields we read.
// ---------------------------------------------------------------------------

interface SpImage {
  url?: string
}

interface SpArtist {
  name?: string
}

interface SpAlbum {
  name?: string
  images?: SpImage[]
  release_date?: string
}

interface SpItem {
  id?: string
  name?: string
  artists?: SpArtist[]
  external_urls?: { spotify?: string }
  images?: SpImage[]
  album?: SpAlbum
  release_date?: string
}

interface SpResponse {
  tracks?: { items?: SpItem[] }
  albums?: { items?: SpItem[] }
}

/** Parse a Spotify `release_date` to unix seconds (UTC). Spotify's
 *  `release_date_precision` yields year ('2024'), month ('2024-03'), or day
 *  ('2024-03-15') strings; pad the shorter ones to a full UTC midnight so none is
 *  reinterpreted as local time. 0 when absent or unparseable. No Date.now. */
export function spotifyReleaseToEpoch(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0
  const s = raw.trim()
  const iso = s.length === 4 ? `${s}-01-01T00:00:00Z` : s.length === 7 ? `${s}-01T00:00:00Z` : `${s}T00:00:00Z`
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0
}

function mapItem(item: SpItem): SocialPost | null {
  if (!item?.id) return null
  const artists = (item.artists ?? []).map((a) => a.name).filter(Boolean) as string[]
  const images = item.images ?? item.album?.images ?? []
  const releaseDate = item.release_date ?? item.album?.release_date
  return {
    id: item.id,
    provider: 'spotify',
    author: artists.length ? artists.join(', ') : undefined,
    channel: item.album?.name || undefined,
    text: item.name ?? '',
    createdAt: spotifyReleaseToEpoch(releaseDate),
    url: item.external_urls?.spotify,
    ...(images[0]?.url ? { media: [images[0].url] } : {})
  }
}

/** Map a Spotify search or new-releases response to SocialPosts, capped to
 *  `limit`. Reads whichever of tracks/albums is present. Tolerates a nullish/failed
 *  body ([]). Does not re-sort — Spotify returns a sensible order per endpoint. */
export function mapSpotify(raw: SpResponse | null | undefined, opts: { limit?: number } = {}): SocialPost[] {
  const items = raw?.tracks?.items ?? raw?.albums?.items ?? []
  const posts: SocialPost[] = []
  for (const item of items) {
    const post = mapItem(item)
    if (post) posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit, 20, 50))
}

function spCall(clientId: string, clientSecret: string, path: string, params: Record<string, unknown> = {}): Promise<unknown> {
  return socialProxy('spotify', { clientId, clientSecret, path, params })
}

export const spotify: MarketProvider = {
  id: 'spotify',
  name: 'Spotify',
  description:
    'Music streaming catalog, read through the Spotify Web API. A SOCIAL connector, not a market feed: search tracks or read new releases with ctx.data.feed({ provider: "spotify", query }). Authenticated with a Client ID + Client Secret from the Spotify developer dashboard (app-only, read-only).',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const secret = meta.secret ?? ''
    if (!apiKey || !secret) throw new Error('Spotify needs both a Client ID and a Client Secret')
    // A cheap authenticated read proves the client-credentials token mints and works.
    const res = (await spCall(apiKey, secret, '/browse/new-releases', { limit: 1 })) as SpResponse
    if (!res?.albums) throw new Error('Spotify Client ID / Secret is invalid')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    if (!conn) throw new Error('Connect Spotify to read music')
    const secret = conn.meta?.secret ?? ''
    const limit = clampFeedLimit(params.limit, 20, 50)
    const raw = params.query
      ? ((await spCall(conn.apiKey, secret, '/search', { q: params.query, type: 'track', limit })) as SpResponse)
      : ((await spCall(conn.apiKey, secret, '/browse/new-releases', { limit })) as SpResponse)
    return mapSpotify(raw, { limit })
  },
  // Spotify is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Spotify is a social connector — read music with ctx.data.feed({ provider: "spotify" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Spotify is a social connector — read music with ctx.data.feed({ provider: "spotify" }), not history()/subscribe().'
    )
    return () => {}
  }
}
