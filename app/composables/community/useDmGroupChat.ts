// One group DM thread (per-instance, argument groupId): history, send, live
// inserts. Sends go through the send_dm_group_message RPC (member check +
// preview denormalization + rate guard); realtime is filtered to this group.

import { onBeforeUnmount, ref } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { CommentAuthor } from '~/types/profileFeed'

export interface DmGroupMessage {
  id: string
  senderId: string
  body: string
  createdAt: string
  sender: CommentAuthor | null
}

const HISTORY_LIMIT = 200

let channelSeq = 0

export function useDmGroupChat(groupId: string) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const messages = ref<DmGroupMessage[]>([])
  const loading = ref(false)
  const sending = ref(false)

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

  async function load(): Promise<void> {
    loading.value = true
    try {
      const { data, error } = await supabase
        .from('dm_group_messages')
        .select('*')
        .eq('group_id', groupId)
        .order('created_at', { ascending: false })
        .limit(HISTORY_LIMIT)
      if (error) return
      const rows = (data ?? []).reverse()
      await resolveSenders(rows.map((row) => row.sender_id))
      messages.value = rows.map((row) => ({
        id: row.id,
        senderId: row.sender_id,
        body: row.body,
        createdAt: row.created_at,
        sender: senders.get(row.sender_id) ?? null
      }))
    } finally {
      loading.value = false
    }
  }

  async function appendRow(row: { id: string, sender_id: string, body: string, created_at: string }): Promise<void> {
    if (messages.value.some((m) => m.id === row.id)) return
    await resolveSenders([row.sender_id])
    messages.value = [...messages.value, {
      id: row.id,
      senderId: row.sender_id,
      body: row.body,
      createdAt: row.created_at,
      sender: senders.get(row.sender_id) ?? null
    }]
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
          void appendRow(payload.new as { id: string, sender_id: string, body: string, created_at: string })
        }
      )
      .subscribe()
  }

  onBeforeUnmount(stopRealtime)

  return { messages, loading, sending, load, send, startRealtime, stopRealtime }
}
