// Facebook and Instagram (Meta Graph API, the user's own access token), Home
// Assistant (long-lived token on the user's public URL), CoinGecko (keyless or
// a Demo/Pro key) and DefiLlama (keyless). All go through the shared services
// proxy (server/utils/serviceRest.ts) and are READ-ONLY there: Graph and Home
// Assistant only allow GETs, so nothing can be posted, commented, switched on
// or called. Facebook and Instagram also feed ctx.data.feed().

import type { SocialFeedParams, SocialPost } from '~/connections/contract'
import { callService, serviceRestBody, serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

const FEED_MAX = 100

function feedLimit(limit: number | undefined): number {
  return Math.min(Math.max(Math.floor(limit ?? 25), 1), FEED_MAX)
}

function unix(iso: string | undefined): number {
  const t = Date.parse(iso ?? '')
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0
}

// ---------------------------------------------------------------------------
// Instagram
// ---------------------------------------------------------------------------

export interface InstagramMedia {
  id: string
  caption?: string
  media_type?: string
  media_url?: string
  thumbnail_url?: string
  permalink?: string
  timestamp?: string
  like_count?: number
  comments_count?: number
  username?: string
}

const IG_MEDIA_FIELDS = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count,username'

export function mapInstagramMedia(m: InstagramMedia): SocialPost {
  const media = [m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url].filter((u): u is string => !!u)
  return {
    id: m.id,
    provider: 'instagram',
    handle: m.username,
    author: m.username,
    channel: m.username,
    text: m.caption ?? '',
    createdAt: unix(m.timestamp),
    url: m.permalink,
    metrics: { likes: m.like_count ?? 0, replies: m.comments_count ?? 0 },
    ...(media.length ? { media } : {})
  }
}

async function instagramFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
  if (!conn) throw new Error('Connect Instagram to read its posts')
  const user = (params.channel || 'me').trim()
  if (!/^(me|\d+)$/.test(user)) throw new Error("Instagram channel is 'me' or a numeric Instagram user id")
  const res = (await callService('instagram', conn.apiKey, conn.meta, `/${user}/media`, {
    fields: IG_MEDIA_FIELDS,
    limit: feedLimit(params.limit)
  })) as { data?: InstagramMedia[] }
  return (res.data ?? []).map(mapInstagramMedia)
}

const instagramRest = serviceRestProvider({
  id: 'instagram',
  name: 'Instagram',
  description:
    "The user's Instagram professional account (Instagram API with Instagram Login; read-only). Feed: ctx.data.feed({ provider: 'instagram', limit: 25 }) → posts with likes/comments. Profile: ctx.data.venueGet({ provider: 'instagram', path: '/me', params: { fields: 'user_id,username,followers_count,media_count' } }). Media: '/me/media' ({ fields: 'caption,timestamp,like_count,comments_count,permalink' }). Insights: '/<media-id>/insights' ({ metric: 'reach,saved,shares' }), '/me/insights' ({ metric: 'reach', period: 'day' }).",
  ping: { path: '/me', params: { fields: 'user_id,username' } }
})

export const instagram: MarketProvider = { ...instagramRest, fetchFeed: instagramFeed }

// ---------------------------------------------------------------------------
// Facebook (Pages)
// ---------------------------------------------------------------------------

export interface FacebookPost {
  id: string
  message?: string
  story?: string
  created_time?: string
  permalink_url?: string
  full_picture?: string
  from?: { name?: string; id?: string }
  shares?: { count?: number }
  reactions?: { summary?: { total_count?: number } }
  comments?: { summary?: { total_count?: number } }
}

const FB_POST_FIELDS =
  'id,message,story,created_time,permalink_url,full_picture,from,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)'

export function mapFacebookPost(p: FacebookPost, channel: string): SocialPost {
  return {
    id: p.id,
    provider: 'facebook',
    author: p.from?.name,
    channel,
    text: p.message ?? p.story ?? '',
    createdAt: unix(p.created_time),
    url: p.permalink_url,
    metrics: {
      likes: p.reactions?.summary?.total_count ?? 0,
      replies: p.comments?.summary?.total_count ?? 0,
      reposts: p.shares?.count ?? 0
    },
    ...(p.full_picture ? { media: [p.full_picture] } : {})
  }
}

async function facebookFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
  if (!conn) throw new Error('Connect Facebook to read Page posts')
  const page = (params.channel || conn.meta?.pageId || 'me').trim()
  if (!/^(me|\d+|[A-Za-z0-9.]+)$/.test(page)) throw new Error('Facebook channel is a Page id or username')
  const res = (await callService('facebook', conn.apiKey, conn.meta, `/${page}/posts`, {
    fields: FB_POST_FIELDS,
    limit: feedLimit(params.limit)
  })) as { data?: FacebookPost[] }
  return (res.data ?? []).map((p) => mapFacebookPost(p, page))
}

