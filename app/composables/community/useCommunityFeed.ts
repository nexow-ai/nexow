// The aggregated Community feed: the Discover (global latest) and Following
// timelines that back the Community panel. Reads the `community_feed` RPC (posts
// joined to author + counts + per-viewer flags + media), keyset-paginated
// newest-first, and keeps the loaded window live over Realtime.
//
// Live paths:
//  - Counts arrive as ABSOLUTE snapshots with a revision (0197): from the
//    `community:live` broadcast (every loaded post, no id cap) and from the
//    postgres_changes UPDATE patch over the newest 100 ids. Whichever is newer wins;
//    an older snapshot never overwrites a newer one, whatever order they land in.
//  - New posts from others do NOT jump into the list — they wait in `pending` behind
//    the "N new posts" pill until the viewer asks for them (`flushPending`).
//  - A post's media and body edits patch in place (the post row is inserted before
//    its media rows, so a freshly revealed photo post used to arrive picture-less).

import type { RealtimeChannel } from '@supabase/supabase-js'
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommunityFeedItem, CommunityFeedRow, PostArtifact, ProfileFeedMedia } from '~/types/profileFeed'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import {
  NO_FEED_FILTER,
  matchesFeedFilter,
  sameFeedFilter,
  showsWidgetsOnly,
  type FeedFilter
} from '~/utils/community/feedFilter'
import { tokenizeSocialText } from '~/utils/community/textTokens'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import { isBlockedProfile } from '~/composables/community/useBlockedProfiles'
import {
  addPending,
  applyCountsIfNewer,
  countsRevOf,
  prunePending,
  type LiveEvent,
  type PendingPost
} from '~/utils/community/liveActivity'

// 'friends' narrows the feed to mutual follows (profile_friends on the server).
export type FeedMode = 'discover' | 'friends' | 'following'

/** The user-facing scope on the Discover feed. */
export type FeedScope = FeedMode

export type { FeedFilter } from '~/utils/community/feedFilter'

/** Discover surface: the mosaic of phone-shaped cards ('explore') or the one-post-at-a-time
 *  TikTok-style viewer ('reels'). The feed filter applies to both. */
export type FeedView = 'explore' | 'reels'

const PAGE_SIZE = 20

/**
 * Whether the database knows community_feed's `p_category` (migration 0202). Deploys
 * ship before migrations, so a client can meet a database that doesn't: the first
 * refusal flips this off for the session and categories filter in the browser instead
 * (over pages fetched with `p_kind = 'widget'`, so they only hold widgets anyway).
 */
let categoryServer = true

/** A PostgREST refusal that means "no community_feed takes these arguments". */
function isMissingCategoryArg(err: { code?: string, message?: string } | null): boolean {
  if (!err) return false
  return err.code === 'PGRST202' || err.code === 'PGRST203' || /p_category/.test(err.message ?? '')
}

/** Test seam: forget a fallback decided by an earlier test. */
export function resetCommunityFeedServerSupport() {
  categoryServer = true
}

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

/** A community_feed-shaped RPC row (feed, trending, search) → a feed item. */
export const communityRowToItem = toItem

function sortDesc(items: CommunityFeedItem[]): CommunityFeedItem[] {
  return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
}

/** A refetched row replaces the loaded one — except its counters, when the loaded
 *  copy already shows a NEWER revision (a broadcast beat the RPC page back). */
function keepNewerCounts(next: CommunityFeedItem, prev: CommunityFeedItem | undefined): CommunityFeedItem {
  if (!prev || countsRevOf(prev) <= countsRevOf(next)) return next
  return {
    ...next,
    like_count: prev.like_count,
    comment_count: prev.comment_count,
    view_count: prev.view_count,
    install_count: prev.install_count,
    reaction_counts: prev.reaction_counts,
    reaction_total: prev.reaction_total,
    counts_rev: prev.counts_rev
  }
}

/** Columns the patch channel asks for: counters + edits, never the artifact (a
 *  widget post's artifact used to ride along on every like). */
