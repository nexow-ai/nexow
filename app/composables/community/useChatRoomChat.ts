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
  /** Who deleted it: the sender, or a moderator (0208; null before it, or when unknown). */
  deletedBy: string | null
  /** Pinned by a moderator (0208). */
  pinnedAt: string | null
  /** The message this one replies to (0209). */
  replyToId: string | null
  /** When its sender last edited it (0209). */
  editedAt: string | null
  /** {emoji: count} (0209, kept by a trigger). */
  reactionCounts: Record<string, number>
  sender: CommentAuthor | null
}

type MessageRow = Database['public']['Tables']['chat_room_messages']['Row']

/** A nullable string column a row may not have yet (a deploy ships before its migration). */
function optionalText(row: object, key: string): string | null {
  const value = (row as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : null
}

/** A row's reaction_counts as {emoji: n}, tolerating a database without 0209. Pure. */
export function reactionCountsOf(row: object): Record<string, number> {
  const raw = (row as { reaction_counts?: unknown }).reaction_counts
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number> = {}
  for (const [emoji, n] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof n === 'number' && n > 0) out[emoji] = n
  }
  return out
}

/** What a failed edit means. Pure. */
export function editError(err: { message?: string } | null | undefined): string {
  const message = err?.message ?? ''
  if (message.includes('edit_window_passed')) return 'editWindow'
  if (message.includes('not_editable')) return 'notEditable'
  if (message.includes('muted')) return 'muted'
  if (message.includes('empty_body')) return 'emptyBody'
  if (message.includes('rate_limited')) return 'rateLimited'
  return 'failed'
}

