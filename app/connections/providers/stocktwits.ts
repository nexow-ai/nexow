// StockTwits — read the message stream for a ticker (cashtag) or the trending
// stream via the public StockTwits API v2. A SOCIAL connector (kind=social) with
// an unusually market-shaped feed: every message is tagged with the tickers it
// discusses and (often) a Bullish/Bearish sentiment label, which makes it the
// natural companion to a price chart. A widget reads it with
// ctx.data.feed({ provider: 'stocktwits', channel: 'AAPL' }) — one symbol's
// stream (crypto uses the .X suffix, e.g. BTC.X) — or
// ctx.data.feed({ provider: 'stocktwits' }) — trending messages site-wide.
//
// KEYLESS: the public streams need no token, so connecting stores no
// credential. The API is not CORS-open to our origin, so reads go through the
// shared guarded open-HTTP proxy (/api/connections/http) — no per-venue Nitro
// route. The message mapper below is pure and unit-tested.

import type { Candle, DataParams, SocialFeedParams, SocialMetrics, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, isoToEpochSeconds, openSocialJson } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). Stream endpoints return
// `{ symbol?, messages: [message] }`; the raw shape below covers only the
// fields we read.
// ---------------------------------------------------------------------------

interface StUser {
  username?: string
  name?: string
}

interface StMessage {
  id?: number | string
  body?: string
  created_at?: string
  user?: StUser
  symbols?: { symbol?: string }[]
  likes?: { total?: number }
  entities?: { sentiment?: { basic?: string } | null }
}

interface StStreamResponse {
  symbol?: { symbol?: string }
  messages?: StMessage[]
}

/** Map a stream response to SocialPosts: StockTwits already returns newest
 *  first, so we keep its order and cap to `limit`. A message's Bullish/Bearish
 *  sentiment tag (when the author set one) is prefixed to the text so feed
 *  widgets can read it without a schema extension. */
export function mapStocktwitsMessages(
  raw: StStreamResponse | null | undefined,
  opts: { limit?: number } = {}
): SocialPost[] {
  const messages = Array.isArray(raw?.messages) ? raw!.messages! : []
  const streamSymbol = raw?.symbol?.symbol
  const posts: SocialPost[] = []
  for (const m of messages) {
    if (!m || m.id == null) continue
    const id = String(m.id)
    const username = m.user?.username
    const sentiment = m.entities?.sentiment?.basic
    const post: SocialPost = {
      id,
      provider: 'stocktwits',
      author: m.user?.name || username || undefined,
      handle: username || undefined,
      channel: streamSymbol ?? m.symbols?.[0]?.symbol ?? undefined,
      text: sentiment ? `[${sentiment}] ${m.body ?? ''}` : (m.body ?? ''),
      createdAt: isoToEpochSeconds(m.created_at),
      url: username ? `https://stocktwits.com/${username}/message/${id}` : undefined
    }
    const metrics: SocialMetrics = {}
    if (typeof m.likes?.total === 'number') metrics.likes = m.likes.total
    if (Object.keys(metrics).length) post.metrics = metrics
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit, 25, 30))
}

/** Strip '$' cashtag prefix / whitespace and uppercase a symbol input. */
export function normalizeCashtag(channel: string | undefined | null): string {
  return (channel ?? '').trim().replace(/^\$+/, '').toUpperCase()
}

/** The stream URL a feed request resolves to (pure, for tests): one symbol's
 *  stream when `channel` is set, else the trending stream. The API caps a page
 *  at 30 messages. */
export function stocktwitsFeedUrl(params: { channel?: string; limit?: number }): string {
  const limit = clampFeedLimit(params.limit, 25, 30)
  const base = 'https://api.stocktwits.com/api/2/streams'
  const symbol = normalizeCashtag(params.channel)
  if (symbol) return `${base}/symbol/${encodeURIComponent(symbol)}.json?limit=${limit}`
  return `${base}/trending.json?limit=${limit}`
}

export const stocktwits: MarketProvider = {
  id: 'stocktwits',
  name: 'StockTwits',
  description:
    'Investor social network, read through the public StockTwits API. A SOCIAL connector whose posts are tagged with tickers and Bullish/Bearish sentiment: read one symbol\'s stream with ctx.data.feed({ provider: "stocktwits", channel: "AAPL" }) (crypto uses the .X suffix, e.g. "BTC.X") or trending messages with ctx.data.feed({ provider: "stocktwits" }). Keyless — no credential to add.',
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate() {
    // Keyless: the connect-time check just proves the public stream API is
    // reachable through the proxy.
    const raw = await openSocialJson<StStreamResponse>('StockTwits', stocktwitsFeedUrl({ limit: 1 }), {
      cacheSeconds: 0
    })
    if (!Array.isArray(raw?.messages)) throw new Error('StockTwits did not answer with messages — try again later')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    const channel = params.channel ?? conn?.meta?.channel ?? ''
    const raw = await openSocialJson<StStreamResponse>(
      'StockTwits',
      stocktwitsFeedUrl({ channel, limit: params.limit })
    )
    return mapStocktwitsMessages(raw, { limit: params.limit })
  },
  // StockTwits is not a candle source; the two market methods exist only to
  // satisfy the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'StockTwits is a social connector — read posts with ctx.data.feed({ provider: "stocktwits" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'StockTwits is a social connector — read posts with ctx.data.feed({ provider: "stocktwits" }), not history()/subscribe().'
    )
    return () => {}
  }
}
