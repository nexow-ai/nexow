// A single 1:1 DM conversation: load history, send (via the security-definer
// send_direct_message RPC, which enforces the asymmetric permission rule and
// lazily creates the conversation), mark received messages read, react with
// emoji, surface the peer's live "typing…" state, and keep the thread live over
// Realtime.
//
// Per-chat instance (not a singleton): the chat view creates one for the peer it
// renders and disposes it on unmount. The panel-wide unread badge lives in
// useCommunityFriends instead.
//
// Three Realtime channels, each with its own lifecycle:
//   • messages   — postgres_changes INSERT on dm_messages (incoming) + UPDATE
//                  both ways: read_at (so "Seen" lights up when the peer reads)
//                  and edits / deletes (0155), from the peer or another device.
//   • typing     — a broadcast channel on a topic *shared* by both peers (sorted
//                  pair key) so each side hears the other's keystrokes.
//   • reactions  — postgres_changes on dm_message_reactions. Isolated on its own
//                  channel and fully guarded so a not-yet-migrated table can't
//                  break the thread (reactions simply stay empty until 0041 ships).

import type { RealtimeChannel } from '@supabase/supabase-js'
import { ref } from 'vue'
import type { Database } from '~/types/database.types'

export interface DirectMessage {
  id: string
  conversation_id: string
  sender_id: string
  recipient_id: string
  body: string
  /** Photos and videos (0154), as stored; read with parseDmAttachments. */
  attachments?: unknown
  read_at: string | null
  created_at: string
  /** Set when the author changed the text (0155). */
  edited_at?: string | null
  /** Set when the author took the message back for everyone (0155). */
  deleted_at?: string | null
}

export interface MessageReaction {
  message_id: string
  user_id: string
  emoji: string
}

// Unique channel topic per subscription (a fixed name hands back an already-
// subscribed channel across chat opens, and re-adding listeners throws).
let channelSeq = 0

// Peer is considered "still typing" for this long after their last keystroke ping.
const TYPING_TTL_MS = 3500
// Don't broadcast our own typing more often than this.
const TYPING_PING_MS = 1500
// History window, both for the initial open and for each "load older" step.
const PAGE_SIZE = 50