const PATCH_COLUMNS = ['id', 'like_count', 'comment_count', 'install_count', 'view_count', 'body', 'updated_at']
const PATCH_COLUMNS_LIVE = [...PATCH_COLUMNS, 'reaction_counts', 'reaction_total', 'counts_rev']

/** How long a revealed post keeps its "just arrived" glow. */
const FRESH_MS = 4_000

export function useCommunityFeed() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const live = useCommunityLive()

  const mode = ref<FeedMode>('discover')
  /** Only widgets / one widget category (see ~/utils/community/feedFilter). */
  const filter = ref<FeedFilter>({ ...NO_FEED_FILTER })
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
  const liveConnected = ref(false)
  /** New posts from others, waiting behind the pill (newest first). */
  const pending = shallowRef<PendingPost[]>([])
  /** Ids revealed from `pending` a moment ago — cards/tiles glow in on these. */
  const freshIds = shallowRef<ReadonlySet<string>>(new Set())

  let insertChannel: RealtimeChannel | null = null
  let patchChannel: RealtimeChannel | null = null
  let patchRebuildTimer: number | null = null
  let patchIdsKey = ''
  let realtimeOn = false
  let refreshing = false
  let releaseLive: (() => void) | null = null
  let offActivity: (() => void) | null = null
  let offReconnect: (() => void) | null = null
  let freshTimer: ReturnType<typeof setTimeout> | null = null

  function feedRpcArgs() {
    const category = filter.value.category
    return {
      p_mode: mode.value,
      p_limit: PAGE_SIZE,
      p_kind: showsWidgetsOnly(filter.value) ? 'widget' : null,
      p_media_type: null,
      p_tag: tag.value,
      p_friend_tag: mode.value === 'friends' ? friendTag.value : null,
      // Only sent when a category is picked: a database without 0202 then still
      // serves every other call.
      ...(category && categoryServer ? { p_category: category } : {})
    }
  }

  /**
   * One page, newest-first. `rows` are the posts that pass the filter; `raw` and
   * `oldest` describe what the SERVER returned, which is what paging must follow — a
   * page the browser filtered down (the pre-0202 fallback) still moves the cursor on.
   */
  async function fetchPage(before: string | null): Promise<{ rows: CommunityFeedItem[], raw: number, oldest: string | null }> {
    const args = feedRpcArgs()
    let { data, error: err } = await supabase.rpc('community_feed', { ...args, p_before: before })
    if (err && 'p_category' in args && isMissingCategoryArg(err)) {
      categoryServer = false
      const { p_category: _dropped, ...rest } = args
      ;({ data, error: err } = await supabase.rpc('community_feed', { ...rest, p_before: before }))
    }
    if (err) throw new Error(err.message?.trim() || 'Could not load the feed')
    const all = (data ?? []).map(toItem)
    const wanted = filter.value
    return {
      rows: all.filter((item) => matchesFeedFilter(item, wanted)),
      raw: all.length,
      oldest: all.length ? all[all.length - 1]!.created_at : null
    }
  }

  /** The created_at the next older page starts below (the oldest row the server sent). */
  let cursor: string | null = null

  /** Merge rows into the loaded window: replace existing ids, add new, re-sort. */
  function mergeItems(rows: CommunityFeedItem[]) {
    if (!rows.length) return
    const byId = new Map(items.value.map((it) => [it.id, it]))
    for (const row of rows) byId.set(row.id, keepNewerCounts(row, byId.get(row.id)))
    items.value = sortDesc([...byId.values()])
    prunePendingAgainstItems()
  }

  function prunePendingAgainstItems() {
    if (!pending.value.length) return
    const ids = new Set(items.value.map((it) => it.id))
    pending.value = prunePending(pending.value, (id) => ids.has(id))
  }

  async function loadInitial(next: FeedMode = mode.value, nextFilter: FeedFilter = filter.value): Promise<void> {
    mode.value = next
    filter.value = { ...nextFilter }
    // A friend tag outside the friends scope would filter the feed from a row
    // the viewer can no longer see. Leaving the scope drops it.
    if (next !== 'friends') friendTag.value = null
    loading.value = true
    error.value = null
    done.value = false
    try {
      const page = await fetchPage(null)
      items.value = sortDesc(page.rows)
      cursor = page.oldest
      done.value = page.raw < PAGE_SIZE
      pending.value = []
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    if (loadingMore.value || done.value || !cursor) return
    loadingMore.value = true
    try {
      const page = await fetchPage(cursor)
      mergeItems(page.rows)
      cursor = page.oldest ?? cursor
      if (page.raw < PAGE_SIZE) done.value = true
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
      mergeItems((await fetchPage(null)).rows)
    } catch {
      // Best-effort; the next interaction or reopen will reconcile.
    } finally {
      refreshing = false
    }
  }

  /**
   * Reveal the posts waiting behind the pill. More than a page waiting means a
   * merge of the newest page would leave a hole in the middle of the timeline
   * (loadMore pages from the OLDEST loaded post) — reload from the top instead.
   */
  async function flushPending(): Promise<void> {
    const waiting = pending.value
    if (!waiting.length) return
    const before = new Set(items.value.map((it) => it.id))
    if (waiting.length > PAGE_SIZE) await loadInitial(mode.value, filter.value)
    else await refreshNewest()
    pending.value = []
    const arrived = items.value.filter((it) => !before.has(it.id)).map((it) => it.id)
    markFresh(arrived)
  }

  function markFresh(ids: string[]) {
    if (!ids.length) return
    freshIds.value = new Set([...freshIds.value, ...ids])
    if (freshTimer) clearTimeout(freshTimer)
    freshTimer = setTimeout(() => {
      freshTimer = null
      freshIds.value = new Set()
    }, FRESH_MS)
  }

  /** Would a new post by `authorId` belong in the CURRENT window? Best effort —
   *  the flush refetches with the real filters, so a wrong guess only costs a
   *  pill that resolves to nothing. */
  function acceptsNewPost(post: { id: string, authorId: string, kind?: string | null, body?: string | null, fromBroadcast: boolean }): boolean {
    if (items.value.some((it) => it.id === post.id)) return false
    // The composer refreshes the feed itself after the viewer's own post.
    if (post.authorId === auth.userId.value) return false
    // The feed RPC leaves blocked authors out, so the pill would promise a post
    // that never shows up.
    if (isBlockedProfile(post.authorId)) return false
    // Only widgets / a category: a post known to be something else can't show up. A
    // widget's category isn't on the live row, so it is let through; the flush
    // refetches with the real filter.
    if (showsWidgetsOnly(filter.value) && post.kind && post.kind !== 'widget') return false
    if (tag.value) {
      // Only the postgres_changes row carries the body to test the tag against.
      if (post.fromBroadcast || !post.body) return false
      const wanted = tag.value.toLowerCase()
      const hit = tokenizeSocialText(post.body)
        .some((token) => token.type === 'hashtag' && token.text.slice(1).toLowerCase() === wanted)
      if (!hit) return false
    }
    if (mode.value === 'following') {
      return items.value.some((it) => it.profile_id === post.authorId && it.following_author)
    }
    if (mode.value === 'friends') {
      return items.value.some((it) => it.profile_id === post.authorId)
    }
    return true
  }

  function queuePending(post: { id: string, authorId: string, kind?: string | null, body?: string | null, fromBroadcast: boolean, at?: number }) {
    if (!acceptsNewPost(post)) return
    pending.value = addPending(pending.value, { id: post.id, authorId: post.authorId, at: post.at ?? Date.now() })
  }

  // Realtime is split so every open client doesn't receive every counter bump
  // in the world:
  //  - insertChannel: global INSERT (new post → pending pill) + DELETE. Both are
  //    rare. INSERT is RLS-checked, so it also covers friends-only posts the
  //    public broadcast never carries; the two dedupe by id.
  //  - patchChannel: UPDATE filtered to the loaded window's ids (counters + body
  //    edits), capped at the newest 100 ids, counter columns only.
  //  - the `community:live` broadcast: absolute counts for EVERY loaded public
  //    post, new posts, media and edits (when 0197 is applied).
  const PATCH_FILTER_CAP = 100

  type PostChangeRow = {
    id: string
    profile_id?: string
    kind?: string
    body?: string | null
    like_count?: number
    comment_count?: number
    install_count?: number
    view_count?: number
    reaction_counts?: unknown
    reaction_total?: number
    counts_rev?: number
    updated_at?: string
  }

  function onPostChange(payload: { eventType: string, old: unknown, new: unknown }) {
    if (payload.eventType === 'DELETE') {
      const id = (payload.old as { id?: string }).id
      if (id) {
        items.value = items.value.filter((it) => it.id !== id)
        pending.value = prunePending(pending.value, (pid) => pid === id)
      }
      return
    }
    const row = payload.new as PostChangeRow
    const existing = items.value.find((it) => it.id === row.id)
    if (existing) {
      // Rev guard: a patch older than what the card shows (a broadcast already
      // delivered the newer snapshot) must not roll the counters back.
      const rowRev = typeof row.counts_rev === 'number' ? row.counts_rev : null
      if (rowRev === null || rowRev > countsRevOf(existing)) {
        if (typeof row.like_count === 'number') existing.like_count = row.like_count
        if (typeof row.comment_count === 'number') existing.comment_count = row.comment_count
        if (typeof row.install_count === 'number') existing.install_count = row.install_count
        if (typeof row.view_count === 'number') existing.view_count = row.view_count
        if (row.reaction_counts !== undefined) existing.reaction_counts = row.reaction_counts
        if (typeof row.reaction_total === 'number') existing.reaction_total = row.reaction_total
        if (rowRev !== null) existing.counts_rev = rowRev
      }
      if (row.body !== undefined) existing.body = row.body
      if (row.updated_at) existing.updated_at = row.updated_at
    } else if (payload.eventType === 'INSERT' && row.profile_id) {
      queuePending({ id: row.id, authorId: row.profile_id, kind: row.kind, body: row.body, fromBroadcast: false })
    }
  }

  function onLiveEvent(event: LiveEvent) {
    if (event.type === 'post') {
      queuePending({ id: event.postId, authorId: event.actorId, kind: event.kind, fromBroadcast: true, at: event.at })
      return
    }
    const existing = items.value.find((it) => it.id === event.postId)
    if (!existing) return
    applyCountsIfNewer(existing, event.counts)
    if (event.type === 'media' && event.media) existing.media = event.media
    if (event.type === 'edit' && event.body !== undefined) existing.body = event.body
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
    // Ask for the 0197 counter columns only once the schema is known to have
    // them — selecting a missing column would break the subscription.
    const withRev = live.schemaReady.value === true
    const key = `${withRev ? 'r' : 'l'}:${ids.join(',')}`
    if (patchChannel && key === patchIdsKey) return
    stopPatchChannel()
    patchIdsKey = key
    if (!ids.length) return
    patchChannel = supabase
      .channel(`community-feed-patch-${++channelSeq}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'profile_posts',
          filter: `id=in.(${ids.join(',')})`,
          select: withRev ? PATCH_COLUMNS_LIVE : PATCH_COLUMNS
        },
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
  watch(() => live.schemaReady.value, schedulePatchRebuild)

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
    offActivity?.()
    offActivity = null
    offReconnect?.()
    offReconnect = null
    releaseLive?.()
    releaseLive = null
    liveConnected.value = false
  }

  function startRealtime() {
    if (!import.meta.client) return
    stopRealtime()
    realtimeOn = true
    releaseLive = live.acquire()
    offActivity = live.onActivity('*', onLiveEvent)
    // Missed broadcasts while disconnected/asleep: a page refetch re-reads the
    // counters (keepNewerCounts keeps anything fresher already on screen).
    offReconnect = live.onReconnect(() => {
      void refreshNewest()
    })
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
        liveConnected.value = status === 'SUBSCRIBED'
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

  onBeforeUnmount(() => {
    stopRealtime()
    if (freshTimer) clearTimeout(freshTimer)
  })

  /** Narrow to widgets / one widget category (or clear it) and reload. */
  async function setFilter(next: FeedFilter): Promise<void> {
    if (sameFeedFilter(filter.value, next)) return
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
    live: liveConnected,
    liveMode: live.mode,
    pending,
    freshIds,
    flushPending,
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
