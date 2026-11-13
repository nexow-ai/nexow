// One chat-room thread (per-instance, argument roomId): paged history, send
// across 5 message kinds, soft-delete, live inserts/updates. Mirrors
// useDmGroupChat's paging/dedupe contract; the two genuinely new pieces are
// the kind-generalized send() and a capped live buffer for a high-traffic
// room (Main in particular) — older history stays reachable via loadOlder
// against the database, this only bounds what a long session keeps rendered.

import { onBeforeUnmount, ref } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { CommentAuthor } from '~/types/profileFeed'

// `live`: written only by start_room_live (0205) — a live session's card in the thread.
export type ChatMessageKind = 'text' | 'image' | 'video' | 'gif' | 'sticker' | 'live'

export interface ChatRoomMessage {
  id: string
  senderId: string
  kind: ChatMessageKind
  body: string | null
  mediaUrl: string | null
  // `unknown`, not Json: this sits inside a Vue ref (see the Row comment on
  // chat_room_messages in database.types.ts) — the recursive Json type
  // explodes TS ref/spread instantiation (TS2589).
  mediaMeta: unknown
  createdAt: string
  deletedAt: string | null
  sender: CommentAuthor | null
}

type MessageRow = Database['public']['Tables']['chat_room_messages']['Row']

// History window, both for the initial open and for each "load older" step.
const PAGE_SIZE = 50
const LIVE_BUFFER_MAX = 300
// How often the open thread pings touch_room_presence. Well under the RPC's
// own 10-minute stale-row cleanup window, so a room that stays open reads as
// continuously online rather than flickering in and out.
const HEARTBEAT_INTERVAL_MS = 30_000

let channelSeq = 0

