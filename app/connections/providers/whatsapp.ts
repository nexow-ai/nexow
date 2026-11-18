// WhatsApp — a FAST connector: scan a QR with the phone (like WhatsApp Web), no keys. A CHAT
// connector (kind=social, messaging): it serves chats and messages, not candles, so it
// implements the optional chat capability and a widget reads it with ctx.data.chats().
//
// UNOFFICIAL multi-device protocol (Baileys): Meta may limit or block linked numbers. The socket
// lives in workers/whatsapp; the Nexow server forwards link/send to it and reads the stored
// chats/messages straight from the database. The connection record carries NO secret (see
// GOOGLE_OAUTH_MARKER): the link itself is held server-side.
//
// Widgets only READ. `sendChatMessage` (a real message from the user's number) exists for the
// Copilot, which confirms with the user before every send.

import type {
  Candle, ChatListParams, ChatMessage, ChatMessagesParams, ChatSummary, DataParams
} from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { GOOGLE_OAUTH_MARKER } from './google-calendar'
import { fetchWhatsappState } from './lib/whatsappLink'

/** The same non-secret marker the Google connectors store: the link lives on the server. */
export const WHATSAPP_LINK_MARKER = GOOGLE_OAUTH_MARKER

async function call<T>(body: object): Promise<T> {
  return (await $fetch<unknown>('/api/connections/whatsapp', { method: 'POST', body })) as T
}

function needConn(conn: ProviderConnection | null): void {
  if (!conn) throw new Error('Connect WhatsApp first')
}

function needChat(p: ChatMessagesParams): string {
  if (!p.chat) throw new Error('Pass the chat id')
  return p.chat
}

export function chatsBody(p: ChatListParams) {
  const body: { op: 'chats'; q?: string; limit?: number } = { op: 'chats' }
  if (p.q) body.q = String(p.q)
  if (p.limit != null) body.limit = Math.floor(Number(p.limit))
  return body
}

export function messagesBody(p: ChatMessagesParams) {
  const body: { op: 'messages'; waId: string; limit?: number; before?: string } = { op: 'messages', waId: needChat(p) }
  if (p.limit != null) body.limit = Math.floor(Number(p.limit))
  if (p.before) body.before = String(p.before)
  return body
}

interface ChatRow { waId: string; name: string; isGroup: boolean; lastMessageAt: string | null; lastPreview: string }
interface MessageRow { id: string; waId: string; fromMe: boolean; author: string; authorName: string; type: string; body: string; status: string | null; sentAt: string }

export const toChat = (r: ChatRow): ChatSummary => ({
  id: r.waId, name: r.name || (r.isGroup ? 'Group' : `+${r.waId}`), isGroup: r.isGroup, lastMessageAt: r.lastMessageAt, lastPreview: r.lastPreview
})

export const toMessage = (r: MessageRow): ChatMessage => ({
  id: r.id, chatId: r.waId, fromMe: r.fromMe, author: r.author, authorName: r.authorName, type: r.type, text: r.body, status: r.status, sentAt: r.sentAt
})

export const whatsapp: MarketProvider = {
  id: 'whatsapp',
  name: 'WhatsApp',
  description:
    'Your WhatsApp, linked by scanning a QR code (no keys). A CHAT connector, not a market feed: list chats with ctx.data.chats({ q, limit }) and read one with ctx.data.chatMessages({ chat, limit }). Read-only from widgets; the Copilot can send a message into an existing chat after the user confirms. Unofficial link: Meta may limit linked numbers.',
  // The link IS the credential (stored as a non-secret marker): marking this keyless would
  // show it "connected" and "public" for everyone.
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  fastAuth: { kind: 'qr' },
  async validate() {
    const state = await fetchWhatsappState()
    if (state.status !== 'open' && !state.linked) throw new Error('WhatsApp is not linked — scan the QR code first')
    return { accounts: state.phone ? [{ id: state.phone, label: state.phone }] : [] }
  },
  async fetchChats(params: ChatListParams, conn): Promise<ChatSummary[]> {
    needConn(conn)
    return (await call<{ chats: ChatRow[] }>(chatsBody(params))).chats.map(toChat)
  },
  async fetchChatMessages(params: ChatMessagesParams, conn): Promise<ChatMessage[]> {
    needConn(conn)
    return (await call<{ messages: MessageRow[] }>(messagesBody(params))).messages.map(toMessage)
  },
  async sendChatMessage(params: ChatMessagesParams, conn): Promise<{ id: string }> {
    needConn(conn)
    if (!params.text) throw new Error('Pass the message text')
    const res = await call<{ wamid: string }>({ op: 'send', waId: needChat(params), text: params.text })
    return { id: res.wamid }
  },
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error('WhatsApp is a chat connector — read chats with ctx.data.chats(), not history()/subscribe().')
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.('WhatsApp is a chat connector — read chats with ctx.data.chats(), not history()/subscribe().')
    return () => {}
  }
}
