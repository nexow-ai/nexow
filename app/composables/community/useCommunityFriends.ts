// The social-relations surface behind the Community "Friends" tab: the three
// relation lists (friends / followers / following), the blocked list, and the
// mutations that reshape them (follow-back, unfollow, remove friend, block,
// unblock). Friends are derived server-side (a mutual follow) and maintained by
// DB triggers, so every mutation here is expressed in terms of profile_follows /
// profile_blocks — the client never writes profile_friends directly.
//
// Singleton (module-level refs) like useCommunityNotifications so the panel's
// Friends-tab unread badge and the list views share one source. The owning
// component drives load/start/stop over the panel's open state.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import { useFriendTags } from '~/composables/community/useFriendTags'
import { markProfileBlocked, setBlockedProfiles } from '~/composables/community/useBlockedProfiles'
import type { Database } from '~/types/database.types'

export interface RelationPerson {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
  /** Viewer follows this person. */
  followedByViewer: boolean
  /** This person follows the viewer. */
  followsViewer: boolean
}

// Server rule: A may message B iff B follows A. So the viewer may DM a person
// exactly when that person follows the viewer (friends satisfy this both ways;
// people you only follow do not, until they follow back). Mirrors public.can_dm.
export function canDm(person: RelationPerson): boolean {
  return person.followsViewer
}

const friends = ref<RelationPerson[]>([])
const followers = ref<RelationPerson[]>([])
const following = ref<RelationPerson[]>([])
const blocked = ref<RelationPerson[]>([])
/** Unread received-message count keyed by the sending peer's id. */
const unreadByPeer = ref<Record<string, number>>({})
const loading = ref(false)
/** True once `loadFriends` has completed for the current viewer (incl. empty). */
const friendsLoaded = ref(false)
/** Which viewer `friendsLoaded` describes — reset when the account switches. */
let friendsLoadedFor: string | null = null
/** In-flight friends fetch — so many PostCards can ask without fanning out. */
let friendsInflight: Promise<void> | null = null

let channel: RealtimeChannel | null = null
let channelSeq = 0

const totalUnread = computed(() =>
  Object.values(unreadByPeer.value).reduce((sum, n) => sum + n, 0)
)

