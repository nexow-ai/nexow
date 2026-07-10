// A single 1:1 DM conversation: load history, send (via the security-definer
// send_direct_message RPC, which enforces the asymmetric permission rule and
// lazily creates the conversation), mark received messages read, and keep the
// thread live over Realtime.
//
// Per-chat instance (not a singleton): the CommunityChat view creates one for
// the peer it renders and disposes it on unmount. The panel-wide unread badge
// lives in useCommunityContacts instead.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { ref } from 'vue'
import type { Database } from '~/types/database.types'

export interface DirectMessage {
  id: string
  conversation_id: string
  sender_id: string
  recipient_id: string
  body: string
  read_at: string | null
  created_at: string
}

// Unique channel topic per subscription (a fixed name hands back an already-
// subscribed channel across chat opens, and re-adding listeners throws).
let channelSeq = 0

export function useCommunityMessages() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const messages = ref<DirectMessage[]>([])
  const loading = ref(false)
  const sending = ref(false)
  const error = ref<string | null>(null)
  const peerId = ref<string | null>(null)

  let channel: RealtimeChannel | null = null

  function sortAsc(rows: DirectMessage[]): DirectMessage[] {
    return [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  }

  function upsert(row: DirectMessage): void {
    if (messages.value.some((m) => m.id === row.id)) return
    messages.value = sortAsc([...messages.value, row])
  }

  async function loadFor(peer: string): Promise<void> {
    const uid = auth.userId.value
    peerId.value = peer
    messages.value = []
    if (!uid) return
    loading.value = true
    error.value = null
    try {
      // Both directions of the pair. RLS already restricts to the viewer's own
      // conversations and hides threads with an active block between the two.
      const { data, error: err } = await supabase
        .from('dm_messages')
        .select('*')
        .or(`and(sender_id.eq.${uid},recipient_id.eq.${peer}),and(sender_id.eq.${peer},recipient_id.eq.${uid})`)
        .order('created_at', { ascending: true })
        .limit(200)
      if (err) { error.value = err.message; return }
      messages.value = sortAsc((data ?? []) as DirectMessage[])
      await markRead()
    } finally {
      loading.value = false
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

  function stopRealtime(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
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
          void markRead()
        }
      )
      .subscribe()
  }

  return {
    messages,
    loading,
    sending,
    error,
    peerId,
    loadFor,
    send,
    markRead,
    startRealtime,
    stopRealtime
  }
}
