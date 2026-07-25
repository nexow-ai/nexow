// Social actions for one public profile page: follow state + optimistic toggle
// (adjusting the SSR follower count), the can_dm check behind the Message
// button, and block. Per-instance — the page owns one for the viewed profile.

import { computed, ref, watch, type Ref } from 'vue'
import type { Database } from '~/types/database.types'

export function useProfileFollow(profileId: Ref<string | null>, followerCount: Ref<number>) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const following = ref(false)
  const canDm = ref(false)
  const pending = ref(false)

  const isSelf = computed(() => !!profileId.value && auth.userId.value === profileId.value)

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

  watch([profileId, () => auth.userId.value], () => { void loadState() }, { immediate: true })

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
      return {}
    } finally {
      pending.value = false
    }
  }

  /** Block severs follows/contacts via the DB trigger; the feed hides both sides. */
  async function blockProfile(): Promise<{ error?: 'notSignedIn' | 'failed' }> {
    const uid = auth.userId.value
    const target = profileId.value
    if (!uid) return { error: 'notSignedIn' }
    if (!target || uid === target) return {}
    const { error } = await supabase
      .from('profile_blocks')
      .insert({ blocker_id: uid, blocked_id: target })
    if (error && error.code !== '23505') return { error: 'failed' }
    following.value = false
    canDm.value = false
    return {}
  }

  return { following, canDm, pending, isSelf, toggleFollow, blockProfile, reload: loadState }
}
