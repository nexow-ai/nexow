// The Community notifications inbox. Singleton (module-level refs) so the panel
// header badge and the inbox list share one source — mirrors useAuth. The panel
// owns start/stop over its open state; there's deliberately no onBeforeUnmount
// here (module state must outlive any single component).

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommentAuthor, CommunityNotification, ProfileNotification } from '~/types/profileFeed'

const PAGE_SIZE = 50

/** The answerable subset: notification types the You tab's inbox surfaces for
 *  an inline reply. Likes and follows are informational and stay popup-only. */
export const ANSWERABLE_NOTIFICATION_TYPES = ['comment', 'reply', 'mention'] as const

const items = ref<CommunityNotification[]>([])
const loading = ref(false)
const loadingMore = ref(false)
/** Older notifications exist past the loaded window. */
const hasMore = ref(false)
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

  async function fetchPage(before: string | null): Promise<CommunityNotification[] | null> {
    const uid = auth.userId.value
    if (!uid) return null
    let query = supabase
      .from('profile_notifications')
      .select('*')
      .eq('recipient_id', uid)
      .order('created_at', { ascending: false })
      .limit(PAGE_SIZE)
    if (before) query = query.lt('created_at', before)
    const { data, error } = await query
    if (error) return null
    const rows = data ?? []
    const actors = await fetchActors(rows.map((row) => row.actor_id))
    return rows.map((row) => ({ ...row, actor: actors.get(row.actor_id) ?? null }))
  }

  async function load(): Promise<void> {
    if (!auth.userId.value) {
      items.value = []
      hasMore.value = false
      return
    }
    loading.value = true
    try {
      const page = await fetchPage(null)
      if (!page) return
      items.value = page
      hasMore.value = page.length === PAGE_SIZE
    } finally {
      loading.value = false
    }
  }

  /** Keyset walk past the oldest loaded notification. */
  async function loadMore(): Promise<void> {
    const oldest = items.value[items.value.length - 1]
    if (!oldest || loadingMore.value) return
    loadingMore.value = true
    try {
      const page = await fetchPage(oldest.created_at)
      if (!page) return
      const known = new Set(items.value.map((n) => n.id))
      items.value = [...items.value, ...page.filter((n) => !known.has(n.id))]
      hasMore.value = page.length === PAGE_SIZE
    } finally {
      loadingMore.value = false
    }
  }

  async function markAllRead(): Promise<void> {
    const uid = auth.userId.value
    if (!uid || !unreadCount.value) return
    for (const n of items.value) n.read = true
    await supabase.from('profile_notifications').update({ read: true }).eq('recipient_id', uid).eq('read', false)
  }

  /** Optimistic single-row read flip (fired when a notification is clicked). */
  async function markOneRead(notification: CommunityNotification): Promise<void> {
    if (notification.read) return
    notification.read = true
    await supabase.from('profile_notifications').update({ read: true }).eq('id', notification.id)
  }

  /** Optimistic single-row delete (the hover ✕ on a row). */
  async function removeOne(notification: CommunityNotification): Promise<void> {
    items.value = items.value.filter((n) => n.id !== notification.id)
    await supabase.from('profile_notifications').delete().eq('id', notification.id)
  }

  /** Empty the whole inbox (loaded window and beyond). */
  async function clearAll(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) return
    items.value = []
    hasMore.value = false
    await supabase.from('profile_notifications').delete().eq('recipient_id', uid)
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

  return { items, loading, loadingMore, hasMore, unreadCount, load, loadMore, markAllRead, markOneRead, removeOne, clearAll, startRealtime, stopRealtime }
}