export function useCommunityFriends() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  // Friend tags are purged server-side by a trigger the moment a mutual follow
  // breaks (see 0105). The local map is dropped in step so the chips go with the
  // friend even on a surface that never opened a realtime channel.
  const friendTags = useFriendTags()

  /** Fetch profile rows for `ids` and resolve both follow directions vs. the
   *  viewer in one round of queries, keyed by id for order-preserving mapping. */
  async function hydrate(ids: string[]): Promise<Map<string, RelationPerson>> {
    const map = new Map<string, RelationPerson>()
    const unique = [...new Set(ids)]
    const uid = auth.userId.value
    if (!unique.length || !uid) return map

    const [{ data: profiles }, { data: iFollow }, { data: followMe }] = await Promise.all([
      supabase.from('profiles').select('id, username, display_name, avatar_url').in('id', unique),
      supabase.from('profile_follows').select('following_id').eq('follower_id', uid).in('following_id', unique),
      supabase.from('profile_follows').select('follower_id').eq('following_id', uid).in('follower_id', unique)
    ])

    const followed = new Set((iFollow ?? []).map((r) => r.following_id))
    const followsMe = new Set((followMe ?? []).map((r) => r.follower_id))
    for (const p of profiles ?? []) {
      map.set(p.id, { ...p, followedByViewer: followed.has(p.id), followsViewer: followsMe.has(p.id) })
    }
    return map
  }

  function order(ids: string[], map: Map<string, RelationPerson>): RelationPerson[] {
    return ids.map((id) => map.get(id)).filter((p): p is RelationPerson => !!p)
  }

  async function loadFriends(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) {
      friends.value = []
      friendsLoaded.value = false
      friendsLoadedFor = null
      return
    }
    const { data } = await supabase
      .from('profile_friends')
      .select('profile_a, profile_b, created_at')
      .or(`profile_a.eq.${uid},profile_b.eq.${uid}`)
      .order('created_at', { ascending: false })
    const ids = (data ?? []).map((r) => (r.profile_a === uid ? r.profile_b : r.profile_a))
    friends.value = order(ids, await hydrate(ids))
    friendsLoadedFor = uid
    friendsLoaded.value = true
  }

  /** Idempotent friends hydrate for surfaces that only need the contact set
   *  (post/marketplace author chrome). Concurrent callers share one request. */
  async function ensureFriendsLoaded(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) {
      friends.value = []
      friendsLoaded.value = false
      friendsLoadedFor = null
      return
    }
    if (friendsLoaded.value && friendsLoadedFor === uid) return
    if (friendsInflight) { await friendsInflight; return }
    friendsInflight = loadFriends().finally(() => { friendsInflight = null })
    await friendsInflight
  }

  async function loadFollowers(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { followers.value = []; return }
    const { data } = await supabase
      .from('profile_follows')
      .select('follower_id, created_at')
      .eq('following_id', uid)
      .order('created_at', { ascending: false })
    const ids = (data ?? []).map((r) => r.follower_id)
    followers.value = order(ids, await hydrate(ids))
  }

  async function loadFollowing(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { following.value = []; return }
    const { data } = await supabase
      .from('profile_follows')
      .select('following_id, created_at')
      .eq('follower_id', uid)
      .order('created_at', { ascending: false })
    const ids = (data ?? []).map((r) => r.following_id)
    following.value = order(ids, await hydrate(ids))
  }

  async function loadBlocked(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { blocked.value = []; return }
    const { data } = await supabase
      .from('profile_blocks')
      .select('blocked_id, created_at')
      .eq('blocker_id', uid)
      .order('created_at', { ascending: false })
    const ids = (data ?? []).map((r) => r.blocked_id)
    if (data) setBlockedProfiles(uid, ids)
    blocked.value = order(ids, await hydrate(ids))
  }

  /** Unread badge counts per peer: received messages not yet marked read. */
  async function loadUnread(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) { unreadByPeer.value = {}; return }
    const { data } = await supabase
      .from('dm_messages')
      .select('sender_id')
      .eq('recipient_id', uid)
      .is('read_at', null)
    const counts: Record<string, number> = {}
    for (const r of data ?? []) counts[r.sender_id] = (counts[r.sender_id] ?? 0) + 1
    unreadByPeer.value = counts
  }

  async function loadAll(): Promise<void> {
    if (!auth.userId.value) return
    loading.value = true
    try {
      await Promise.all([loadFriends(), loadFollowers(), loadFollowing(), loadBlocked(), loadUnread()])
    } finally {
      loading.value = false
    }
  }

  /** Follow someone. If they already follow the viewer this completes a mutual
   *  pair and the DB trigger creates the friend — so we refresh friends. */
  async function followBack(person: RelationPerson): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const { error } = await supabase.from('profile_follows').insert({ follower_id: uid, following_id: person.id })
    if (error) return { error: 'failed' }
    person.followedByViewer = true
    if (person.followsViewer) await loadFriends()
    return {}
  }

  /** Unfollow a person the viewer follows. Removing a friend is the same
   *  operation: dropping the viewer→person follow breaks the mutual follow, so
   *  the DB trigger drops the friendship automatically. The other user keeps
   *  following the viewer (becoming a plain follower) until they also unfollow.
   *  This is exactly the "friends auto-remove when one side unfollows" rule. */
  async function unfollow(person: RelationPerson): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const { error } = await supabase.from('profile_follows').delete().eq('follower_id', uid).eq('following_id', person.id)
    if (error) return { error: 'failed' }
    friends.value = friends.value.filter((p) => p.id !== person.id)
    following.value = following.value.filter((p) => p.id !== person.id)
    friendTags.forget(person.id)
    return {}
  }

  /** Alias documenting intent at the call site: remove friend === unfollow. */
  const removeFriend = unfollow

  /** Block a profile. The DB trigger severs follows in both directions (which in
   *  turn drops any friend), so we optimistically clear the person from every
   *  relation list and surface them under Blocked. */
  async function block(person: RelationPerson): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const { error } = await supabase.from('profile_blocks').insert({ blocker_id: uid, blocked_id: person.id })
    if (error) return { error: 'failed' }
    markProfileBlocked(person.id, true)
    friends.value = friends.value.filter((p) => p.id !== person.id)
    followers.value = followers.value.filter((p) => p.id !== person.id)
    following.value = following.value.filter((p) => p.id !== person.id)
    if (!blocked.value.some((p) => p.id === person.id)) {
      blocked.value = [{ ...person, followedByViewer: false, followsViewer: false }, ...blocked.value]
    }
    friendTags.forget(person.id)
    return {}
  }

  async function unblock(person: RelationPerson): Promise<{ error?: string }> {
    const uid = auth.userId.value
    if (!uid) return { error: 'notSignedIn' }
    const { error } = await supabase.from('profile_blocks').delete().eq('blocker_id', uid).eq('blocked_id', person.id)
    if (error) return { error: 'failed' }
    markProfileBlocked(person.id, false)
    blocked.value = blocked.value.filter((p) => p.id !== person.id)
    return {}
  }

  /** Clear a peer's unread badge locally (the chat view marks the rows read). */
  function markPeerRead(peerId: string): void {
    if (!unreadByPeer.value[peerId]) return
    const next = { ...unreadByPeer.value }
    delete next[peerId]
    unreadByPeer.value = next
  }

  function stopRealtime(): void {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function startRealtime(): void {
    if (!import.meta.client) return
    const uid = auth.userId.value
    if (!uid) return
    stopRealtime()
    channel = supabase
      .channel(`community-friends-${++channelSeq}`)
      // Someone followed/unfollowed the viewer → followers (and maybe friends) shift.
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_follows', filter: `following_id=eq.${uid}` },
        () => { void loadFollowers(); void loadFriends() }
      )
      // The viewer's own follows changed → following (and maybe friends) shift.
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_follows', filter: `follower_id=eq.${uid}` },
        () => { void loadFollowing(); void loadFriends() }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_blocks', filter: `blocker_id=eq.${uid}` },
        () => { void loadBlocked() }
      )
      // Incoming DM → bump the sender's unread badge.
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'dm_messages', filter: `recipient_id=eq.${uid}` },
        (payload) => {
          const sender = (payload.new as { sender_id?: string }).sender_id
          if (sender) unreadByPeer.value = { ...unreadByPeer.value, [sender]: (unreadByPeer.value[sender] ?? 0) + 1 }
        }
      )
      .subscribe()
  }

  return {
    friends,
    followers,
    following,
    blocked,
    unreadByPeer,
    totalUnread,
    loading,
    friendsLoaded,
    loadAll,
    loadFriends,
    ensureFriendsLoaded,
    loadFollowers,
    loadFollowing,
    loadBlocked,
    loadUnread,
    followBack,
    unfollow,
    removeFriend,
    block,
    unblock,
    markPeerRead,
    startRealtime,
    stopRealtime
  }
}
