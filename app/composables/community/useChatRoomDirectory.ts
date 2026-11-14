// Global directory of public chat rooms — Community Chat's "browse and join"
// surface. No precedent elsewhere in this codebase: dm_groups has no
// directory concept at all, since it's closed at creation. Membership is
// fetched alongside each page so a row can show "Join" vs "Open" without a
// second round trip per row.
//
// Per-instance (not a singleton) — the directory is a transient browse view,
// unlike the "my rooms" list in useChatRooms.

import { liveStartedAtOf } from '~/composables/community/useChatRooms'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { ref } from 'vue'
import type { Database } from '~/types/database.types'
import { fetchOnlineCounts } from '~/utils/community/roomPresence'

export interface ChatRoomDirectoryEntry {
  id: string
  title: string
  description: string | null
  memberCount: number
  coverUrl: string | null
  coverKind: 'image' | 'video' | null
  messageCount: number
  assetCount: number
  onlineCount: number
  createdAt: string
  lastMessageAt: string
  isMember: boolean
  liveStartedAt: string | null
  /** 0210; null before it, or when the owner didn't pick one. */
  category: string | null
}

/** How the directory is ordered (0210's chat_room_directory): live first then activity,
 *  only the rooms live right now, or the newest rooms. */
export type DirectorySort = 'active' | 'live' | 'new'

const PAGE_SIZE = 20

let directorySeq = 0

export function useChatRoomDirectory() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const rooms = ref<ChatRoomDirectoryEntry[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(false)
  const error = ref<string | null>(null)
  const query = ref('')
  const sort = ref<DirectorySort>('active')
  const category = ref<string | null>(null)
  /** chat_room_directory exists (0210); until then the plain select below, active order only. */
  const sortable = ref(true)

  async function fetchPage(offset: number): Promise<ChatRoomDirectoryEntry[]> {
    if (sortable.value) {
      const { data, error: err } = await supabase.rpc('chat_room_directory', {
        p_sort: sort.value,
        p_category: category.value,
        p_query: query.value.trim() || null,
        p_limit: PAGE_SIZE + 1,
        p_offset: offset
      })
      if (!err) {
        const rows = data ?? []
        hasMore.value = rows.length > PAGE_SIZE
        const page = rows.slice(0, PAGE_SIZE)
        const onlineCounts = await fetchOnlineCounts(supabase, page.map((r) => r.id))
        return page.map((r) => ({
          id: r.id,
          title: r.title,
          description: r.description,
          memberCount: r.member_count,
          coverUrl: r.cover_url,
          coverKind: r.cover_kind as 'image' | 'video' | null,
          messageCount: r.message_count,
          assetCount: r.asset_count,
          onlineCount: onlineCounts.get(r.id) ?? 0,
          createdAt: r.created_at,
          lastMessageAt: r.last_message_at,
          isMember: r.is_member,
          liveStartedAt: r.live_now ? r.live_started_at : null,
          category: r.category
        }))
      }
      // Not there yet (0210 unapplied): fall back to the plain list from here on.
      if (err.code !== 'PGRST202') { error.value = err.message || 'failed'; return [] }
      sortable.value = false
    }
    const uid = auth.userId.value
    let request = supabase
      .from('chat_rooms')
      // `*`: tolerates a database without 0205's live columns yet (see useChatRooms.load).
      .select('*')
      .eq('kind', 'public')
      .order('last_message_at', { ascending: false })
      .range(offset, offset + PAGE_SIZE)
    const trimmed = query.value.trim()
    if (trimmed) request = request.ilike('title', `%${trimmed}%`)

    const { data, error: err } = await request
    if (err) { error.value = err.message || 'failed'; return [] }
    const rowsData = data ?? []
    hasMore.value = rowsData.length > PAGE_SIZE
    const page = rowsData.slice(0, PAGE_SIZE)
    const ids = page.map((r) => r.id)

    let memberIds = new Set<string>()
    if (uid && ids.length) {
      const { data: memberships } = await supabase
        .from('chat_room_members')
        .select('room_id')
        .eq('profile_id', uid)
        .in('room_id', ids)
      memberIds = new Set((memberships ?? []).map((m) => m.room_id))
    }
    const onlineCounts = await fetchOnlineCounts(supabase, ids)

    return page.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      memberCount: r.member_count,
      coverUrl: r.cover_url,
      coverKind: r.cover_kind as 'image' | 'video' | null,
      messageCount: r.message_count,
      assetCount: r.asset_count,
      onlineCount: onlineCounts.get(r.id) ?? 0,
      createdAt: r.created_at,
      lastMessageAt: r.last_message_at,
      isMember: memberIds.has(r.id),
      liveStartedAt: liveStartedAtOf(r),
      category: typeof (r as { category?: unknown }).category === 'string' ? (r as { category: string }).category : null
    }))
  }

  /** Fresh search (replaces the list). Pass '' to browse the whole directory. `options`
   *  changes the order or the category filter along with it. */
  async function search(q: string, options: { sort?: DirectorySort, category?: string | null } = {}): Promise<void> {
    query.value = q
    if (options.sort) sort.value = options.sort
    if (options.category !== undefined) category.value = options.category
    loading.value = true
    error.value = null
    try {
      rooms.value = await fetchPage(0)
    } finally {
      loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    if (loadingMore.value || !hasMore.value) return
    loadingMore.value = true
    try {
      const page = await fetchPage(rooms.value.length)
      const seen = new Set(rooms.value.map((r) => r.id))
      rooms.value = [...rooms.value, ...page.filter((r) => !seen.has(r.id))]
    } finally {
      loadingMore.value = false
    }
  }

  // ---- Live: a listed room going live (or ending) shows at once, without a reload. ----------
  // Only patches rooms already in the list — the directory's order and paging stay put.
  let channel: RealtimeChannel | null = null
  function startLive(): void {
    if (!import.meta.client || channel) return
    channel = supabase
      .channel(`chat-room-directory-${++directorySeq}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_rooms' }, (payload) => {
        const row = payload.new as Record<string, unknown>
        if (typeof row.id !== 'string' || !rooms.value.some((r) => r.id === row.id)) return
        rooms.value = rooms.value.map((r) => (r.id === row.id
          ? {
              ...r,
              liveStartedAt: liveStartedAtOf(row),
              lastMessageAt: typeof row.last_message_at === 'string' ? row.last_message_at : r.lastMessageAt
            }
          : r))
      })
      .subscribe()
  }
  function stopLive(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  return { rooms, loading, loadingMore, hasMore, error, query, sort, category, sortable, search, loadMore, startLive, stopLive }
}
