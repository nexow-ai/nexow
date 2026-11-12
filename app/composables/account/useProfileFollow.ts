// Social actions for one public profile page: follow state + optimistic toggle
// (adjusting the SSR follower count), the can_dm check behind the Message
// button, and block. Per-instance — the page owns one for the viewed profile.
//
// Realtime: when the viewed profile starts (or stops) following the viewer,
// canDm flips without a reload — the Message button unlocks live. Also
// re-reads the viewer's own follow row so Accept/withdraw paths stay coherent.

import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { Database } from '~/types/database.types'
import { startLiveChannel, type LiveChannel } from '~/sync/liveChannel'
import { markProfileBlocked } from '~/composables/community/useBlockedProfiles'

export function useProfileFollow(profileId: Ref<string | null>, followerCount: Ref<number>) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const following = ref(false)
  const canDm = ref(false)
  const pending = ref(false)

  const isSelf = computed(() => !!profileId.value && auth.userId.value === profileId.value)

  let followChannel: LiveChannel | null = null
  let followChannelKey: string | null = null

  async function loadState(): Promise<void> {
    const uid = auth.userId.value
    const target = profileId.value
    if (!uid || !target || uid === target) {
      following.value = false
      canDm.value = false
      return
    }
    const [{ data: follow }, { data: dmAllowed }] = await Promise.all([
      supabase
        .from('profile_follows')
        .select('follower_id')
        .eq('follower_id', uid)
        .eq('following_id', target)
        .maybeSingle(),
      supabase.rpc('can_dm', { p_sender: uid, p_recipient: target })
    ])
    following.value = !!follow
    canDm.value = dmAllowed === true
  }

  function stopFollowLive() {
    if (followChannel) {
      followChannel.stop()
      followChannel = null
      followChannelKey = null
    }
  }

  /** Watch the mutual-follow edges that gate Message: them→viewer (canDm) and
   *  viewer→them (following). profile_follows is already in the realtime
   *  publication (0013). */
  function startFollowLive(viewerId: string, targetId: string) {
    const key = `${viewerId}:${targetId}`
    if (followChannel && followChannelKey === key) return
    stopFollowLive()
    followChannelKey = key
    followChannel = startLiveChannel({
      name: `profile-follow:${key}`,
      client: supabase as unknown as Parameters<typeof startLiveChannel>[0]['client'],
      bind: (ch) =>
        ch
          // They follow (or unfollow) the viewer → Message unlocks / locks.
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'profile_follows',
              filter: `follower_id=eq.${targetId}`
            },
            (payload) => {
              const row = (payload.new ?? payload.old) as { following_id?: string } | null
              if (row?.following_id !== viewerId) return
              void loadState()
            }
          )
          // Viewer follow changes from another tab / Accept path.
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'profile_follows',
              filter: `follower_id=eq.${viewerId}`
            },
            (payload) => {
              const row = (payload.new ?? payload.old) as { following_id?: string } | null
              if (row?.following_id !== targetId) return
              void loadState()
            }
          ),
      onResync: () => { void loadState() }
    })
  }

  watch([profileId, () => auth.userId.value], ([target, uid]) => {
    void loadState()
    if (import.meta.client && uid && target && uid !== target) startFollowLive(uid, target)
    else stopFollowLive()
  }, { immediate: true })

  onBeforeUnmount(stopFollowLive)

  /** Optimistic follow/unfollow; returns notSignedIn for the auth gate. */
  async function toggleFollow(): Promise<{ error?: 'notSignedIn' | 'failed' }> {
    const uid = auth.userId.value
    const target = profileId.value
    if (!uid) return { error: 'notSignedIn' }
    if (!target || pending.value || uid === target) return {}
    pending.value = true
    const next = !following.value
    following.value = next
    followerCount.value = Math.max(0, followerCount.value + (next ? 1 : -1))
    try {
      const { error } = next
        ? await supabase.from('profile_follows').insert({ follower_id: uid, following_id: target })
        : await supabase.from('profile_follows').delete().eq('follower_id', uid).eq('following_id', target)
      if (error) {
        following.value = !next
        followerCount.value = Math.max(0, followerCount.value + (next ? -1 : 1))
        return { error: 'failed' }
      }
      // Mutual follow may have flipped can_dm; re-check after the write settles.
      void loadState()
      return {}
    } finally {
      pending.value = false
    }
  }

  /** Block severs follows/friends via the DB trigger; the feed hides both sides. */
  async function blockProfile(): Promise<{ error?: 'notSignedIn' | 'failed' }> {
    const uid = auth.userId.value
    const target = profileId.value
    if (!uid) return { error: 'notSignedIn' }
    if (!target || uid === target) return {}
    const { error } = await supabase
      .from('profile_blocks')
      .insert({ blocker_id: uid, blocked_id: target })
    if (error && error.code !== '23505') return { error: 'failed' }
    markProfileBlocked(target, true)
    following.value = false
    canDm.value = false
    return {}
  }

  return { following, canDm, pending, isSelf, toggleFollow, blockProfile, reload: loadState }
}
