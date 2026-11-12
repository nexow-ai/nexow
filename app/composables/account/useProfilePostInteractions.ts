// Persisted likes + emoji reactions for a set of visible posts (the Community feed,
// the public profile, the permalink). Seeds the viewer's own state and the reaction
// totals for the ids it is given, keeps both live, and gates every write on auth
// (anon taps open the signup modal).
//
// Live paths (see useCommunityLive):
//  - 'live'   — the 0197 broadcast stream. Every event carries ABSOLUTE counts plus a
//               revision, so counts are overwritten (never summed) and anything older
//               than what is shown is ignored. The viewer's own events from another
//               tab update the like/reaction flags.
//  - 'legacy' — the migration isn't applied (or the stream is down): one
//               postgres_changes channel on profile_post_reactions over at most 100
//               ids, applying +1/-1 deltas with own-echo suppression — the old path,
//               now capped and no longer rebuilt on every list change.
//
// Counts are seeded from `profile_posts.reaction_counts` (one row per post) when the
// column exists; otherwise from the raw reaction rows, as before.

import { computed, onBeforeUnmount, ref, toValue, watch, type InjectionKey, type MaybeRefOrGetter } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import { reactionCountsMap, type LiveEvent } from '~/utils/community/liveActivity'

/** The quick row on the reaction bar. The full catalogue lives one click deeper
 *  (AccountMessagesEmojiPicker) — this is the shortlist, not the vocabulary. Kept in
 *  step with the DM bar's QUICK_REACTIONS so a reaction means the same thing in both
 *  places. */
export const PROFILE_REACTION_EMOJIS = ['👍', '❤️', '🔥', '😂', '🎉', '😮', '😢', '🙏'] as const

export type ProfileReactionEmoji = (typeof PROFILE_REACTION_EMOJIS)[number]

export interface InteractionPost {
  id: string
  like_count: number
}

export interface ProfilePostInteractionsOptions {
  /** Hold the live stream only while this is true (a closed panel stays mounted). */
  active?: MaybeRefOrGetter<boolean>
}

/** `.in()` filters and the postgres_changes `in` filter both cap out around 100. */
const CHUNK = 100
const SYNC_DEBOUNCE_MS = 300
/** How long an own write waits for its broadcast echo before re-reading the row
 *  (the server may have throttled the echo away). */
const ECHO_WAIT_MS = 2_500

let channelSeq = 0
/** Learned once per session: does profile_posts carry reaction_counts (0197)? */
let countsColumnsMissing: boolean | null = null

