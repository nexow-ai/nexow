// One group DM thread (per-instance, argument groupId): history, send, live
// inserts, and emoji reactions (0183). Sends go through the
// send_dm_group_message RPC (member check + preview denormalization + rate
// guard); realtime is filtered to this group, reactions included.

import { onBeforeUnmount, ref } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { CommentAuthor } from '~/types/profileFeed'
import { parseDmAttachments, type DmAttachment } from '~/utils/community/dmMedia'

export interface DmGroupMessage {
  id: string
  senderId: string
  body: string
  /** Photos and videos sent with the message (0154). */
  attachments: DmAttachment[]
  createdAt: string
  /** Set when the author changed the text (0155). */
  editedAt: string | null
  /** Set when the author took the message back for everyone (0155). */
  deletedAt: string | null
  sender: CommentAuthor | null
}

export interface DmGroupReaction {
  message_id: string
  user_id: string
  emoji: string
}

// History window, both for the initial open and for each "load older" step.
const PAGE_SIZE = 50

let channelSeq = 0

export function useDmGroupChat(groupId: string) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const messages = ref<DmGroupMessage[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  /** Set when history could not be read — the thread must not render a failed
   *  load as "no messages yet", which is what swallowing the error did. */
  const error = ref<string | null>(null)
  const sending = ref(false)
  /** Reactions by message id. Empty, never an error, before 0183 is pushed. */
  const reactions = ref<Record<string, DmGroupReaction[]>>({})

  let channel: RealtimeChannel | null = null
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

  type GroupRow = {
    id: string
    sender_id: string
    body: string
    attachments?: unknown
    created_at: string
    edited_at?: string | null
    deleted_at?: string | null
  }

  async function toMessages(rows: GroupRow[]): Promise<DmGroupMessage[]> {
    await resolveSenders(rows.map((row) => row.sender_id))
    return rows.map((row) => ({
      id: row.id,
      senderId: row.sender_id,
      body: row.body,
      attachments: parseDmAttachments(row.attachments),
      createdAt: row.created_at,
      editedAt: row.edited_at ?? null,
      deletedAt: row.deleted_at ?? null,
      sender: senders.get(row.sender_id) ?? null
    }))
  }

  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    hasMore.value = false
    try {
      const { data, error: err } = await supabase
        .from('dm_group_messages')
        .select('*')
        .eq('group_id', groupId)
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE + 1)
      if (err) { error.value = err.message || 'failed'; return }
      const rows = (data ?? []) as GroupRow[]
      hasMore.value = rows.length > PAGE_SIZE
      messages.value = await toMessages(rows.slice(0, PAGE_SIZE).reverse())
      await loadReactions()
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
        .from('dm_group_messages')
        .select('*')
        .eq('group_id', groupId)
        .lt('created_at', oldest.createdAt)
        .order('created_at', { ascending: false })
        .limit(PAGE_SIZE + 1)
      if (err) { error.value = err.message || 'failed'; return }
      const rows = (data ?? []) as GroupRow[]
      hasMore.value = rows.length > PAGE_SIZE
      const older = await toMessages(rows.slice(0, PAGE_SIZE).reverse())
      if (!older.length) { hasMore.value = false; return }
      const seen = new Set(messages.value.map((m) => m.id))
      messages.value = [...older.filter((m) => !seen.has(m.id)), ...messages.value]
      await loadReactions()
    } finally {
      loadingMore.value = false
    }
  }

  async function appendRow(row: GroupRow): Promise<void> {
    if (messages.value.some((m) => m.id === row.id)) return
    const [mapped] = await toMessages([row])
    if (mapped) messages.value = [...messages.value, mapped]
  }

  /** An edit or a delete, from the RPC or from Realtime, applied in place. */
  function applyChange(row: GroupRow): void {
    const target = messages.value.find((m) => m.id === row.id)
    if (!target) return
    target.body = row.body
    target.attachments = parseDmAttachments(row.attachments)
    target.editedAt = row.edited_at ?? null
    target.deletedAt = row.deleted_at ?? null
  }

  /** Change the text of one of the viewer's messages (15-minute window). */
  async function edit(id: string, text: string): Promise<{ error?: string }> {
    const body = text.trim()
    if (!body) return { error: 'empty' }
    const { data, error } = await supabase.rpc('edit_dm_group_message', { p_message: id, p_body: body })
    if (error) return { error: error.message?.trim() || 'failed' }
    if (data) applyChange(data as GroupRow)
    return {}
  }

  /** Hide a message for the viewer, or — their own, within 48 hours — take it
   *  back for everyone, removing its photos and videos from storage. */
  async function remove(id: string, forEveryone: boolean): Promise<{ error?: string }> {
    const { data, error } = await supabase.rpc('delete_dm_group_message', { p_message: id, p_for_everyone: forEveryone })
    if (error) return { error: error.message?.trim() || 'failed' }
    const result = (data ?? {}) as { hidden?: boolean, paths?: string[] }
    if (result.hidden) {
      messages.value = messages.value.filter((m) => m.id !== id)
      return {}
    }
    const target = messages.value.find((m) => m.id === id)
    if (target) {
      target.body = ''
      target.attachments = []
      target.editedAt = null
      target.deletedAt = new Date().toISOString()
    }
    if (result.paths?.length) {
      try {
        await supabase.storage.from('dm-media').remove(result.paths)
      } catch {
        // Best effort: the row no longer names the files.
      }
    }
    return {}
  }

  // ── Reactions (0183) ─────────────────────────────────────────────────────
  // Wrapped like the 1:1 thread's: a missing table degrades to "no reactions".

  async function loadReactions(): Promise<void> {
    const ids = messages.value.map((m) => m.id)
    if (!ids.length) { reactions.value = {}; return }
    try {
      const { data, error: err } = await supabase
        .from('dm_group_message_reactions')
        .select('message_id, user_id, emoji')
        .in('message_id', ids)
      if (err) return
      const next: Record<string, DmGroupReaction[]> = {}
      for (const r of (data ?? []) as DmGroupReaction[]) (next[r.message_id] ??= []).push(r)
      reactions.value = next
    } catch { /* table not migrated yet */ }
  }

  function putReaction(r: DmGroupReaction, present: boolean): void {
    const list = reactions.value[r.message_id] ?? []
    const has = list.some((x) => x.user_id === r.user_id && x.emoji === r.emoji)
    if (present === has) return
    reactions.value = {
      ...reactions.value,
      [r.message_id]: present
        ? [...list, r]
        : list.filter((x) => !(x.user_id === r.user_id && x.emoji === r.emoji))
    }
  }

  /** Add or remove the viewer's emoji on a message, optimistically. */
  async function toggleReaction(messageId: string, emoji: string): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const mine: DmGroupReaction = { message_id: messageId, user_id: uid, emoji }
    const had = (reactions.value[messageId] ?? []).some((r) => r.user_id === uid && r.emoji === emoji)
    putReaction(mine, !had)
    try {
      const { error: err } = had
        ? await supabase
          .from('dm_group_message_reactions')
          .delete()
          .eq('message_id', messageId)
          .eq('user_id', uid)
          .eq('emoji', emoji)
        : await supabase
          .from('dm_group_message_reactions')
          .insert({ message_id: messageId, group_id: groupId, user_id: uid, emoji })
      if (err) { putReaction(mine, had); return { error: 'failed' } }
      return {}
    } catch {
      putReaction(mine, had)
      return { error: 'failed' }
    }
  }

  /** Send a message. Returns an i18n error code on failure. */
  async function send(text: string): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const body = text.trim()
    if (!body) return { error: 'empty' }
    sending.value = true
    try {
      const { data, error } = await supabase.rpc('send_dm_group_message', {
        p_group: groupId,
        p_body: body
      })
      if (error || !data) return { error: 'failed' }
      await appendRow({ id: data, sender_id: uid, body, created_at: new Date().toISOString() })
      return {}
    } finally {
      sending.value = false
    }
  }

  /** Send pictures (pasted or picked) as one message. */
  async function sendImages(files: File[], caption = ''): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    if (!files.length) return { error: 'empty' }
    sending.value = true
    try {
      const up = await useDmMediaUpload().uploadImages(files, dmGroupFolder(groupId), uid)
      if (up.error || !up.attachments) return { error: up.error ?? 'failed' }
      const body = caption.trim()
      const { data, error } = await supabase.rpc('send_dm_group_message_media', {
        p_group: groupId,
        p_body: body,
        p_attachments: up.attachments as unknown as import('~/types/database.types').Json
      })
      if (error || !data) return { error: 'failed' }
      await appendRow({ id: data, sender_id: uid, body, attachments: up.attachments, created_at: new Date().toISOString() })
      return {}
    } finally {
      sending.value = false
    }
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
      .channel(`dm-group-chat-${groupId}-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'dm_group_messages', filter: `group_id=eq.${groupId}` },
        (payload) => {
          void appendRow(payload.new as GroupRow)
        }
      )
      // Edits and deletes by any member.
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'dm_group_messages', filter: `group_id=eq.${groupId}` },
        (payload) => {
          applyChange(payload.new as GroupRow)
        }
      )
      // Any member's reactions (replica identity full, so deletes carry the row).
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'dm_group_message_reactions', filter: `group_id=eq.${groupId}` },
        (payload) => {
          const row = payload.new as Partial<DmGroupReaction>
          if (row.message_id && row.user_id && row.emoji) putReaction(row as DmGroupReaction, true)
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'dm_group_message_reactions' },
        (payload) => {
          const old = (payload.old ?? {}) as Partial<DmGroupReaction> & { group_id?: string }
          if (old.group_id !== groupId || !old.message_id || !old.user_id || !old.emoji) return
          putReaction(old as DmGroupReaction, false)
        }
      )
      .subscribe()
  }

  onBeforeUnmount(stopRealtime)

  return {
    messages,
    loading,
    loadingMore,
    hasMore,
    error,
    sending,
    reactions,
    load,
    loadOlder,
    send,
    sendImages,
    edit,
    remove,
    toggleReaction,
    startRealtime,
    stopRealtime
  }
}
