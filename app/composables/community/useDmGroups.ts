// Group DM inbox: one row per group the viewer belongs to, newest activity
// first, with the denormalized last-message preview (kept fresh by the
// send_dm_group_message RPC). Unread = activity past the viewer's own read
// cursor and not sent by them.
//
// Singleton (module-level refs) like useDirectConversations; CommunityPanel
// drives load/start/stop off panel-open + auth, and the auth-scoped realtime
// keeps the unread math live for the header badge.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import type { Database } from '~/types/database.types'

export interface DmGroup {
  id: string
  title: string
  creatorId: string
  lastMessageAt: string
  lastMessagePreview: string | null
  /** The viewer sent the last message ("You: " prefix, never unread). */
  lastMessageMine: boolean
  unread: boolean
}

const groups = ref<DmGroup[]>([])
const loading = ref(false)

let channel: RealtimeChannel | null = null
let channelSeq = 0

const unreadGroupCount = computed(() => groups.value.filter((g) => g.unread).length)

export function useDmGroups() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  async function load(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { groups.value = []; return }
    loading.value = true
    try {
      // The inbox as the viewer may see it (dm_inbox_groups): the preview and
      // unread count come from their own reading window, so a member added
      // today never sees the line said before they arrived. Groups they left
      // stay readable on mobile, which has the read-only thread; here the
      // list keeps the groups they are in. Before the function is deployed,
      // the two-table read below.
      const inbox = await supabase.rpc('dm_inbox_groups')
      if (!inbox.error && Array.isArray(inbox.data)) {
        groups.value = inbox.data
          .filter((row) => !row.left_at)
          .map((row) => ({
            id: row.id,
            title: row.title,
            creatorId: row.creator_id,
            lastMessageAt: row.last_message_at ?? row.joined_at,
            lastMessagePreview: row.last_message_preview,
            lastMessageMine: row.last_message_sender_id === uid,
            unread: row.unread_count > 0
          }))
        return
      }
      // RLS already scopes both queries to the viewer's memberships.
      const [{ data: rows }, { data: memberships }] = await Promise.all([
        supabase
          .from('dm_groups')
          .select('id, creator_id, title, last_message_at, last_message_preview, last_message_sender_id')
          .order('last_message_at', { ascending: false })
          .limit(100),
        supabase
          .from('dm_group_members')
          .select('group_id, last_read_at')
          .eq('profile_id', uid)
      ])
      const readAt = new Map((memberships ?? []).map((m) => [m.group_id, m.last_read_at]))
      groups.value = (rows ?? []).map((row) => {
        const mine = row.last_message_sender_id === uid
        const cursor = readAt.get(row.id)
        return {
          id: row.id,
          title: row.title,
          creatorId: row.creator_id,
          lastMessageAt: row.last_message_at,
          lastMessagePreview: row.last_message_preview,
          lastMessageMine: mine,
          unread: !mine
            && !!row.last_message_preview
            && (!cursor || Date.parse(row.last_message_at) > Date.parse(cursor))
        }
      })
    } finally {
      loading.value = false
    }
  }

  /** Create a group from the viewer's friends. Returns an i18n error code on failure. */
  async function createGroup(title: string, memberIds: string[]): Promise<{ groupId?: string, error?: string }> {
    if (!auth.userId.value) return { error: 'notSignedIn' }
    const { data, error } = await supabase.rpc('create_dm_group', {
      p_title: title,
      p_members: memberIds
    })
    if (error || !data) {
      const message = error?.message ?? ''
      if (message.includes('not_a_friend')) return { error: 'notAFriend' }
      if (message.includes('members_required')) return { error: 'membersRequired' }
      if (message.includes('too_many_members')) return { error: 'tooManyMembers' }
      return { error: 'failed' }
    }
    await load()
    return { groupId: data }
  }

  /** Advance the viewer's read cursor for a group. */
  async function markRead(groupId: string): Promise<void> {
    const uid = auth.userId.value
    if (!uid) return
    const group = groups.value.find((g) => g.id === groupId)
    if (group) group.unread = false
    await supabase
      .from('dm_group_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('group_id', groupId)
      .eq('profile_id', uid)
  }

  function stopRealtime(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    if (!auth.userId.value) return
    stopRealtime()
    // No column filter: Realtime enforces RLS per subscriber, so only the
    // viewer's groups arrive. Any change (new group, preview bump) re-pulls the
    // ordered list — the set is small.
    channel = supabase
      .channel(`dm-groups-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'dm_groups' },
        () => { void load() }
      )
      .subscribe()
  }

  return { groups, loading, unreadGroupCount, load, createGroup, markRead, startRealtime, stopRealtime }
}