function chunks<T>(list: T[], size = CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

function normalizeIds(value: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of value) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function useProfilePostInteractions(
  postIds: MaybeRefOrGetter<string[]>,
  options: ProfilePostInteractionsOptions = {}
) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const { openAuth } = useAuthModal()
  const live = useCommunityLive()

  const likedByViewer = ref(new Map<string, boolean>())
  const viewerReactions = ref(new Map<string, Set<string>>())
  const reactionCounts = ref(new Map<string, Map<string, number>>())

  /** Ids the caller currently shows, in the caller's order (newest first in feeds). */
  let tracked: string[] = []
  let trackedSet = new Set<string>()
  /** Ids whose viewer state + counts are loaded. */
  const loaded = new Set<string>()
  /** Last applied counts revision per post (-1 = unknown / legacy). */
  const revs = new Map<string, number>()

  let syncTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  // --- reads ---------------------------------------------------------------

  function isLiked(postId: string): boolean {
    return likedByViewer.value.get(postId) ?? false
  }

  function reactionCountFor(postId: string, emoji: string): number {
    return reactionCounts.value.get(postId)?.get(emoji) ?? 0
  }

  function topReactions(postId: string): Array<{ emoji: string; count: number }> {
    const counts = reactionCounts.value.get(postId)
    if (!counts?.size) return []
    return [...counts.entries()]
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([emoji, count]) => ({ emoji, count }))
  }

  function reactionTotal(postId: string): number {
    const counts = reactionCounts.value.get(postId)
    if (!counts) return 0
    let total = 0
    for (const c of counts.values()) total += c
    return total
  }

  function hasViewerReaction(postId: string, emoji: string): boolean {
    return viewerReactions.value.get(postId)?.has(emoji) ?? false
  }

  // --- local state writers --------------------------------------------------

  function setLiked(postId: string, liked: boolean) {
    const next = new Map(likedByViewer.value)
    if (liked) next.set(postId, true)
    else next.delete(postId)
    likedByViewer.value = next
  }

  function setViewerReaction(postId: string, emoji: string, on: boolean) {
    const next = new Map(viewerReactions.value)
    const set = new Set(next.get(postId) ?? [])
    if (on) set.add(emoji)
    else set.delete(emoji)
    if (set.size) next.set(postId, set)
    else next.delete(postId)
    viewerReactions.value = next
  }

  function bumpReactionCount(postId: string, emoji: string, delta: number) {
    const byPost = new Map(reactionCounts.value)
    const counts = new Map(byPost.get(postId) ?? [])
    counts.set(emoji, Math.max(0, (counts.get(emoji) ?? 0) + delta))
    if (counts.get(emoji) === 0) counts.delete(emoji)
    byPost.set(postId, counts)
    reactionCounts.value = byPost
  }

  /** Replace several posts' counts in one reactive write. */
  function setCounts(entries: Array<[string, Map<string, number>]>) {
    if (!entries.length) return
    const byPost = new Map(reactionCounts.value)
    for (const [id, counts] of entries) byPost.set(id, counts)
    reactionCounts.value = byPost
  }

  // --- seeding --------------------------------------------------------------

  /** The viewer's likes + reactions for `ids`, MERGED in (never cleared first —
   *  wiping then refetching made every flag flicker on each page load). With
   *  `replace`, every tracked id is rewritten (an account switch). */
  async function loadViewerState(ids: string[], replace = false) {
    const uid = auth.userId.value
    if (!uid) {
      if (replace || likedByViewer.value.size || viewerReactions.value.size) {
        likedByViewer.value = new Map()
        viewerReactions.value = new Map()
      }
      return
    }
    if (!ids.length) return
    const liked = new Set<string>()
    const mine = new Map<string, Set<string>>()
    await Promise.all(chunks(ids).map(async (chunk) => {
      const [likesRes, reactionsRes] = await Promise.all([
        supabase.from('profile_post_likes').select('post_id').eq('profile_id', uid).in('post_id', chunk),
        supabase.from('profile_post_reactions').select('post_id, emoji').eq('profile_id', uid).in('post_id', chunk)
      ])
      for (const row of likesRes.data ?? []) liked.add(row.post_id)
      for (const row of reactionsRes.data ?? []) {
        const set = mine.get(row.post_id) ?? new Set<string>()
        set.add(row.emoji)
        mine.set(row.post_id, set)
      }
    }))
    if (disposed || auth.userId.value !== uid) return
    const nextLiked = replace ? new Map<string, boolean>() : new Map(likedByViewer.value)
    const nextMine = replace ? new Map<string, Set<string>>() : new Map(viewerReactions.value)
    for (const id of ids) {
      if (liked.has(id)) nextLiked.set(id, true)
      else nextLiked.delete(id)
      const set = mine.get(id)
      if (set) nextMine.set(id, set)
      else nextMine.delete(id)
    }
    likedByViewer.value = nextLiked
    viewerReactions.value = nextMine
  }

  /** Reaction totals for `ids` as absolute values. Prefers the 0197 counter column
   *  (one row per post); falls back to counting raw rows on an older schema. */
  async function loadCounts(ids: string[], force = false) {
    if (!ids.length) return
    if (countsColumnsMissing !== true) {
      const entries: Array<[string, Map<string, number>]> = []
      let failed = false
      await Promise.all(chunks(ids).map(async (chunk) => {
        const { data, error } = await supabase
          .from('profile_posts')
          .select('id, reaction_counts, counts_rev')
          .in('id', chunk)
        if (error) {
          failed = true
          return
        }
        for (const row of (data ?? []) as Array<{ id: string, reaction_counts?: unknown, counts_rev?: number | null }>) {
          const rev = typeof row.counts_rev === 'number' ? row.counts_rev : -1
          const known = revs.get(row.id) ?? -1
          // A broadcast may already have delivered something newer.
          if (!force && rev < known) continue
          revs.set(row.id, rev)
          entries.push([row.id, reactionCountsMap(row.reaction_counts)])
        }
      }))
      if (!failed) {
        countsColumnsMissing = false
        if (!disposed) setCounts(entries)
        return
      }
      countsColumnsMissing = true
    }
    await loadCountsFromRows(ids)
  }

  async function loadCountsFromRows(ids: string[]) {
    const byPost = new Map<string, Map<string, number>>()
    for (const id of ids) byPost.set(id, new Map())
    await Promise.all(chunks(ids).map(async (chunk) => {
      const { data } = await supabase
        .from('profile_post_reactions')
        .select('post_id, emoji')
        .in('post_id', chunk)
      for (const row of data ?? []) {
        const counts = byPost.get(row.post_id) ?? new Map<string, number>()
        counts.set(row.emoji, (counts.get(row.emoji) ?? 0) + 1)
        byPost.set(row.post_id, counts)
      }
    }))
    if (!disposed) setCounts([...byPost.entries()])
  }

  async function syncIds(ids: string[]) {
    tracked = ids
    trackedSet = new Set(ids)
    // Forget posts that left the window so the maps stay bounded.
    for (const id of [...loaded]) {
      if (!trackedSet.has(id)) {
        loaded.delete(id)
        revs.delete(id)
      }
    }
    const fresh = ids.filter((id) => !loaded.has(id))
    for (const id of fresh) loaded.add(id)
    if (fresh.length) await Promise.all([loadViewerState(fresh), loadCounts(fresh)])
    if (live.mode.value === 'legacy') startLegacy()
  }

  function scheduleSync(ids: string[]) {
    if (syncTimer) clearTimeout(syncTimer)
    // First load runs at once (the cards are waiting); later list changes — load
    // more, a revealed new post — are debounced so a burst costs one round trip.
    if (!loaded.size && !tracked.length) {
      void syncIds(ids)
      return
    }
    syncTimer = setTimeout(() => {
      syncTimer = null
      void syncIds(ids)
    }, SYNC_DEBOUNCE_MS)
  }

  // --- live: broadcast stream ----------------------------------------------

  /** Own writes waiting for their broadcast echo, keyed post|type|emoji. */
  const echoTimers = new Map<string, ReturnType<typeof setTimeout>>()

  function echoKey(postId: string, type: string, emoji = '') {
    return `${postId}|${type}|${emoji}`
  }

  function awaitEcho(postId: string, type: string, emoji?: string) {
    if (live.mode.value !== 'live') return
    const key = echoKey(postId, type, emoji)
    const prev = echoTimers.get(key)
    if (prev) clearTimeout(prev)
    echoTimers.set(key, setTimeout(() => {
      echoTimers.delete(key)
      // The echo never came (throttled or dropped): read the truth.
      void loadCounts([postId], true)
    }, ECHO_WAIT_MS))
  }

  function settleEcho(postId: string, type: string, emoji?: string) {
    const key = echoKey(postId, type, emoji)
    const timer = echoTimers.get(key)
    if (timer) {
      clearTimeout(timer)
      echoTimers.delete(key)
    }
  }

  function onLiveEvent(event: LiveEvent) {
    if (!trackedSet.has(event.postId)) return
    const known = revs.get(event.postId) ?? -1
    if (event.counts.rev > known) {
      revs.set(event.postId, event.counts.rev)
      setCounts([[event.postId, new Map(Object.entries(event.counts.rc))]])
    }
    const uid = auth.userId.value
    if (!uid || event.actorId !== uid) return
    // The viewer's own action — from this tab (an echo) or another device.
    settleEcho(event.postId, event.type, event.emoji)
    if (event.type === 'like') setLiked(event.postId, true)
    else if (event.type === 'unlike') setLiked(event.postId, false)
    else if (event.type === 'react' && event.emoji) setViewerReaction(event.postId, event.emoji, true)
    else if (event.type === 'unreact' && event.emoji) setViewerReaction(event.postId, event.emoji, false)
  }

  // --- legacy: postgres_changes deltas -------------------------------------

  let legacyChannel: RealtimeChannel | null = null
  let legacyKey = ''
  // Reaction writes bump the count optimistically, so the Realtime echo of our own
  // INSERT/DELETE must be swallowed exactly once or the count doubles.
  const pendingEchoes = new Map<string, number>()

  function addPendingEcho(key: string) {
    pendingEchoes.set(key, (pendingEchoes.get(key) ?? 0) + 1)
  }

  function takePendingEcho(key: string): boolean {
    const count = pendingEchoes.get(key)
    if (!count) return false
    if (count === 1) pendingEchoes.delete(key)
    else pendingEchoes.set(key, count - 1)
    return true
  }

  function stopLegacy() {
    if (legacyChannel) {
      void supabase.removeChannel(legacyChannel)
      legacyChannel = null
    }
    legacyKey = ''
    pendingEchoes.clear()
  }

  function startLegacy() {
    if (!import.meta.client || disposed) return
    const ids = tracked.slice(0, CHUNK)
    const key = ids.slice().sort().join(',')
    if (key === legacyKey && legacyChannel) return
    stopLegacy()
    legacyKey = key
    if (!ids.length) return
    const filter = `post_id=in.(${ids.join(',')})`
    legacyChannel = supabase
      .channel(`profile-post-interactions-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'profile_post_reactions', filter },
        (payload) => {
          const row = payload.new as { post_id: string; profile_id: string; emoji: string }
          const mine = row.profile_id === auth.userId.value
          const isOwnEcho = mine && takePendingEcho(`${row.post_id}|${row.emoji}|INSERT`)
          if (!isOwnEcho) bumpReactionCount(row.post_id, row.emoji, 1)
          if (mine) setViewerReaction(row.post_id, row.emoji, true)
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'profile_post_reactions', filter },
        (payload) => {
          const row = payload.old as { post_id?: string; profile_id?: string; emoji?: string }
          if (!row.post_id || !row.emoji || !trackedSet.has(row.post_id)) return
          const mine = row.profile_id === auth.userId.value
          const isOwnEcho = mine && takePendingEcho(`${row.post_id}|${row.emoji}|DELETE`)
          if (!isOwnEcho) bumpReactionCount(row.post_id, row.emoji, -1)
          if (mine) setViewerReaction(row.post_id, row.emoji, false)
        }
      )
      .subscribe()
  }

  // --- lifecycle --------------------------------------------------------------

  // Declared after every piece of state they touch: the first sync runs
  // synchronously inside the immediate watcher.
  watch(
    () => normalizeIds(toValue(postIds)),
    (ids) => scheduleSync(ids),
    { immediate: true }
  )

  watch(
    () => auth.userId.value,
    () => {
      void loadViewerState(tracked, true)
    }
  )

  let releaseLive: (() => void) | null = null
  const offActivity = live.onActivity('*', onLiveEvent)
  const offReconnect = live.onReconnect(() => {
    // Broadcasts were missed while disconnected / asleep: re-read the totals.
    void loadCounts(tracked, true)
  })

  watch(
    () => (options.active === undefined ? true : !!toValue(options.active)),
    (active) => {
      if (!import.meta.client) return
      if (active && !releaseLive) releaseLive = live.acquire()
      else if (!active && releaseLive) {
        releaseLive()
        releaseLive = null
      }
    },
    { immediate: true }
  )

  watch(
    () => live.mode.value,
    (next, prev) => {
      if (next === 'legacy') startLegacy()
      else stopLegacy()
      // Switching between delta and absolute counting: re-seed from the server so
      // the two can never mix.
      if (prev && prev !== next && (next === 'live' || next === 'legacy')) {
        void loadCounts(tracked, true)
      }
    }
  )

  // --- writes ------------------------------------------------------------------

  async function toggleLike(post: InteractionPost): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) {
      // Claims can lag the live session by a beat — only prompt when truly signed out.
      if (!auth.isAuthenticated.value) openAuth('email')
      return { error: 'notSignedIn' }
    }

    const liked = isLiked(post.id)
    setLiked(post.id, !liked)
    post.like_count = Math.max(0, post.like_count + (liked ? -1 : 1))

    const { error: err } = liked
      ? await supabase.from('profile_post_likes').delete().eq('post_id', post.id).eq('profile_id', uid)
      : await supabase.from('profile_post_likes').insert({ post_id: post.id, profile_id: uid })

    if (err) {
      setLiked(post.id, liked)
      post.like_count = Math.max(0, post.like_count + (liked ? 1 : -1))
      return { error: err.message?.trim() || 'Could not update like' }
    }
    return {}
  }

  async function toggleReaction(postId: string, emoji: string): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) {
      if (!auth.isAuthenticated.value) openAuth('email')
      return { error: 'notSignedIn' }
    }

    const active = hasViewerReaction(postId, emoji)
    setViewerReaction(postId, emoji, !active)
    bumpReactionCount(postId, emoji, active ? -1 : 1)
    const legacy = live.mode.value !== 'live'
    const legacyKeyForEcho = `${postId}|${emoji}|${active ? 'DELETE' : 'INSERT'}`
    if (legacy) addPendingEcho(legacyKeyForEcho)

    const { error: err } = active
      ? await supabase.from('profile_post_reactions').delete().eq('post_id', postId).eq('profile_id', uid).eq('emoji', emoji)
      : await supabase.from('profile_post_reactions').insert({ post_id: postId, profile_id: uid, emoji })

    if (err) {
      if (legacy) takePendingEcho(legacyKeyForEcho)
      setViewerReaction(postId, emoji, active)
      bumpReactionCount(postId, emoji, active ? 1 : -1)
      return { error: err.message?.trim() || 'Could not update reaction' }
    }
    awaitEcho(postId, active ? 'unreact' : 'react', emoji)
    return {}
  }

  onBeforeUnmount(() => {
    disposed = true
    if (syncTimer) clearTimeout(syncTimer)
    for (const timer of echoTimers.values()) clearTimeout(timer)
    echoTimers.clear()
    stopLegacy()
    offActivity()
    offReconnect()
    releaseLive?.()
    releaseLive = null
  })

  return {
    isLiked,
    hasViewerReaction,
    reactionCountFor,
    reactionTotal,
    topReactions,
    toggleLike,
    toggleReaction,
    likedByViewer: computed(() => likedByViewer.value),
    reactionCounts: computed(() => reactionCounts.value)
  }
}

export type ProfilePostInteractions = ReturnType<typeof useProfilePostInteractions>

export const PROFILE_POST_INTERACTIONS_KEY: InjectionKey<ProfilePostInteractions> = Symbol('profile-post-interactions')

/** Test seam: forget the per-session schema probe. */
export function __resetInteractionsSchemaProbeForTests(): void {
  countsColumnsMissing = null
}
