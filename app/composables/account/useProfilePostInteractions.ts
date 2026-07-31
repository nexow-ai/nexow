// Persisted likes + emoji reactions for profile posts on the public page.
// Seeds viewer state for visible post ids, stays live over Realtime, and gates
// every write on auth (anon taps open the signup modal).

import { computed, onBeforeUnmount, ref, watch, type InjectionKey } from 'vue'
import type { Database } from '~/types/database.types'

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

export function useProfilePostInteractions(postIds: MaybeRefOrGetter<string[]>) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const { openAuth } = useAuthModal()

  const likedByViewer = ref(new Map<string, boolean>())
  const viewerReactions = ref(new Map<string, Set<string>>())
  const reactionCounts = ref(new Map<string, Map<string, number>>())

  let channel: ReturnType<typeof supabase.channel> | null = null
  let subscribedIds: string[] = []

  // Reaction writes bump the count optimistically, so the Realtime echo of our
  // own INSERT/DELETE must be swallowed exactly once or the count doubles.
  const pendingEchoes = new Map<string, number>()

  function echoKey(postId: string, emoji: string, event: 'INSERT' | 'DELETE') {
    return `${postId}|${emoji}|${event}`
  }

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

  function hasViewerReaction(postId: string, emoji: string): boolean {
    return viewerReactions.value.get(postId)?.has(emoji) ?? false
  }

  function bumpReactionCount(postId: string, emoji: string, delta: number) {
    const byPost = new Map(reactionCounts.value)
    const counts = new Map(byPost.get(postId) ?? [])
    counts.set(emoji, Math.max(0, (counts.get(emoji) ?? 0) + delta))
    if (counts.get(emoji) === 0) counts.delete(emoji)
    byPost.set(postId, counts)
    reactionCounts.value = byPost
  }

  async function loadViewerState(ids: string[]) {
    likedByViewer.value = new Map()
    viewerReactions.value = new Map()
    const uid = auth.userId.value
    if (!uid || !ids.length) return

    const [likesRes, reactionsRes] = await Promise.all([
      supabase.from('profile_post_likes').select('post_id').eq('profile_id', uid).in('post_id', ids),
      supabase.from('profile_post_reactions').select('post_id, emoji').eq('profile_id', uid).in('post_id', ids)
    ])

    const liked = new Map<string, boolean>()
    for (const row of likesRes.data ?? []) liked.set(row.post_id, true)
    likedByViewer.value = liked

    const mine = new Map<string, Set<string>>()
    for (const row of reactionsRes.data ?? []) {
      const set = mine.get(row.post_id) ?? new Set<string>()
      set.add(row.emoji)
      mine.set(row.post_id, set)
    }
    viewerReactions.value = mine
  }

  async function loadReactionCounts(ids: string[]) {
    if (!ids.length) {
      reactionCounts.value = new Map()
      return
    }
    const { data } = await supabase
      .from('profile_post_reactions')
      .select('post_id, emoji')
      .in('post_id', ids)
    const byPost = new Map<string, Map<string, number>>()
    for (const row of data ?? []) {
      const counts = byPost.get(row.post_id) ?? new Map<string, number>()
      counts.set(row.emoji, (counts.get(row.emoji) ?? 0) + 1)
      byPost.set(row.post_id, counts)
    }
    reactionCounts.value = byPost
  }

  async function reloadForIds(ids: string[]) {
    await Promise.all([loadViewerState(ids), loadReactionCounts(ids)])
  }

  function stopRealtime() {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
    subscribedIds = []
  }

  function startRealtime(ids: string[]) {
    if (!import.meta.client || !ids.length) {
      stopRealtime()
      return
    }
    const key = ids.slice().sort().join(',')
    const prevKey = subscribedIds.slice().sort().join(',')
    if (key === prevKey && channel) return

    stopRealtime()
    subscribedIds = ids
    const filter = `post_id=in.(${ids.join(',')})`

    channel = supabase
      .channel(`profile-post-interactions-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'profile_post_likes', filter },
        (payload) => {
          const row = payload.new as { post_id: string; profile_id: string }
          if (row.profile_id === auth.userId.value) {
            likedByViewer.value = new Map(likedByViewer.value).set(row.post_id, true)
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'profile_post_likes', filter },
        (payload) => {
          const row = payload.old as { post_id: string; profile_id: string }
          if (row.profile_id === auth.userId.value) {
            const next = new Map(likedByViewer.value)
            next.delete(row.post_id)
            likedByViewer.value = next
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'profile_post_reactions', filter },
        (payload) => {
          const row = payload.new as { post_id: string; profile_id: string; emoji: string }
          const isOwnEcho = row.profile_id === auth.userId.value
            && takePendingEcho(echoKey(row.post_id, row.emoji, 'INSERT'))
          if (!isOwnEcho) bumpReactionCount(row.post_id, row.emoji, 1)
          if (row.profile_id === auth.userId.value) {
            const next = new Map(viewerReactions.value)
            const set = new Set(next.get(row.post_id) ?? [])
            set.add(row.emoji)
            next.set(row.post_id, set)
            viewerReactions.value = next
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'profile_post_reactions', filter },
        (payload) => {
          const row = payload.old as { post_id: string; profile_id: string; emoji: string }
          const isOwnEcho = row.profile_id === auth.userId.value
            && takePendingEcho(echoKey(row.post_id, row.emoji, 'DELETE'))
          if (!isOwnEcho) bumpReactionCount(row.post_id, row.emoji, -1)
          if (row.profile_id === auth.userId.value) {
            const next = new Map(viewerReactions.value)
            const set = next.get(row.post_id)
            if (set) {
              const copy = new Set(set)
              copy.delete(row.emoji)
              if (copy.size) next.set(row.post_id, copy)
              else next.delete(row.post_id)
              viewerReactions.value = next
            }
          }
        }
      )
      .subscribe()
  }

  watch(
    () => [...new Set(toValue(postIds))].filter(Boolean).sort(),
    (ids) => {
      void reloadForIds(ids)
      startRealtime(ids)
    },
    { immediate: true }
  )

  watch(
    () => auth.userId.value,
    () => {
      const ids = [...new Set(toValue(postIds))].filter(Boolean)
      void loadViewerState(ids)
    }
  )

  async function toggleLike(post: InteractionPost): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) {
      // Claims can lag the live session by a beat — only prompt when truly signed out.
      if (!auth.isAuthenticated.value) openAuth('email')
      return { error: 'notSignedIn' }
    }

    const liked = isLiked(post.id)
    likedByViewer.value = new Map(likedByViewer.value).set(post.id, !liked)
    post.like_count = Math.max(0, post.like_count + (liked ? -1 : 1))

    const { error: err } = liked
      ? await supabase.from('profile_post_likes').delete().eq('post_id', post.id).eq('profile_id', uid)
      : await supabase.from('profile_post_likes').insert({ post_id: post.id, profile_id: uid })

    if (err) {
      likedByViewer.value = new Map(likedByViewer.value).set(post.id, liked)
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
    const nextViewer = new Map(viewerReactions.value)
    const set = new Set(nextViewer.get(postId) ?? [])
    if (active) set.delete(emoji)
    else set.add(emoji)
    if (set.size) nextViewer.set(postId, set)
    else nextViewer.delete(postId)
    viewerReactions.value = nextViewer
    bumpReactionCount(postId, emoji, active ? -1 : 1)
    const key = echoKey(postId, emoji, active ? 'DELETE' : 'INSERT')
    addPendingEcho(key)

    const { error: err } = active
      ? await supabase.from('profile_post_reactions').delete().eq('post_id', postId).eq('profile_id', uid).eq('emoji', emoji)
      : await supabase.from('profile_post_reactions').insert({ post_id: postId, profile_id: uid, emoji })

    if (err) {
      takePendingEcho(key)
      const revert = new Map(viewerReactions.value)
      const revertSet = new Set(revert.get(postId) ?? [])
      if (active) revertSet.add(emoji)
      else revertSet.delete(emoji)
      if (revertSet.size) revert.set(postId, revertSet)
      else revert.delete(postId)
      viewerReactions.value = revert
      bumpReactionCount(postId, emoji, active ? 1 : -1)
      return { error: err.message?.trim() || 'Could not update reaction' }
    }
    return {}
  }

  onBeforeUnmount(stopRealtime)

  return {
    isLiked,
    hasViewerReaction,
    reactionCountFor,
    topReactions,
    toggleLike,
    toggleReaction,
    likedByViewer: computed(() => likedByViewer.value),
    reactionCounts: computed(() => reactionCounts.value)
  }
}

let channelSeq = 0

export type ProfilePostInteractions = ReturnType<typeof useProfilePostInteractions>

export const PROFILE_POST_INTERACTIONS_KEY: InjectionKey<ProfilePostInteractions> = Symbol('profile-post-interactions')
