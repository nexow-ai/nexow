// Telegram — read messages from the chats and channels a bot can see, via the
// Telegram Bot API. Unlike a market venue this is a SOCIAL connector (kind=social):
// it serves a FEED of messages, not candles, so it implements the optional
// `fetchFeed` capability instead of meaningful fetchHistory/subscribe, and a
// widget reads from it with ctx.data.feed({ provider: 'telegram' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/telegram. The Bot API is not CORS-open to our origin, and the
// bot token must never reach the browser-run widget, so there is no browser-direct
// toggle (see DIRECT_BLOCKED_VENUES). The update mapper below is pure and
// unit-tested; the network lives in the proxy.

import type { Candle, DataParams, SocialFeedParams, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, normalizeHandle, socialProxy } from './lib/social'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). getUpdates returns
// `{ ok, result: [{ update_id, message?, channel_post? }] }`. We normalize each
// message/channel post into a SocialPost; the raw shapes below cover only the
// fields we read.
// ---------------------------------------------------------------------------

interface TgUser {
  id?: number
  first_name?: string
  last_name?: string
  username?: string
}

interface TgChat {
  id?: number
  title?: string
  username?: string
  type?: string
}

interface TgMessage {
  message_id?: number
  date?: number
  text?: string
  caption?: string
  from?: TgUser
  sender_chat?: TgChat
  chat?: TgChat
}

interface TgUpdate {
  update_id?: number
  message?: TgMessage
  channel_post?: TgMessage
  edited_message?: TgMessage
  edited_channel_post?: TgMessage
}

interface TgUpdatesResponse {
  ok?: boolean
  result?: TgUpdate[]
}

/** A display label for the chat a message came from: '@username' when public,
 *  else the title, else the numeric id. */
function chatLabel(chat: TgChat | undefined): string {
  if (!chat) return ''
  if (chat.username) return `@${chat.username}`
  return chat.title ?? (chat.id != null ? String(chat.id) : '')
}

/** Does this message belong to the requested channel/handle filter? Matches the
 *  chat username (with or without '@'), the chat title, or the numeric chat id. */
function matchesChannel(chat: TgChat | undefined, wanted: string): boolean {
  if (!wanted) return true
  if (!chat) return false
  const w = normalizeHandle(wanted).toLowerCase()
  return (
    (chat.username ?? '').toLowerCase() === w ||
    (chat.title ?? '').toLowerCase() === wanted.trim().toLowerCase() ||
    (chat.id != null && String(chat.id) === wanted.trim())
  )
}

function mapMessage(m: TgMessage): SocialPost | null {
  if (!m || m.message_id == null || !m.chat) return null
  const from = m.from
  const author = from
    ? [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username
    : m.sender_chat?.title ?? m.chat.title
  const handle = from?.username ?? m.sender_chat?.username ?? m.chat.username
  const url = m.chat.username ? `https://t.me/${m.chat.username}/${m.message_id}` : undefined
  return {
    id: `${m.chat.id}_${m.message_id}`,
    provider: 'telegram',
    author: author || undefined,
    handle: handle || undefined,
    channel: chatLabel(m.chat),
    text: m.text ?? m.caption ?? '',
    createdAt: typeof m.date === 'number' ? m.date : 0,
    url
  }
}

/** Map a getUpdates response to SocialPosts: newest first, optionally filtered to
 *  one channel/chat, capped to `limit`. Tolerates a nullish/failed body ([]). */
export function mapTelegramUpdates(
  raw: TgUpdatesResponse | null | undefined,
  opts: { channel?: string; limit?: number } = {}
): SocialPost[] {
  const updates = Array.isArray(raw?.result) ? raw!.result! : []
  const wanted = opts.channel ?? ''
  const posts: SocialPost[] = []
  for (const u of updates) {
    const msg = u.channel_post ?? u.message ?? u.edited_channel_post ?? u.edited_message
    if (!msg) continue
    if (!matchesChannel(msg.chat, wanted)) continue
    const post = mapMessage(msg)
    if (post) posts.push(post)
  }
  // getUpdates returns oldest→newest; a feed reads newest first.
  posts.sort((a, b) => b.createdAt - a.createdAt)
  return posts.slice(0, clampFeedLimit(opts.limit))
}

async function tgCall(apiKey: string, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  return socialProxy('telegram', { apiKey, method, params })
}

export const telegram: MarketProvider = {
  id: 'telegram',
  name: 'Telegram',
  description:
    'Messaging platform, read through the Telegram Bot API. A SOCIAL connector, not a market feed: read the messages your bot can see in chats and channels with ctx.data.feed({ provider: "telegram" }). Add a bot token from @BotFather and add the bot to the chats you want to read.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // getMe is the canonical cheap authenticated check; a bad token 401s (surfaced
    // by the proxy). A valid token returns the bot account.
    const res = (await tgCall(apiKey, 'getMe')) as { ok?: boolean; result?: TgUser }
    if (!res?.ok || !res.result) throw new Error('Telegram bot token is invalid')
    return { accounts: [] }
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    if (!conn) throw new Error('Connect Telegram to read messages')
    const channel = params.channel ?? conn.meta?.channel ?? ''
    const raw = (await tgCall(conn.apiKey, 'getUpdates', { limit: 100 })) as TgUpdatesResponse
    return mapTelegramUpdates(raw, { channel, limit: params.limit })
  },
  // Telegram is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Telegram is a social connector — read messages with ctx.data.feed({ provider: "telegram" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Telegram is a social connector — read messages with ctx.data.feed({ provider: "telegram" }), not history()/subscribe().'
    )
    return () => {}
  }
}
