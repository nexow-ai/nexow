// The aggregated Community feed: the Discover (global latest) and Following
// timelines that back the Community panel. Reads the `community_feed` RPC (posts
// joined to author + counts + per-viewer flags + media), keyset-paginated
// newest-first, and keeps the loaded window live over Realtime.
//
// Phase 1 is read-only: like/follow/comment mutations land in later phases. Counts
// still update live here because the count triggers bump profile_posts, whose
// UPDATE flows through the Realtime publication.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { onBeforeUnmount, ref, watch } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommunityFeedItem, CommunityFeedRow, PostArtifact, ProfileFeedMedia } from '~/types/profileFeed'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'

// 'marketplace' is Discover restricted to widget/artifact posts (the shared-widget
// gallery) — no following filter, kind = 'widget'. 'friends' narrows the feed to
// mutual follows (profile_friends on the server).
export type FeedMode = 'discover' | 'friends' | 'following' | 'marketplace'

/** The user-facing scope pill on the Discover feed (marketplace is not a scope). */
export type FeedScope = Exclude<FeedMode, 'marketplace'>

/** Legacy server post-type filter (Marketplace still forces widget). Content
 *  kind filtering in Discover is client-side via ContentKindFilter chips. */
export type FeedFilter = 'all' | 'image' | 'video' | 'widget'

/** Discover surface: the mosaic ('explore') or the one-post-at-a-time swipe
 *  viewer ('reels'). Content-kind chips filter whichever view is active. */
export type FeedView = 'explore' | 'reels'

const PAGE_SIZE = 20

// Unique channel topic per subscription. A fixed name would make supabase-js hand
// back an already-subscribed channel across panel instances / tab switches, and
// adding listeners to a subscribed channel throws.
let channelSeq = 0

function parseMedia(value: CommunityFeedRow['media']): ProfileFeedMedia[] {
  return Array.isArray(value) ? (value as unknown as ProfileFeedMedia[]) : []
}

/**
 * Widget artifacts are narrowed here (the preview sandbox and ExploreGrid consume
 * them as WidgetArtifact). Screen/workspace posts carry a marketplace PREVIEW and
 * link posts a link-preview snapshot — different shapes, parsed by the card that
 * renders them (MarketplaceAssetPostAttachment / parsePostLinkArtifact) — so they
 * travel through untouched. The cast is the seam: consumers that read `.artifact`
 * as a widget all guard on `kind` first.
 */
function parseArtifact(row: CommunityFeedRow): PostArtifact | null {
  if (row.kind === 'widget') return parseWidgetArtifact(row.artifact)
  if (row.kind === 'screen' || row.kind === 'workspace' || row.kind === 'link') {
    return row.artifact as unknown as PostArtifact
  }
  return null
}

function toItem(row: CommunityFeedRow): CommunityFeedItem {
  const { media, artifact: _artifact, ...rest } = row
  return { ...rest, media: parseMedia(media), artifact: parseArtifact(row) }
}

function sortDesc(items: CommunityFeedItem[]): CommunityFeedItem[] {
  return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
}

