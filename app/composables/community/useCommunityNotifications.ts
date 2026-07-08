// The Community notifications inbox. Singleton (module-level refs) so the panel
// header badge and the inbox list share one source — mirrors useAuth. The panel
// owns start/stop over its open state; there's deliberately no onBeforeUnmount
// here (module state must outlive any single component).

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommentAuthor, CommunityNotification, ProfileNotification } from '~/types/profileFeed'

const items = ref<CommunityNotification[]>([])
const loading = ref(false)
let channel: RealtimeChannel | null = null
let channelSeq = 0

const unreadCount = computed(() => items.value.filter((n) => !n.read).length)

export function useCommunityNotifications() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  async function fetchActors(ids: string[]): Promise<Map<string, CommentAuthor>> {
    const byId = new Map<string, CommentAuthor>()
    const unique = [...new Set(ids)]
    if (!unique.length) return byId
    const { data } = await supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', unique)
    for (const row of data ?? []) {
      byId.set(row.id, { username: row.username, display_name: row.display_name, avatar_url: row.avatar_url })
    }
    return byId
  }

  async function load(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) {
      items.value = []
      return
    }
    loading.value = true
    try {
      const { data, error } = await supabase
        .from('profile_notifications')
        .select('*')
        .eq('recipient_id', uid)
        .order('created_at', { ascending: false })
        .limit(50)
      if (error) return
      const rows = data ?? []
      const actors = await fetchActors(rows.map((row) => row.actor_id))
      items.value = rows.map((row) => ({ ...row, actor: actors.get(row.actor_id) ?? null }))
    } finally {
      loading.value = false
    }
  }

  async function markAllRead(): Promise<void> {
    const uid = auth.userId.value
    if (!uid || !unreadCount.value) return
    for (const n of items.value) n.read = true
    await supabase.from('profile_notifications').update({ read: true }).eq('recipient_id', uid).eq('read', false)
  }

  async function prependOne(id: string): Promise<void> {
    const { data } = await supabase.from('profile_notifications').select('*').eq('id', id).maybeSingle()
    if (!data) return
    const row = data as ProfileNotification
    if (items.value.some((n) => n.id === row.id)) return
    const actors = await fetchActors([row.actor_id])
    items.value = [{ ...row, actor: actors.get(row.actor_id) ?? null }, ...items.value]
  }

  function stopRealtime() {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime() {
    if (!import.meta.client) return
    const uid = auth.userId.value
    if (!uid) return
    stopRealtime()
    channel = supabase
      .channel(`community-notifications-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'profile_notifications', filter: `recipient_id=eq.${uid}` },
        (payload) => { void prependOne((payload.new as { id: string }).id) }
      )
      .subscribe()
  }

  return { items, loading, unreadCount, load, markAllRead, startRealtime, stopRealtime }
}
