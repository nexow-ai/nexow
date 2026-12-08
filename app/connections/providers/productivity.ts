// Productivity tools read with the user's own token: Notion (internal
// integration secret), Linear (personal API key) and Slack (bot or user
// token). All are REST-only for widgets (ctx.data.venueGet) and READ-ONLY at
// the proxy (server/utils/serviceRest.ts): Notion's search and database query
// are the only POSTs, Linear's GraphQL refuses mutations, and Slack is an
// exact list of read methods.

import type { SocialFeedParams, SocialPost } from '~/connections/contract'
import { callService, serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** Slack answers HTTP 200 with { ok: false, error } — make that an Error. */
export function checkSlackResponse(data: unknown): void {
  const d = data as { ok?: boolean; error?: string; needed?: string } | null
  if (d && d.ok === false) {
    const hint = d.error === 'missing_scope' && d.needed ? ` (needs the ${d.needed} scope)` : ''
    throw new Error(`Slack refused the request: ${d.error ?? 'unknown_error'}${hint}`)
  }
}

/** Linear answers GraphQL errors with 200 + { errors: [...] } and no data. */
export function checkLinearResponse(data: unknown): void {
  const d = data as { data?: unknown; errors?: { message?: string }[] } | null
  if (d && !d.data && Array.isArray(d.errors) && d.errors.length) {
    throw new Error(`Linear: ${d.errors.map((e) => e.message).filter(Boolean).join('; ') || 'query failed'}`)
  }
}

export const notion: MarketProvider = serviceRestProvider({
  id: 'notion',
  name: 'Notion',
  description:
    "Notion pages and databases shared with the user's internal integration (read-only; share each page/database with the integration first). Search: ctx.data.venueGet({ provider: 'notion', path: '/v1/search', params: { body: JSON.stringify({ query: 'roadmap', page_size: 10 }) } }). Database rows: path '/v1/databases/<id>/query' with params.body = JSON.stringify({ filter, sorts, page_size }). Page content: '/v1/blocks/<pageId>/children'. API version 2022-06-28.",
  ping: { path: '/v1/users/me' }
})

export const linear: MarketProvider = serviceRestProvider({
  id: 'linear',
  name: 'Linear',
  description:
    "Linear issues, projects and cycles via its GraphQL API (personal API key, read-only: mutations are refused). ctx.data.venueGet({ provider: 'linear', path: '/graphql', params: { body: JSON.stringify({ query: '{ issues(first: 20, filter: { state: { type: { neq: \"completed\" } } }) { nodes { identifier title priority state { name } assignee { name } } } }' }) } }) → { data }. Teams: '{ teams { nodes { id key name } } }'.",
  ping: { path: '/graphql', params: { body: JSON.stringify({ query: '{ viewer { id name } }' }) } },
  checkResponse: checkLinearResponse
})

/** One Slack message (conversations.history / search.messages match). */
export interface SlackMessage {
  ts?: string
  user?: string
  username?: string
  bot_id?: string
  text?: string
  subtype?: string
  permalink?: string
  channel?: { id?: string; name?: string }
  reply_count?: number
  reactions?: { count?: number }[]
}

/** A Slack message → a feed item. Join/leave notices and messages without a
 *  timestamp are dropped. `ts` is unix seconds with a decimal sequence. */
export function mapSlackMessage(m: SlackMessage, channel: string): SocialPost | null {
  if (!m.ts) return null
  if (m.subtype === 'channel_join' || m.subtype === 'channel_leave') return null
  const reactions = (m.reactions ?? []).reduce((n, r) => n + (r.count ?? 0), 0)
  return {
    id: m.ts,
    provider: 'slack',
    author: m.username || m.user || m.bot_id,
    channel: m.channel?.name || m.channel?.id || channel,
    text: m.text ?? '',
    createdAt: Math.floor(Number(m.ts)) || 0,
    url: m.permalink,
    metrics: { replies: m.reply_count ?? 0, likes: reactions }
  }
}

async function slackFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
  if (!conn) throw new Error('Connect Slack to read messages')
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 200)
  const query = (params.query || '').trim()
  if (query) {
    const res = await callService('slack', conn.apiKey, conn.meta, '/api/search.messages', { query, count: Math.min(limit, 100) })
    checkSlackResponse(res)
    const matches = (res as { messages?: { matches?: SlackMessage[] } }).messages?.matches ?? []
    return matches.map((m) => mapSlackMessage(m, '')).filter((p): p is SocialPost => p !== null)
  }
  const channel = (params.channel || '').trim()
  if (!channel) throw new Error('Pass a Slack channel id (C…) as channel, or a query to search (user tokens only)')
  const res = await callService('slack', conn.apiKey, conn.meta, '/api/conversations.history', { channel, limit })
  checkSlackResponse(res)
  return ((res as { messages?: SlackMessage[] }).messages ?? [])
    .map((m) => mapSlackMessage(m, channel))
    .filter((p): p is SocialPost => p !== null)
}

const slackRest = serviceRestProvider({
  id: 'slack',
  name: 'Slack',
  description:
    "Slack workspace reads with a bot (xoxb-) or user (xoxp-) token: channels, history, threads, users. ctx.data.venueGet({ provider: 'slack', path: '/api/conversations.history', params: { channel: 'C0123', limit: 50 } }) → { messages }. Also '/api/conversations.list' ({ types: 'public_channel', limit: 200 }), '/api/conversations.replies' ({ channel, ts }), '/api/users.list', '/api/search.messages' (user tokens only). ctx.data.feed({ provider: 'slack', channel: 'C0123' }) gives the channel as feed items; { query } searches (user tokens). Read-only: posting is not possible.",
  ping: { path: '/api/auth.test' },
  checkResponse: checkSlackResponse
})

export const slack: MarketProvider = { ...slackRest, fetchFeed: slackFeed }

export const PRODUCTIVITY_PROVIDERS: Record<string, MarketProvider> = { notion, linear, slack }
