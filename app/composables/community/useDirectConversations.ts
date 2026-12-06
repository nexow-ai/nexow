// The DM "inbox": one row per 1:1 conversation the viewer is part of, newest
// first, with the peer's profile and the denormalized last-message preview from
// dm_conversations (no join needed — the send RPC keeps those fields fresh).
//
// Singleton (module-level refs) like useCommunityFriends / useCommunityNotifications
// so the Messages tab's inbox and any unread math share one live source. The owning
// component drives load/start/stop off the Account panel's open + auth state.
//
// Unread counts are NOT owned here — they live in useCommunityFriends.unreadByPeer
// (keyed by peer id) so the badge math has a single source of truth. The inbox row
// simply looks its peer up there.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { ref } from 'vue'
import type { Database } from '~/types/database.types'

export interface ConversationPeer {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

export interface Conversation {
  id: string
  peer: ConversationPeer
  lastMessageBody: string | null
  lastMessageAt: string | null
  /** The viewer sent the last message (so the inbox can show a "You: " prefix). */
  lastMessageMine: boolean
}

const conversations = ref<Conversation[]>([])
const loading = ref(false)

let channel: RealtimeChannel | null = null
let channelSeq = 0
// Refcounted like useDmPresence: the dock popup and the Community / Account
// Inbox hubs can each hold the channel without tearing it down under the others.
let refCount = 0

export function useDirectConversations() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  async function fetchPeers(ids: string[]): Promise<Map<string, ConversationPeer>> {
    const map = new Map<string, ConversationPeer>()
    const unique = [...new Set(ids)]
    if (!unique.length) return map
    const { data } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', unique)
    for (const p of data ?? []) map.set(p.id, p)
    return map
  }

  async function load(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { conversations.value = []; return }
    loading.value = true
    try {
      // RLS restricts this to the viewer's own conversations and hides any pair
      // with an active block; the .or() just narrows to rows that name the viewer.
      const { data } = await supabase
        .from('dm_conversations')
        .select('id, profile_a, profile_b, last_message_at, last_message_body, last_message_sender_id')
        .or(`profile_a.eq.${uid},profile_b.eq.${uid}`)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(100)
      const rows = (data ?? []).filter((r) => r.last_message_at) // only started threads
      const peerIds = rows.map((r) => (r.profile_a === uid ? r.profile_b : r.profile_a))
      const peers = await fetchPeers(peerIds)
      conversations.value = rows.map((r) => {
        const peerId = r.profile_a === uid ? r.profile_b : r.profile_a
        return {
          id: r.id,
          peer: peers.get(peerId) ?? { id: peerId, username: null, display_name: null, avatar_url: null },
          lastMessageBody: r.last_message_body,
          lastMessageAt: r.last_message_at,
          lastMessageMine: r.last_message_sender_id === uid
        }
      })
    } finally {
      loading.value = false
    }
  }

  function stopRealtime(): void {
    refCount = Math.max(0, refCount - 1)
    if (refCount > 0 || !channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    const uid = auth.userId.value
    if (!uid) return
    refCount += 1
    if (channel) return
    // No column filter: Realtime enforces RLS per subscriber, so we only receive
    // changes to conversations the viewer participates in. Any insert (new thread)
    // or update (last-message bump on either side) re-pulls the ordered list — the
    // set is small, so a reload is simpler and always correct.
    channel = supabase
      .channel(`dm-conversations-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'dm_conversations' },
        () => { void load() }
      )
      .subscribe()
  }

  return { conversations, loading, load, startRealtime, stopRealtime }
}
