// The viewer's own labels on their own friends — Friend, Family, Work, … —
// and the two things the app asks of them: "what did I file this person under?"
// (profile hero, friend rows, post headers) and "who did I file under this?"
// (the Community feed filter).
//
// Both questions are answered from one small map held in memory. The table is
// owner-scoped by RLS and a person can only carry a handful of tags, so the
// whole set is a single fetch — no per-profile round trips, which matters
// because a feed of 20 posts would otherwise ask 20 times.
//
// Singleton (module-level refs) like useCommunityFriends: the profile page, the
// panel peek, the relations list and the feed filter all read the same map, so
// tagging someone in one place updates the chips everywhere else immediately.
//
// Writes are optimistic and self-correcting: the map moves first (a tag menu
// that lags a round trip feels broken), and a failed insert/delete rolls the
// entry back. The rules the server enforces — owner-only, friends-only, purged
// the moment the friendship ends — live in supabase/migrations/0105_contact_tags.sql
// (and 0116, which renamed the relation to friend).

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import { isFriendTagSlug, sortFriendTags } from '~/utils/community/friendTags'
import type { Database } from '~/types/database.types'

/** friend profile id → the slugs the viewer applied to them, registry-ordered. */
const tagsByFriend = ref<Record<string, string[]>>({})
const loading = ref(false)
const loaded = ref(false)

let channel: RealtimeChannel | null = null
let channelSeq = 0
let channelUid: string | null = null
// Chips render in a dozen places at once (feed rows, profile, friends list), so
// the subscription is refcounted rather than owned: whoever needs live tags asks
// for them, and the channel closes when the last of them goes away. A single
// owner would mean either one privileged component or a teardown race.
let subscribers = 0

/**
 * Every tag the viewer actually uses, registry-ordered. The filter row is built
 * from this rather than from the registry: offering "Mentor" to someone who has
 * never tagged a mentor is a dead end that can only return an empty feed.
 */
const usedTags = computed(() => {
  const seen = new Set<string>()
  for (const tags of Object.values(tagsByFriend.value)) {
    for (const tag of tags) seen.add(tag)
  }
  return sortFriendTags([...seen])
})

/** How many friends carry each tag — the count next to a filter chip. */
const countsByTag = computed(() => {
  const counts: Record<string, number> = {}
  for (const tags of Object.values(tagsByFriend.value)) {
    for (const tag of tags) counts[tag] = (counts[tag] ?? 0) + 1
  }
  return counts
})

export function useFriendTags() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  /** The full owner-scoped set, rebuilt from scratch (it is small by nature). */
  async function load(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { tagsByFriend.value = {}; loaded.value = false; return }
    loading.value = true
    try {
      const { data } = await supabase
        .from('profile_friend_tags')
        .select('friend_id, tag')
        .eq('owner_id', uid)
      const next: Record<string, string[]> = {}
      for (const row of data ?? []) {
        (next[row.friend_id] ??= []).push(row.tag)
      }
      for (const id of Object.keys(next)) next[id] = sortFriendTags(next[id]!)
      tagsByFriend.value = next
      loaded.value = true
    } finally {
      loading.value = false
    }
  }

  /** Load once per session; safe to call from every surface that shows chips. */
  async function ensureLoaded(): Promise<void> {
    if (loaded.value || loading.value) return
    await load()
  }

  function tagsFor(friendId: string): string[] {
    return tagsByFriend.value[friendId] ?? []
  }

  function hasTag(friendId: string, tag: string): boolean {
    return tagsFor(friendId).includes(tag)
  }

  /** Friends filed under `tag` — used to pre-filter lists client-side. */
  function friendIdsWithTag(tag: string): string[] {
    return Object.keys(tagsByFriend.value).filter((id) => hasTag(id, tag))
  }

  function write(friendId: string, tags: string[]): void {
    const next = { ...tagsByFriend.value }
    if (tags.length) next[friendId] = sortFriendTags(tags)
    else delete next[friendId]
    tagsByFriend.value = next
  }

  async function addTag(friendId: string, tag: string): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    if (!isFriendTagSlug(tag)) return { error: 'invalidTag' }
    if (hasTag(friendId, tag)) return {}

    const before = tagsFor(friendId)
    write(friendId, [...before, tag])
    const { error } = await supabase
      .from('profile_friend_tags')
      .insert({ owner_id: uid, friend_id: friendId, tag })
    if (error) {
      write(friendId, before)
      // 42501 is the RLS refusal, and there is only one way to earn it here:
      // the pair is not (or is no longer) a mutual follow.
      return { error: error.code === '42501' ? 'notFriend' : 'failed' }
    }
    return {}
  }

  async function removeTag(friendId: string, tag: string): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    if (!hasTag(friendId, tag)) return {}

    const before = tagsFor(friendId)
    write(friendId, before.filter((t) => t !== tag))
    const { error } = await supabase
      .from('profile_friend_tags')
      .delete()
      .eq('owner_id', uid)
      .eq('friend_id', friendId)
      .eq('tag', tag)
    if (error) {
      write(friendId, before)
      return { error: 'failed' }
    }
    return {}
  }

  function toggleTag(friendId: string, tag: string): Promise<{ error?: string }> {
    return hasTag(friendId, tag) ? removeTag(friendId, tag) : addTag(friendId, tag)
  }

  /** Drop every label on a person — what "remove friend" implies locally, and
   *  what the DB trigger does server-side when the mutual follow breaks. */
  function forget(friendId: string): void {
    if (!tagsByFriend.value[friendId]) return
    write(friendId, [])
  }

  function closeChannel(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
    channelUid = null
  }

  /** Tagging on the phone should show up on the laptop. RLS applies to Realtime
   *  too, so the owner filter here is a narrowing, not the security boundary.
   *  The purge trigger's deletes arrive on this same channel, which is how a
   *  removed friend's chips disappear without a reload. */
  function openChannel(uid: string): void {
    closeChannel()
    channelUid = uid
    channel = supabase
      .channel(`friend-tags-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_friend_tags', filter: `owner_id=eq.${uid}` },
        () => { void load() }
      )
      .subscribe()
  }

  /** Sign-out: the map is one account's private notes, so nothing survives. */
  function reset(): void {
    tagsByFriend.value = {}
    loaded.value = false
    subscribers = 0
    closeChannel()
  }

  /** The signed-in account changed under a mounted app. Every row here is
   *  owner-scoped, so the map is dropped and refetched and the channel moves to
   *  the new owner — without disturbing the refcount, since the components that
   *  registered are still mounted and still want live tags. */
  async function rebind(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { reset(); return }
    tagsByFriend.value = {}
    loaded.value = false
    if (subscribers > 0) openChannel(uid)
    else closeChannel()
    await load()
  }

  /** One subscriber leaves. The channel survives until the last one does. */
  function stopRealtime(): void {
    subscribers = Math.max(0, subscribers - 1)
    if (subscribers === 0) closeChannel()
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    const uid = auth.userId.value
    if (!uid) return
    subscribers++
    if (channel && channelUid === uid) return
    openChannel(uid)
  }

  return {
    tagsByFriend,
    usedTags,
    countsByTag,
    loading,
    loaded,
    load,
    ensureLoaded,
    tagsFor,
    hasTag,
    friendIdsWithTag,
    addTag,
    removeTag,
    toggleTag,
    forget,
    reset,
    rebind,
    startRealtime,
    stopRealtime
  }
}