export function useCommunityMessages() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const messages = ref<DirectMessage[]>([])
  const reactions = ref<Record<string, MessageReaction[]>>({})
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  const sending = ref(false)
  const error = ref<string | null>(null)
  const peerId = ref<string | null>(null)
  const peerTyping = ref(false)

  let channel: RealtimeChannel | null = null
  let typingChannel: RealtimeChannel | null = null
  let reactionChannel: RealtimeChannel | null = null
  let typingTimer: ReturnType<typeof setTimeout> | null = null
  let lastPingAt = 0

  function sortAsc(rows: DirectMessage[]): DirectMessage[] {
    return [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  }

  function upsert(row: DirectMessage): void {
    if (messages.value.some((m) => m.id === row.id)) return
    messages.value = sortAsc([...messages.value, row])
  }

  /** An edit or a delete, from the RPC or from Realtime, applied in place. */
  function applyChange(row: DirectMessage): void {
    const target = messages.value.find((m) => m.id === row.id)
    if (!target) return
    target.body = row.body
    target.attachments = row.attachments
    target.edited_at = row.edited_at ?? null
    target.deleted_at = row.deleted_at ?? null
    target.read_at = row.read_at
    if (row.deleted_at && reactions.value[row.id]) {
      const { [row.id]: _gone, ...rest } = reactions.value
      reactions.value = rest
    }
  }

  /** Both directions of the pair. RLS already restricts to the viewer's own
   *  conversations and hides threads with an active block between the two. */
  function pairQuery(uid: string, peer: string) {
    return supabase
      .from('dm_messages')
      .select('*')
      .or(`and(sender_id.eq.${uid},recipient_id.eq.${peer}),and(sender_id.eq.${peer},recipient_id.eq.${uid})`)
  }

  async function loadFor(peer: string): Promise<void> {
    const uid = auth.userId.value
    peerId.value = peer
    messages.value = []
    reactions.value = {}
    peerTyping.value = false
    hasMore.value = false
    if (!uid) return
    loading.value = true
    error.value = null
    try {
      // Newest page first, then flipped — ordering ascending with a LIMIT
      // handed back the OLDEST N instead, so any thread past the page size
      // opened on ancient history with no recent messages in sight.
      const { data, error: err } = await pairQuery(uid, peer)
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE + 1)
      if (err) { error.value = err.message; return }
      const rows = (data ?? []) as DirectMessage[]
      hasMore.value = rows.length > PAGE_SIZE
      messages.value = sortAsc(rows.slice(0, PAGE_SIZE))
      await Promise.all([markRead(), loadReactions()])
    } finally {
      loading.value = false
    }
  }

  /** Prepend the page of history before the oldest loaded message. */
  async function loadOlder(): Promise<void> {
    const uid = auth.userId.value
    const peer = peerId.value
    const oldest = messages.value[0]
    if (!uid || !peer || !oldest || loadingMore.value || !hasMore.value) return
    loadingMore.value = true
    try {
      const { data, error: err } = await pairQuery(uid, peer)
        .lt('created_at', oldest.created_at)
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE + 1)
      if (err) { error.value = err.message; return }
      const rows = (data ?? []) as DirectMessage[]
      hasMore.value = rows.length > PAGE_SIZE
      const older = sortAsc(rows.slice(0, PAGE_SIZE))
      if (!older.length) { hasMore.value = false; return }
      const seen = new Set(messages.value.map((m) => m.id))
      messages.value = [...older.filter((m) => !seen.has(m.id)), ...messages.value]
      await loadReactions()
    } finally {
      loadingMore.value = false
    }
  }

  async function send(body: string): Promise<{ error?: string }> {
    const uid = auth.userId.value
    const peer = peerId.value
    const clean = body.trim()
    if (!uid) return { error: 'notSignedIn' }
    if (!peer || !clean) return { error: 'empty' }
    sending.value = true
    try {
      const { data, error: err } = await supabase.rpc('send_direct_message', { p_recipient: peer, p_body: clean })
      if (err) return { error: err.message?.trim() || 'failed' }
      if (data) upsert(data as DirectMessage)
      return {}
    } finally {
      sending.value = false
    }
  }

  /** Send pictures (pasted or picked), with an optional caption, as one message. */
  async function sendImages(files: File[], caption = ''): Promise<{ error?: string }> {
    const uid = auth.userId.value
    const peer = peerId.value
    if (!uid) return { error: 'notSignedIn' }
    if (!peer || !files.length) return { error: 'empty' }
    sending.value = true
    try {
      const up = await useDmMediaUpload().uploadImages(files, dmPairFolder(uid, peer), uid)
      if (up.error || !up.attachments) return { error: up.error ?? 'failed' }
      const { data, error: err } = await supabase.rpc('send_direct_message_media', {
        p_recipient: peer,
        p_body: caption.trim(),
        p_attachments: up.attachments as unknown as import('~/types/database.types').Json
      })
      if (err) return { error: err.message?.trim() || 'failed' }
      if (data) upsert(data as DirectMessage)
      return {}
    } finally {
      sending.value = false
    }
  }

  /** Change the text of one of the viewer's messages (15-minute window). */
  async function edit(id: string, body: string): Promise<{ error?: string }> {
    const clean = body.trim()
    if (!clean) return { error: 'empty' }
    const { data, error: err } = await supabase.rpc('edit_direct_message', { p_message: id, p_body: clean })
    if (err) return { error: err.message?.trim() || 'failed' }
    if (data) applyChange(data as DirectMessage)
    return {}
  }

  /** Hide a message for the viewer, or — their own, within 48 hours — take it
   *  back for everyone, removing its photos and videos from storage. */
  async function remove(id: string, forEveryone: boolean): Promise<{ error?: string }> {
    const { data, error: err } = await supabase.rpc('delete_direct_message', { p_message: id, p_for_everyone: forEveryone })
    if (err) return { error: err.message?.trim() || 'failed' }
    const result = (data ?? {}) as { hidden?: boolean, deleted?: boolean, paths?: string[] }
    if (result.hidden) {
      messages.value = messages.value.filter((m) => m.id !== id)
      return {}
    }
    const target = messages.value.find((m) => m.id === id)
    if (target) {
      applyChange({ ...target, body: '', attachments: [], edited_at: null, deleted_at: new Date().toISOString() })
    }
    await removeFiles(result.paths)
    return {}
  }

  /** Best effort: the row no longer names the files, so a leftover is
   *  unreachable rather than exposed. */
  async function removeFiles(paths: string[] | undefined): Promise<void> {
    if (!paths?.length) return
    try {
      await supabase.storage.from('dm-media').remove(paths)
    } catch {
      // Nothing to show the reader: the message is already gone for everyone.
    }
  }

  /** Mark this peer's messages to the viewer as read (both locally and in the DB
   *  via the recipient-only UPDATE policy). No-op when nothing is unread. */
  async function markRead(): Promise<void> {
    const uid = auth.userId.value
    const peer = peerId.value
    if (!uid || !peer) return
    const hasUnread = messages.value.some((m) => m.recipient_id === uid && !m.read_at)
    if (!hasUnread) return
    const nowIso = new Date().toISOString()
    for (const m of messages.value) if (m.recipient_id === uid && !m.read_at) m.read_at = nowIso
    await supabase
      .from('dm_messages')
      .update({ read_at: nowIso })
      .eq('recipient_id', uid)
      .eq('sender_id', peer)
      .is('read_at', null)
  }

  // ── Reactions ────────────────────────────────────────────────────────────
  // All reaction DB access is wrapped so a missing table (before 0041 is pushed)
  // degrades to "no reactions" instead of throwing into the chat.

  async function loadReactions(): Promise<void> {
    const ids = messages.value.map((m) => m.id)
    if (!ids.length) { reactions.value = {}; return }
    try {
      const { data, error: err } = await supabase
        .from('dm_message_reactions')
        .select('message_id, user_id, emoji')
        .in('message_id', ids)
      if (err) return
      const next: Record<string, MessageReaction[]> = {}
      for (const r of (data ?? []) as MessageReaction[]) (next[r.message_id] ??= []).push(r)
      reactions.value = next
    } catch { /* table not migrated yet — leave reactions empty */ }
  }

  async function toggleReaction(messageId: string, emoji: string): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const mine = (reactions.value[messageId] ?? []).find((r) => r.user_id === uid && r.emoji === emoji)
    try {
      if (mine) {
        const { error: err } = await supabase
          .from('dm_message_reactions')
          .delete()
          .eq('message_id', messageId)
          .eq('user_id', uid)
          .eq('emoji', emoji)
        if (err) return { error: 'failed' }
        reactions.value = {
          ...reactions.value,
          [messageId]: (reactions.value[messageId] ?? []).filter((r) => !(r.user_id === uid && r.emoji === emoji))
        }
      } else {
        const { error: err } = await supabase
          .from('dm_message_reactions')
          .insert({ message_id: messageId, user_id: uid, emoji })
        if (err) return { error: 'failed' }
        reactions.value = {
          ...reactions.value,
          [messageId]: [...(reactions.value[messageId] ?? []), { message_id: messageId, user_id: uid, emoji }]
        }
      }
      return {}
    } catch {
      return { error: 'failed' }
    }
  }

  // ── Typing ───────────────────────────────────────────────────────────────

  /** Broadcast that the viewer is typing, throttled to one ping per interval. */
  function notifyTyping(): void {
    if (!typingChannel) return
    const uid = auth.userId.value
    if (!uid) return
    const now = Date.now()
    if (now - lastPingAt < TYPING_PING_MS) return
    lastPingAt = now
    void typingChannel.send({ type: 'broadcast', event: 'typing', payload: { from: uid } })
  }

  function markPeerTyping(): void {
    peerTyping.value = true
    if (typingTimer) clearTimeout(typingTimer)
    typingTimer = setTimeout(() => { peerTyping.value = false }, TYPING_TTL_MS)
  }

  // ── Realtime lifecycle ─────────────────────────────────────────────────────

  function pairTopic(uid: string, peer: string): string {
    return [uid, peer].sort().join('-')
  }

  function stopRealtime(): void {
    for (const c of [channel, typingChannel, reactionChannel]) if (c) void supabase.removeChannel(c)
    channel = typingChannel = reactionChannel = null
    if (typingTimer) { clearTimeout(typingTimer); typingTimer = null }
    peerTyping.value = false
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    const uid = auth.userId.value
    const peer = peerId.value
    if (!uid || !peer) return
    stopRealtime()

    channel = supabase
      .channel(`community-dm-${++channelSeq}`)
      // Incoming messages from this peer. Filtering by recipient=me works even
      // for a brand-new conversation whose id we didn't know at open time.
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'dm_messages', filter: `recipient_id=eq.${uid}` },
        (payload) => {
          const row = payload.new as DirectMessage
          if (row.sender_id !== peer) return
          upsert(row)
          peerTyping.value = false
          void markRead()
        }
      )
      // The peer read our messages → reflect their read_at so "Seen" appears live.
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'dm_messages', filter: `sender_id=eq.${uid}` },
        (payload) => {
          const row = payload.new as DirectMessage
          if (row.recipient_id !== peer) return
          applyChange(row)
        }
      )
      // The peer edited or took back one of their messages.
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'dm_messages', filter: `recipient_id=eq.${uid}` },
        (payload) => {
          const row = payload.new as DirectMessage
          if (row.sender_id !== peer) return
          applyChange(row)
        }
      )
      .subscribe()

    // Shared broadcast topic so both peers hear each other typing.
    typingChannel = supabase
      .channel(`dm-typing-${pairTopic(uid, peer)}`)
      .on('broadcast', { event: 'typing' }, (msg) => {
        const from = (msg.payload as { from?: string })?.from
        if (from === peer) markPeerTyping()
      })
      .subscribe()

    // Reactions on its own channel so a not-yet-migrated table can't break the
    // message stream. RLS scopes events to this viewer's conversations.
    reactionChannel = supabase
      .channel(`dm-reactions-${channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'dm_message_reactions' },
        () => { void loadReactions() }
      )
      .subscribe()
  }

  return {
    messages,
    reactions,
    loading,
    loadingMore,
    hasMore,
    sending,
    error,
    peerId,
    peerTyping,
    loadFor,
    loadOlder,
    send,
    sendImages,
    edit,
    remove,
    markRead,
    toggleReaction,
    notifyTyping,
    startRealtime,
    stopRealtime
  }
}