export function useChatRoomChat(roomId: string) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const messages = ref<ChatRoomMessage[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  const error = ref<string | null>(null)
  const sending = ref(false)

  let channel: RealtimeChannel | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  const senders = new Map<string, CommentAuthor | null>()

  async function resolveSenders(ids: string[]): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => !senders.has(id))
    if (!missing.length) return
    const { data } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', missing)
    for (const id of missing) senders.set(id, null)
    for (const row of data ?? []) {
      senders.set(row.id, { username: row.username, display_name: row.display_name, avatar_url: row.avatar_url })
    }
  }

  async function toMessages(rows: MessageRow[]): Promise<ChatRoomMessage[]> {
    await resolveSenders(rows.map((row) => row.sender_id))
    return rows.map((row) => ({
      id: row.id,
      senderId: row.sender_id,
      kind: row.kind as ChatMessageKind,
      body: row.body,
      mediaUrl: row.media_url,
      mediaMeta: row.media_meta,
      createdAt: row.created_at,
      deletedAt: row.deleted_at,
      sender: senders.get(row.sender_id) ?? null
    }))
  }

  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    hasMore.value = false
    try {
      const { data, error: err } = await supabase
        .from('chat_room_messages')
        .select('*')
        .eq('room_id', roomId)
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE + 1)
      if (err) { error.value = err.message || 'failed'; return }
      const rows = (data ?? []) as MessageRow[]
      hasMore.value = rows.length > PAGE_SIZE
      messages.value = await toMessages(rows.slice(0, PAGE_SIZE).reverse())
    } finally {
      loading.value = false
    }
  }

  /** Prepend the page of history before the oldest loaded message. */
  async function loadOlder(): Promise<void> {
    const oldest = messages.value[0]
    if (!oldest || loadingMore.value || !hasMore.value) return
    loadingMore.value = true
    try {
      const { data, error: err } = await supabase
        .from('chat_room_messages')
        .select('*')
        .eq('room_id', roomId)
        .lt('created_at', oldest.createdAt)
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE + 1)
      if (err) { error.value = err.message || 'failed'; return }
      const rows = (data ?? []) as MessageRow[]
      hasMore.value = rows.length > PAGE_SIZE
      const older = await toMessages(rows.slice(0, PAGE_SIZE).reverse())
      if (!older.length) { hasMore.value = false; return }
      const seen = new Set(messages.value.map((m) => m.id))
      messages.value = [...older.filter((m) => !seen.has(m.id)), ...messages.value]
    } finally {
      loadingMore.value = false
    }
  }

  /** Trim the live buffer from the front once it grows past LIVE_BUFFER_MAX.
   *  Forces hasMore back on — the trimmed head is still fetchable via
   *  loadOlder, it's just no longer sitting in memory. */
  function trimLiveBuffer(): void {
    if (messages.value.length > LIVE_BUFFER_MAX) {
      messages.value = messages.value.slice(messages.value.length - LIVE_BUFFER_MAX)
      hasMore.value = true
    }
  }

  async function appendRow(row: MessageRow): Promise<void> {
    if (messages.value.some((m) => m.id === row.id)) return
    const [mapped] = await toMessages([row])
    if (mapped) {
      messages.value = [...messages.value, mapped]
      trimLiveBuffer()
    }
  }

  function applyUpdate(row: MessageRow): void {
    const idx = messages.value.findIndex((m) => m.id === row.id)
    if (idx === -1) return
    const existing = messages.value[idx]!
    messages.value.splice(idx, 1, {
      ...existing,
      body: row.body,
      mediaUrl: row.media_url,
      mediaMeta: row.media_meta,
      deletedAt: row.deleted_at
    })
  }

  /** Send a message. `options` carries the payload for the given kind:
   *  body for text/sticker, mediaUrl(+mediaMeta) for image/video/gif. Returns
   *  an i18n error code on failure. */
  async function send(
    kind: ChatMessageKind,
    options: { body?: string, mediaUrl?: string, mediaMeta?: unknown } = {}
  ): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    sending.value = true
    try {
      const { data, error: err } = await supabase.rpc('send_chat_message', {
        p_room: roomId,
        p_kind: kind,
        p_body: options.body ?? null,
        p_media_url: options.mediaUrl ?? null,
        p_media_meta: (options.mediaMeta ?? null) as Json | null
      })
      if (err || !data) {
        const message = err?.message ?? ''
        if (message.includes('not_a_member')) return { error: 'notAMember' }
        if (message.includes('empty_body')) return { error: 'emptyBody' }
        if (message.includes('missing_media')) return { error: 'missingMedia' }
        if (message.includes('invalid_kind')) return { error: 'invalidKind' }
        if (message.includes('rate_limited')) return { error: 'rateLimited' }
        return { error: 'failed' }
      }
      await appendRow(data as MessageRow)
      return {}
    } finally {
      sending.value = false
    }
  }

  /** Sender-only soft delete: clears body/media, sets deletedAt. */
  async function deleteMessage(messageId: string): Promise<{ error?: string }> {
    const { error: err } = await supabase.rpc('delete_chat_message', { p_message: messageId })
    if (err) return { error: 'failed' }
    const idx = messages.value.findIndex((m) => m.id === messageId)
    if (idx !== -1) {
      const existing = messages.value[idx]!
      messages.value.splice(idx, 1, {
        ...existing,
        body: null,
        mediaUrl: null,
        mediaMeta: null,
        deletedAt: new Date().toISOString()
      })
    }
    return {}
  }

  function stopRealtime(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    stopRealtime()
    channel = supabase
      .channel(`chat-room-${roomId}-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'chat_room_messages', filter: `room_id=eq.${roomId}` },
        (payload) => { void appendRow(payload.new as MessageRow) }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'chat_room_messages', filter: `room_id=eq.${roomId}` },
        (payload) => { applyUpdate(payload.new as MessageRow) }
      )
      .subscribe()
  }

  /** "Members online" for this room's cards/header — see roomPresence.ts and
   *  touch_room_presence. Pings immediately, then every HEARTBEAT_INTERVAL_MS
   *  while the thread stays open; failures (e.g. a momentary network blip)
   *  are swallowed, since a missed heartbeat just means one stale reading,
   *  not a broken thread. */
  function startHeartbeat(): void {
    if (!import.meta.client || heartbeatTimer) return
    // supabase-js resolves RPC calls with {data, error} rather than
    // rejecting on ordinary API errors, so this needs no catch — a failed
    // ping just means one stale reading, not an unhandled rejection.
    const ping = () => { void supabase.rpc('touch_room_presence', { p_room: roomId }) }
    ping()
    heartbeatTimer = setInterval(ping, HEARTBEAT_INTERVAL_MS)
  }

  function stopHeartbeat(): void {
    if (!heartbeatTimer) return
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }

  onBeforeUnmount(() => {
    stopRealtime()
    stopHeartbeat()
  })

  return {
    messages,
    loading,
    loadingMore,
    hasMore,
    error,
    sending,
    load,
    loadOlder,
    send,
    startHeartbeat,
    stopHeartbeat,
    deleteMessage,
    startRealtime,
    stopRealtime
  }
}