export function useCommunityFeed() {
  const supabase = useSupabaseClient<Database>()

  const mode = ref<FeedMode>('discover')
  const filter = ref<FeedFilter>('all')
  /** Hashtag filter (without '#'); null = no tag filter. Marketplace ignores it. */
  const tag = ref<string | null>(null)
  /** Friend-tag filter (a slug the viewer applied to their own friends, e.g.
   *  'friend'); null = every friend. Only meaningful under the friends scope,
   *  and cleared on the way out of it — see loadInitial. */
  const friendTag = ref<string | null>(null)
  const items = ref<CommunityFeedItem[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const error = ref<string | null>(null)
  /** No older pages left for the current mode. */
  const done = ref(false)
  const live = ref(false)

  let insertChannel: RealtimeChannel | null = null
  let patchChannel: RealtimeChannel | null = null
  let patchRebuildTimer: number | null = null
  let patchIdsKey = ''
  let realtimeOn = false
  let refreshing = false

  function feedRpcArgs() {
    const marketplace = mode.value === 'marketplace'
    return {
      p_mode: marketplace ? 'discover' : mode.value,
      p_limit: PAGE_SIZE,
      p_kind: marketplace || filter.value === 'widget' ? 'widget' : null,
      p_media_type: marketplace || filter.value === 'widget' || filter.value === 'all'
        ? null
        : filter.value,
      p_tag: marketplace ? null : tag.value,
      p_friend_tag: mode.value === 'friends' ? friendTag.value : null
    } as const
  }

  async function fetchPage(before: string | null): Promise<CommunityFeedItem[]> {
    const { data, error: err } = await supabase.rpc('community_feed', {
      ...feedRpcArgs(),
      p_before: before
    })
    if (err) throw new Error(err.message?.trim() || 'Could not load the feed')
    return (data ?? []).map(toItem)
  }

  /** Merge rows into the loaded window: replace existing ids, add new, re-sort. */
  function mergeItems(rows: CommunityFeedItem[]) {
    if (!rows.length) return
    const byId = new Map(items.value.map((it) => [it.id, it]))
    for (const row of rows) byId.set(row.id, row)
    items.value = sortDesc([...byId.values()])
  }

  async function loadInitial(next: FeedMode = mode.value, nextFilter: FeedFilter = 'all'): Promise<void> {
    mode.value = next
    filter.value = next === 'marketplace' ? 'all' : nextFilter
    // A friend tag outside the friends scope would filter the feed from a row
    // the viewer can no longer see. Leaving the scope drops it.
    if (next !== 'friends') friendTag.value = null
    loading.value = true
    error.value = null
    done.value = false
    try {
      const page = await fetchPage(null)
      items.value = sortDesc(page)
      done.value = page.length < PAGE_SIZE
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
      const cursor = items.value[items.value.length - 1]!.created_at
      const page = await fetchPage(cursor)
      mergeItems(page)
      if (page.length < PAGE_SIZE) done.value = true
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loadingMore.value = false
    }
  }

  /** Pull the newest page and merge — used when Realtime signals a new post. */
  async function refreshNewest(): Promise<void> {
    if (refreshing) return
    refreshing = true
    try {
      mergeItems(await fetchPage(null))
    } catch {
      // Best-effort; the next interaction or reopen will reconcile.
    } finally {
      refreshing = false
    }
  }

  // Realtime is split so every open client doesn't receive every counter bump
  // in the world:
  //  - insertChannel: global INSERT (new post → refreshNewest) + DELETE. Both
  //    are rare events; the fan-out cost is acceptable.
  //  - patchChannel: UPDATE filtered to the loaded window's ids (like/comment/
  //    install/view counters — the hot path). Rebuilt (debounced) as the window
  //    changes; capped at the newest 100 ids to keep the filter bounded.
  const PATCH_FILTER_CAP = 100

  function onPostChange(payload: { eventType: string, old: unknown, new: unknown }) {
    if (payload.eventType === 'DELETE') {
      const id = (payload.old as { id?: string }).id
      if (id) items.value = items.value.filter((it) => it.id !== id)
      return
    }
    const row = payload.new as { id: string; like_count?: number; comment_count?: number; install_count?: number; view_count?: number; body?: string | null; updated_at?: string }
    const existing = items.value.find((it) => it.id === row.id)
    if (existing) {
      if (typeof row.like_count === 'number') existing.like_count = row.like_count
      if (typeof row.comment_count === 'number') existing.comment_count = row.comment_count
      if (typeof row.install_count === 'number') existing.install_count = row.install_count
      if (typeof row.view_count === 'number') existing.view_count = row.view_count
      if (row.body !== undefined) existing.body = row.body
      if (row.updated_at) existing.updated_at = row.updated_at
    } else if (payload.eventType === 'INSERT') {
      void refreshNewest()
    }
  }

  function stopPatchChannel() {
    if (patchChannel) {
      void supabase.removeChannel(patchChannel)
      patchChannel = null
    }
    patchIdsKey = ''
  }

  function rebuildPatchChannel() {
    if (!realtimeOn) return
    const ids = items.value.slice(0, PATCH_FILTER_CAP).map((it) => it.id)
    const key = ids.join(',')
    if (patchChannel && key === patchIdsKey) return
    stopPatchChannel()
    patchIdsKey = key
    if (!ids.length) return
    patchChannel = supabase
      .channel(`community-feed-patch-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profile_posts', filter: `id=in.(${key})` },
        onPostChange
      )
      .subscribe()
  }

  function schedulePatchRebuild() {
    if (!realtimeOn || !import.meta.client || patchRebuildTimer !== null) return
    patchRebuildTimer = window.setTimeout(() => {
      patchRebuildTimer = null
      rebuildPatchChannel()
    }, 1500)
  }

  watch(items, schedulePatchRebuild)

  function stopRealtime() {
    if (patchRebuildTimer !== null) {
      clearTimeout(patchRebuildTimer)
      patchRebuildTimer = null
    }
    realtimeOn = false
    if (insertChannel) {
      void supabase.removeChannel(insertChannel)
      insertChannel = null
    }
    stopPatchChannel()
    live.value = false
  }

  function startRealtime() {
    if (!import.meta.client) return
    stopRealtime()
    realtimeOn = true
    insertChannel = supabase
      .channel(`community-feed-${++channelSeq}`)
      .on(
        'postgres_changes',
        // This subscription exists ONLY to trigger a refetch (onPostChange ignores the
        // payload entirely and calls refreshNewest). Supabase sends the whole new row by
        // default, so before artifacts were sanitized at rest this pushed every author's raw
        // artifact — full version history, private prompt text and per-version token costs —
        // to every client with the Community panel open, the instant anyone published.
        // Migration 0065 removed those fields from the table, so the payload is no longer
        // sensitive; the filter below keeps it from being wasteful too.
        { event: 'INSERT', schema: 'public', table: 'profile_posts' },
        onPostChange
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'profile_posts' },
        onPostChange
      )
      .subscribe((status) => {
        live.value = status === 'SUBSCRIBED'
      })
    rebuildPatchChannel()
  }

  // --- interactions --------------------------------------------------------
  // Optimistic: flip local state, write, revert on failure. The count triggers
  // + Realtime UPDATE reconcile the authoritative counts (absolute, not deltas,
  // so an optimistic bump and the realtime patch converge to the same value).

  async function toggleLike(post: CommunityFeedItem, viewerId: string): Promise<{ error?: string }> {
    const liked = post.liked_by_viewer
    post.liked_by_viewer = !liked
    post.like_count = Math.max(0, post.like_count + (liked ? -1 : 1))
    const { error: err } = liked
      ? await supabase.from('profile_post_likes').delete().eq('post_id', post.id).eq('profile_id', viewerId)
      : await supabase.from('profile_post_likes').insert({ post_id: post.id, profile_id: viewerId })
    if (err) {
      post.liked_by_viewer = liked
      post.like_count = Math.max(0, post.like_count + (liked ? 1 : -1))
      return { error: err.message?.trim() || 'Could not update like' }
    }
    return {}
  }

  async function toggleFollow(authorId: string, viewerId: string, currentOverride?: boolean): Promise<{ error?: string }> {
    const current = currentOverride
      ?? (items.value.find((it) => it.profile_id === authorId)?.following_author ?? false)
    const next = !current
    for (const it of items.value) if (it.profile_id === authorId) it.following_author = next
    const { error: err } = next
      ? await supabase.from('profile_follows').insert({ follower_id: viewerId, following_id: authorId })
      : await supabase.from('profile_follows').delete().eq('follower_id', viewerId).eq('following_id', authorId)
    if (err) {
      for (const it of items.value) if (it.profile_id === authorId) it.following_author = current
      return { error: err.message?.trim() || 'Could not update follow' }
    }
    return {}
  }

  onBeforeUnmount(stopRealtime)

  async function setFilter(next: FeedFilter): Promise<void> {
    if (filter.value === next || mode.value === 'marketplace') return
    await loadInitial(mode.value, next)
  }

  /** Set/clear the hashtag filter and reload the current mode. */
  async function setTag(next: string | null): Promise<void> {
    if (tag.value === next) return
    tag.value = next
    await loadInitial(mode.value, filter.value)
  }

  /** Narrow the friends feed to one of the viewer's own friend tags. Switches
   *  the scope to friends when a tag is picked from elsewhere (a deep link). */
  async function setFriendTag(next: string | null): Promise<void> {
    if (friendTag.value === next && (next === null || mode.value === 'friends')) return
    const nextMode: FeedMode = next ? 'friends' : mode.value
    friendTag.value = next
    await loadInitial(nextMode, filter.value)
  }

  return {
    mode,
    filter,
    tag,
    setTag,
    friendTag,
    setFriendTag,
    items,
    loading,
    loadingMore,
    error,
    done,
    live,
    loadInitial,
    setFilter,
    loadMore,
    refreshNewest,
    startRealtime,
    stopRealtime,
    toggleLike,
    toggleFollow
  }
}
