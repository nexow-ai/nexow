// A profile's public "Community" activity timeline: the merged stream of posts
// they published, comments they wrote, and posts they liked (the profile_activity
// RPC), keyset-paginated newest-first and kept live over Realtime for that
// profile's own posts (new posts + count bumps).
//
// Powers the right half of the public /<username> page. Read-only and anon-safe.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { onBeforeUnmount, ref } from 'vue'
import type { Database } from '~/types/database.types'
import type {
  ProfileActivityItem,
  ProfileActivityKind,
  ProfileActivityRow,
  ProfileFeedMedia
} from '~/types/profileFeed'

export type ActivityFilter = ProfileActivityKind | null

const PAGE_SIZE = 24

// Unique channel topic per subscription (see useCommunityFeed for the rationale).
let channelSeq = 0

function parseMedia(value: ProfileActivityRow['media']): ProfileFeedMedia[] {
  return Array.isArray(value) ? (value as unknown as ProfileFeedMedia[]) : []
}

function toItem(row: ProfileActivityRow): ProfileActivityItem {
  const { media, activity_type, ...rest } = row
  return { ...rest, activity_type: activity_type as ProfileActivityKind, media: parseMedia(media) }
}

function sortDesc(items: ProfileActivityItem[]): ProfileActivityItem[] {
  return [...items].sort((a, b) => Date.parse(b.activity_at) - Date.parse(a.activity_at))
}

export function useProfileActivity() {
  const supabase = useSupabaseClient<Database>()

  const items = ref<ProfileActivityItem[]>([])
  const filter = ref<ActivityFilter>(null)
  const loading = ref(false)
  const loadingMore = ref(false)
  const error = ref<string | null>(null)
  /** No older pages left for the current profile + filter. */
  const done = ref(false)
  const live = ref(false)

  let profileId: string | null = null
  let channel: RealtimeChannel | null = null
  let refreshing = false

  async function fetchPage(before: string | null): Promise<ProfileActivityItem[]> {
    if (!profileId) return []
    const { data, error: err } = await supabase.rpc('profile_activity', {
      p_profile_id: profileId,
      p_before: before,
      p_limit: PAGE_SIZE,
      p_type: filter.value
    })
    if (err) throw new Error(err.message?.trim() || 'Could not load activity')
    return (data ?? []).map(toItem)
  }

  /** Merge rows into the loaded window: replace existing ids, add new, re-sort. */
  function mergeItems(rows: ProfileActivityItem[]) {
    if (!rows.length) return
    const byId = new Map(items.value.map((it) => [it.activity_id, it]))
    for (const row of rows) byId.set(row.activity_id, row)
    items.value = sortDesc([...byId.values()])
  }

  async function loadInitial(id: string, nextFilter: ActivityFilter = filter.value): Promise<void> {
    profileId = id
    filter.value = nextFilter
    loading.value = true
    error.value = null
    done.value = false
    try {
      const page = await fetchPage(null)
      items.value = sortDesc(page)
      done.value = page.length < PAGE_SIZE
      startRealtime()
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    if (loadingMore.value || done.value || !items.value.length) return
    loadingMore.value = true
    try {
      const cursor = items.value[items.value.length - 1]!.activity_at
      const page = await fetchPage(cursor)
      mergeItems(page)
      if (page.length < PAGE_SIZE) done.value = true
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loadingMore.value = false
    }
  }

  async function setFilter(next: ActivityFilter): Promise<void> {
    if (filter.value === next || !profileId) return
    await loadInitial(profileId, next)
  }

  /** Pull the newest page and merge — used when Realtime signals a change. */
  async function refreshNewest(): Promise<void> {
    if (refreshing) return
    refreshing = true
    try {
      mergeItems(await fetchPage(null))
    } catch {
      // Best-effort; the next interaction reconciles.
    } finally {
      refreshing = false
    }
  }

  function stopRealtime() {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
    live.value = false
  }

  function startRealtime() {
    if (!import.meta.client || !profileId) return
    stopRealtime()
    const id = profileId
    channel = supabase
      .channel(`profile-activity-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_posts', filter: `profile_id=eq.${id}` },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            const postId = (payload.old as { id?: string }).id
            if (postId) items.value = items.value.filter((it) => it.post_id !== postId)
            return
          }
          const row = payload.new as { id: string; like_count?: number; comment_count?: number; view_count?: number; body?: string | null }
          const touched = items.value.filter((it) => it.post_id === row.id)
          if (touched.length) {
            for (const it of touched) {
              if (typeof row.like_count === 'number') it.like_count = row.like_count
              if (typeof row.comment_count === 'number') it.comment_count = row.comment_count
              if (typeof row.view_count === 'number') it.view_count = row.view_count
              if (row.body !== undefined) it.post_body = row.body
            }
          } else if (payload.eventType === 'INSERT') {
            void refreshNewest()
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'profile_post_likes', filter: `profile_id=eq.${id}` },
        () => { void refreshNewest() }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'profile_post_comments', filter: `profile_id=eq.${id}` },
        () => { void refreshNewest() }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profiles' },
        (payload) => {
          const row = payload.new as {
            id: string
            username?: string | null
            display_name?: string | null
            avatar_url?: string | null
            country_code?: string | null
            accent_color?: string | null
          }
          for (const it of items.value) {
            if (it.author_id !== row.id) continue
            if (row.username !== undefined) it.author_username = row.username
            if (row.display_name !== undefined) it.author_display_name = row.display_name
            if (row.avatar_url !== undefined) it.author_avatar_url = row.avatar_url
            if (row.country_code !== undefined) it.author_country_code = row.country_code
            if (row.accent_color !== undefined) it.author_accent_color = row.accent_color
          }
        }
      )
      .subscribe((status) => {
        live.value = status === 'SUBSCRIBED'
      })
  }

  onBeforeUnmount(stopRealtime)

  return {
    items,
    filter,
    loading,
    loadingMore,
    error,
    done,
    live,
    loadInitial,
    loadMore,
    refreshNewest,
    setFilter,
    stopRealtime
  }
}