/** What a failed send means, for the composer. Pure. */
export function sendError(err: { message?: string, details?: string } | null | undefined): { error: string, retryAt?: number } {
  const message = err?.message ?? ''
  if (message.includes('not_a_member')) return { error: 'notAMember' }
  if (message.includes('empty_body')) return { error: 'emptyBody' }
  if (message.includes('missing_media')) return { error: 'missingMedia' }
  if (message.includes('invalid_kind')) return { error: 'invalidKind' }
  if (message.includes('muted')) return { error: 'muted' }
  if (message.includes('reply_unavailable')) return { error: 'replyUnavailable' }
  if (message.includes('slow_mode')) {
    // send_chat_message puts the window's end in the error detail (ISO 8601, UTC).
    const at = Date.parse(err?.details ?? '')
    return Number.isFinite(at) ? { error: 'slowMode', retryAt: at } : { error: 'slowMode' }
  }
  if (message.includes('rate_limited')) return { error: 'rateLimited' }
  return { error: 'failed' }
}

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
  /** Replies, edits and reactions exist on this database (0209 applied). */
  const conversation = ref(false)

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
      deletedBy: optionalText(row, 'deleted_by'),
      pinnedAt: optionalText(row, 'pinned_at'),
      replyToId: optionalText(row, 'reply_to_id'),
      editedAt: optionalText(row, 'edited_at'),
      reactionCounts: reactionCountsOf(row),
      sender: senders.get(row.sender_id) ?? null
    }))
  }

  // ---- Replies: the messages replied to, even when older than the loaded window -------------
  const parents = ref(new Map<string, ChatRoomMessage>())
  async function resolveParents(list: ChatRoomMessage[]): Promise<void> {
    const loaded = new Set(messages.value.map((m) => m.id))
    const missing = [...new Set(list.map((m) => m.replyToId).filter((id): id is string => !!id))]
      .filter((id) => !loaded.has(id) && !parents.value.has(id))
    if (!missing.length) return
    const { data, error: err } = await supabase.from('chat_room_messages').select('*').in('id', missing)
    if (err) return
    const next = new Map(parents.value)
    for (const m of await toMessages((data ?? []) as MessageRow[])) next.set(m.id, m)
    parents.value = next
  }
  /** The message `message` replies to, if it's known. */
  function parentOf(message: ChatRoomMessage): ChatRoomMessage | null {
    if (!message.replyToId) return null
    return messages.value.find((m) => m.id === message.replyToId) ?? parents.value.get(message.replyToId) ?? null
  }

  // ---- Reactions: the viewer's own, toggled straight on the table (RLS) ---------------------
  const myReactions = ref(new Set<string>())
  const reactionKey = (messageId: string, emoji: string) => `${messageId}\u0000${emoji}`
  async function loadMyReactions(list: ChatRoomMessage[]): Promise<void> {
    const uid = auth.userId.value
    const ids = list.filter((m) => Object.keys(m.reactionCounts).length).map((m) => m.id)
    if (!uid || !ids.length) return
    const { data, error: err } = await supabase
      .from('chat_room_message_reactions')
      .select('message_id, emoji')
      .eq('user_id', uid)
      .in('message_id', ids)
    if (err) return
    const next = new Set(myReactions.value)
    for (const r of data ?? []) next.add(reactionKey(r.message_id, r.emoji))
    myReactions.value = next
  }
  function reactedWith(messageId: string, emoji: string): boolean {
    return myReactions.value.has(reactionKey(messageId, emoji))
  }
  function bumpCount(messageId: string, emoji: string, delta: number): void {
    const idx = messages.value.findIndex((m) => m.id === messageId)
    if (idx === -1) return
    const m = messages.value[idx]!
    const counts = { ...m.reactionCounts }
    const n = (counts[emoji] ?? 0) + delta
    if (n > 0) counts[emoji] = n
    else delete counts[emoji]
    messages.value.splice(idx, 1, { ...m, reactionCounts: counts })
  }
  /** Add or take back the viewer's `emoji` on a message (optimistic; rolled back on refusal). */
  async function toggleReaction(messageId: string, emoji: string): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const key = reactionKey(messageId, emoji)
    const had = myReactions.value.has(key)
    const next = new Set(myReactions.value)
    if (had) next.delete(key)
    else next.add(key)
    myReactions.value = next
    bumpCount(messageId, emoji, had ? -1 : 1)
    const { error: err } = had
      ? await supabase.from('chat_room_message_reactions').delete().eq('message_id', messageId).eq('user_id', uid).eq('emoji', emoji)
      : await supabase.from('chat_room_message_reactions').insert({ message_id: messageId, room_id: roomId, user_id: uid, emoji })
    if (!err) return {}
    const back = new Set(myReactions.value)
    if (had) back.add(key)
    else back.delete(key)
    myReactions.value = back
    bumpCount(messageId, emoji, had ? 1 : -1)
    const message = err.message ?? ''
    if (message.includes('reaction_limit')) return { error: 'reactionLimit' }
    if (message.includes('rate_limited')) return { error: 'rateLimited' }
    return { error: 'failed' }
  }

  /** The room's pinned messages, newest pin first — loaded on their own, since a pin can be
   *  older than the loaded window. Quietly empty before 0208 (no pinned_at column). */
  const pinned = ref<ChatRoomMessage[]>([])
  async function loadPinned(): Promise<void> {
    const { data, error: err } = await supabase
      .from('chat_room_messages')
      .select('*')
      .eq('room_id', roomId)
      .not('pinned_at', 'is', null)
      .is('deleted_at', null)
      .order('pinned_at', { ascending: false })
      .limit(5)
    if (err) return
    pinned.value = await toMessages((data ?? []) as MessageRow[])
  }

  /** Keep `pinned` in step with a live update to one message. */
  function syncPinned(message: ChatRoomMessage): void {
    const others = pinned.value.filter((m) => m.id !== message.id)
    pinned.value = message.pinnedAt && !message.deletedAt
      ? [message, ...others].sort((a, b) => Date.parse(b.pinnedAt!) - Date.parse(a.pinnedAt!))
      : others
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
      if (rows[0]) conversation.value = 'reaction_counts' in rows[0]
      else {
        // An empty room says nothing about the schema: ask for the column itself.
        const { error: probe } = await supabase.from('chat_room_messages').select('reaction_counts').eq('room_id', roomId).limit(1)
        conversation.value = !probe
      }
      void resolveParents(messages.value)
      void loadMyReactions(messages.value)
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
      void resolveParents(older)
      void loadMyReactions(older)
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
      void resolveParents([mapped])
    }
  }

  function applyUpdate(row: MessageRow): void {
    const idx = messages.value.findIndex((m) => m.id === row.id)
    const known = idx === -1 ? pinned.value.find((m) => m.id === row.id) : messages.value[idx]
    const pinnedAt = optionalText(row, 'pinned_at')
    if (!known) {
      // A pin on a message older than the loaded window: fetch it for the pinned bar.
      if (pinnedAt && !row.deleted_at) void toMessages([row]).then(([m]) => { if (m) syncPinned(m) })
      return
    }
    const next: ChatRoomMessage = {
      ...known,
      body: row.body,
      mediaUrl: row.media_url,
      mediaMeta: row.media_meta,
      deletedAt: row.deleted_at,
      deletedBy: optionalText(row, 'deleted_by'),
      pinnedAt,
      editedAt: optionalText(row, 'edited_at'),
      reactionCounts: reactionCountsOf(row)
    }
    if (idx !== -1) messages.value.splice(idx, 1, next)
    syncPinned(next)
  }

  /** Send a message. `options` carries the payload for the given kind:
   *  body for text/sticker, mediaUrl(+mediaMeta) for image/video/gif. Returns
   *  an i18n error code on failure (and, under slow mode, when sending opens again). */
  async function send(
    kind: ChatMessageKind,
    options: { body?: string, mediaUrl?: string, mediaMeta?: unknown, replyTo?: string | null } = {}
  ): Promise<{ error?: string, retryAt?: number }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    sending.value = true
    try {
      const { data, error: err } = await supabase.rpc('send_chat_message', {
        p_room: roomId,
        p_kind: kind,
        p_body: options.body ?? null,
        p_media_url: options.mediaUrl ?? null,
        p_media_meta: (options.mediaMeta ?? null) as Json | null,
        // Only when replying: before 0209 the function has no such parameter.
        ...(options.replyTo ? { p_reply_to: options.replyTo } : {})
      })
      if (err || !data) return sendError(err)
      await appendRow(data as MessageRow)
      return {}
    } finally {
      sending.value = false
    }
  }

  /** Edit the viewer's own text message (within 15 minutes; 0209). */
  async function edit(messageId: string, body: string): Promise<{ error?: string }> {
    const { data, error: err } = await supabase.rpc('edit_chat_message', { p_message: messageId, p_body: body })
    if (err || !data) return { error: editError(err) }
    applyUpdate(data as unknown as MessageRow)
    return {}
  }

  /** Soft delete: the sender's own message, or (a moderator) someone else's. Clears
   *  body/media, sets deletedAt, unpins. */
  async function deleteMessage(messageId: string): Promise<{ error?: string }> {
    const { error: err } = await supabase.rpc('delete_chat_message', { p_message: messageId })
    if (err) return { error: (err.message ?? '').includes('live_open') ? 'liveOpen' : 'failed' }
    const idx = messages.value.findIndex((m) => m.id === messageId)
    if (idx !== -1) {
      const existing = messages.value[idx]!
      messages.value.splice(idx, 1, {
        ...existing,
        body: null,
        mediaUrl: null,
        mediaMeta: null,
        deletedAt: new Date().toISOString(),
        deletedBy: auth.userId.value ?? null,
        pinnedAt: null
      })
    }
    pinned.value = pinned.value.filter((m) => m.id !== messageId)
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
    conversation,
    pinned,
    parentOf,
    reactedWith,
    toggleReaction,
    edit,
    load,
    loadOlder,
    loadPinned,
    send,
    startHeartbeat,
    stopHeartbeat,
    deleteMessage,
    startRealtime,
    stopRealtime
  }
}