const facebookRest = serviceRestProvider({
  id: 'facebook',
  name: 'Facebook',
  description:
    "Facebook Pages through the Graph API with the user's own access token (a Page token, or a user token with pages_read_engagement; read-only). Feed: ctx.data.feed({ provider: 'facebook', channel: '<pageId>', limit: 25 }) → posts with reactions/comments/shares. Raw Graph GETs: ctx.data.venueGet({ provider: 'facebook', path: '/me/accounts' }) (the Pages you manage), '/<pageId>' ({ fields: 'name,followers_count,fan_count' }), '/<pageId>/insights' ({ metric: 'page_impressions_unique', period: 'day' }), '/<igBusinessId>/media' for an Instagram account linked to a Page.",
  ping: { path: '/me', params: { fields: 'id,name' } }
})

export const facebook: MarketProvider = { ...facebookRest, fetchFeed: facebookFeed }

// ---------------------------------------------------------------------------
// Home Assistant
// ---------------------------------------------------------------------------

/** Home Assistant answers its root with { message: 'API running.' }. */
export function checkHomeAssistantPing(data: unknown): void {
  const msg = (data as { message?: unknown } | null)?.message
  if (msg !== 'API running.') throw new Error('That URL did not answer like a Home Assistant instance (/api/)')
}

export const homeAssistant: MarketProvider = serviceRestProvider({
  id: 'home_assistant',
  name: 'Home Assistant',
  description:
    "The user's Home Assistant (read-only REST API on its public URL; local-network addresses cannot be reached from the cloud). Every entity: ctx.data.venueGet({ provider: 'home_assistant', path: '/api/states' }) → [{ entity_id, state, attributes, last_changed }]. One entity: '/api/states/sensor.power'. History: '/api/history/period/<ISO start>' ({ filter_entity_id: 'sensor.power', end_time }). Logbook: '/api/logbook/<ISO start>'. Calendars: '/api/calendars/<entity>' ({ start, end }). Switching devices or calling services is not possible.",
  ping: { path: '/api/' },
  checkPingResponse: checkHomeAssistantPing
})

// ---------------------------------------------------------------------------
// CoinGecko and DefiLlama (keyless reads)
// ---------------------------------------------------------------------------

/** A keyless-capable services venue: connecting needs no key, the ping still
 *  proves the host answers. */
function keyless(p: MarketProvider, id: string, ping: { path: string; params?: Record<string, string | number> }): MarketProvider {
  return {
    ...p,
    requiresKey: false,
    // No stored connection is needed: read with an empty key (public tier).
    restGet: (params, conn) => p.restGet!(params, conn ?? { providerId: id, apiKey: '', meta: {} }),
    async validate({ apiKey, meta }): Promise<ValidateResult> {
      const body = serviceRestBody(apiKey ?? '', meta, ping.path, ping.params)
      await $fetch('/api/connections/services', { method: 'POST', body: { ...body, service: id } })
      return {}
    }
  }
}

export const coingecko: MarketProvider = keyless(
  serviceRestProvider({
    id: 'coingecko',
    name: 'CoinGecko',
    description:
      "CoinGecko crypto market data (keyless, or with a Demo/Pro key for higher limits). Prices: ctx.data.venueGet({ provider: 'coingecko', path: '/api/v3/simple/price', params: { ids: 'bitcoin,ethereum', vs_currencies: 'usd', include_24hr_change: 'true' } }). Markets: '/api/v3/coins/markets' ({ vs_currency: 'usd', order: 'market_cap_desc', per_page: 100 }). History: '/api/v3/coins/<id>/market_chart' ({ vs_currency: 'usd', days: 30 }) → prices [[ms, price]]; OHLC: '/api/v3/coins/<id>/ohlc' ({ vs_currency: 'usd', days: 7 }). Trending: '/api/v3/search/trending'. Global: '/api/v3/global'. Coin ids come from '/api/v3/search' ({ query }).",
    ping: { path: '/api/v3/ping' }
  }),
  'coingecko',
  { path: '/api/v3/ping' }
)

export const defillama: MarketProvider = keyless(
  serviceRestProvider({
    id: 'defillama',
    name: 'DefiLlama',
    description:
      "DefiLlama DeFi data (keyless). TVL: ctx.data.venueGet({ provider: 'defillama', path: '/protocols' }) (every protocol), '/protocol/aave' (history), '/v2/chains', '/v2/historicalChainTvl/Ethereum'. DEX volume and fees: '/overview/dexs' ({ excludeTotalDataChart: 'true' }), '/overview/fees'. Token prices: '/coins/prices/current/ethereum:0xA0b8…,coingecko:bitcoin' → coins{ price, symbol, decimals }; history '/coins/chart/<coins>' ({ period: '1d', span: 30 }). Stablecoins: '/stablecoins/stablecoins' ({ includePrices: 'true' }). Yields: '/yields/pools'. The /coins, /stablecoins and /yields prefixes route to DefiLlama's own hosts.",
    ping: { path: '/v2/chains' }
  }),
  'defillama',
  { path: '/coins/prices/current/coingecko:bitcoin' }
)

export const SOCIAL_HOME_CRYPTO_PROVIDERS = { facebook, instagram, home_assistant: homeAssistant, coingecko, defillama }
