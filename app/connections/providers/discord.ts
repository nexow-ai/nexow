// Discord — read messages from a server channel a bot can access, via the Discord
// REST API. Like Telegram this is a SOCIAL connector (kind=social): it serves a
// FEED of messages, not candles, so it implements the optional `fetchFeed`
// capability instead of meaningful fetchHistory/subscribe, and a widget reads from
// it with ctx.data.feed({ provider: 'discord', channel: '<channelId>' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/discord. The Discord API is not CORS-open to our origin, and the
// bot token must never reach the browser-run widget, so there is no browser-direct
// toggle (see DIRECT_BLOCKED_VENUES). The `Authorization: Bot <token>` header is set
// in the proxy, never the adapter. The message mapper below is pure and
// unit-tested; the network lives in the proxy.

import type { Candle, DataParams, SocialFeedParams, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, socialProxy } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). GET /channels/<id>/messages returns an
// ARRAY of messages newest-first; we normalize each into a SocialPost. The raw
// shapes below cover only the fields we read.
// ---------------------------------------------------------------------------

interface DiscordUser {
  id?: string
  username?: string
  global_name?: string
  bot?: boolean
}

interface DiscordAttachment {
  url?: string
}

interface DiscordReaction {
  count?: number
}

interface DiscordMessage {
  id: string
  content?: string
  timestamp?: string
  channel_id?: string
  author?: DiscordUser
  attachments?: DiscordAttachment[]
  reactions?: DiscordReaction[]
}

/** Parse a Discord ISO-8601 timestamp to unix SECONDS. 0 when absent or unparseable
 *  — never falls back to Date.now, so a bad time reads as epoch, not "just now". */
function toEpochSeconds(iso: string | undefined): number {
  if (!iso) return 0
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000)
}

function mapMessage(m: DiscordMessage): SocialPost {
  const author = m.author
  const media = Array.isArray(m.attachments)
    ? m.attachments.map((a) => a?.url).filter((u): u is string => Boolean(u))
    : []
  const post: SocialPost = {
    id: m.id,
    provider: 'discord',
    author: author?.global_name ?? author?.username,
    handle: author?.username,
    channel: m.channel_id,
    text: m.content ?? '',
    createdAt: toEpochSeconds(m.timestamp)
    // url omitted: a message link needs the guild id, which the message payload
    // doesn't carry.
  }
  if (media.length) post.media = media
  if (Array.isArray(m.reactions) && m.reactions.length) {
    post.metrics = { likes: m.reactions.reduce((sum, r) => sum + (Number(r?.count) || 0), 0) }
  }
  return post
}

/** Map a channel-messages response to SocialPosts, capped to `limit`. Discord
 *  returns messages newest-first already, so we don't re-sort. Tolerates a
 *  nullish/failed body ([]). */
export function mapDiscordMessages(
  raw: DiscordMessage[] | null | undefined,
  opts: { limit?: number } = {}
): SocialPost[] {
  const messages = Array.isArray(raw) ? raw : []
  const posts = messages.map(mapMessage)
  return posts.slice(0, clampFeedLimit(opts.limit, 25, 100))
}

export const discord: MarketProvider = {
  id: 'discord',
  name: 'Discord',
  description:
    'Community chat platform, read through the Discord API. A SOCIAL connector, not a market feed: read the messages in a server channel your bot can access with ctx.data.feed({ provider: "discord", channel: "<channelId>" }). Add a bot token and invite the bot to the server whose channels you want to read.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // /users/@me is the canonical cheap authenticated check; a bad token 401s
    // (surfaced by the proxy). A valid token returns the bot's user object.
    const res = (await socialProxy('discord', { apiKey, path: '/users/@me', params: {} })) as { id?: string }
    if (!res?.id) throw new Error('Discord bot token is invalid')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    if (!conn) throw new Error('Connect Discord to read messages')
    const channel = params.channel ?? conn.meta?.channel ?? ''
    if (!channel) throw new Error('Pass a channel id to read from Discord')
    // Discord has no keyword search on channel history, so params.query is ignored.
    const limit = clampFeedLimit(params.limit, 25, 100)
    const raw = (await socialProxy('discord', {
      apiKey: conn.apiKey,
      path: `/channels/${channel}/messages`,
      params: { limit }
    })) as DiscordMessage[]
    return mapDiscordMessages(raw, { limit })
  },
  // Discord is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Discord is a social connector — read messages with ctx.data.feed({ provider: "discord" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Discord is a social connector — read messages with ctx.data.feed({ provider: "discord" }), not history()/subscribe().'
    )
    return () => {}
  }
}
