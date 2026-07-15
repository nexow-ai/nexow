// Live public-profile row. Seeds from the SSR snapshot, then patches in place on
// every `profiles` UPDATE for this id so the public /<username> page reflects
// metadata + theme edits (avatar, banner, bio, country, accent, theme preset,
// visibility flags) without a reload. Read-only + anon-safe.

import { onBeforeUnmount, ref, watch } from 'vue'
import type { Database } from '~/types/database.types'
import type { PublicProfile } from '~/types/profileFeed'

let channelSeq = 0

export function useProfileRealtime(initial: MaybeRefOrGetter<PublicProfile | null>) {
  const supabase = useSupabaseClient<Database>()

  const profile = ref<PublicProfile | null>(toValue(initial))
  let channel: ReturnType<typeof supabase.channel> | null = null
  let currentId: string | null = null

  function stop() {
    if (!channel) return
    void supabase.removeChannel(channel)
    channel = null
  }

  function start(id: string) {
    if (!import.meta.client) return
    stop()
    currentId = id
    channel = supabase
      .channel(`profile-row-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${id}` },
        (payload) => {
          const row = payload.new as PublicProfile
          profile.value = { ...(profile.value ?? {} as PublicProfile), ...row }
        }
      )
      .subscribe()
  }

  // Re-seed + (re)subscribe when the SSR profile resolves or the id changes.
  watch(
    () => toValue(initial),
    (next) => {
      if (next && next.id !== currentId) {
        profile.value = next
        start(next.id)
      } else if (next && profile.value?.id === next.id) {
        // keep any live-patched fields; only fill when we had nothing
        if (!profile.value) profile.value = next
      } else if (!next) {
        profile.value = null
        stop()
        currentId = null
      }
    },
    { immediate: true }
  )

  onBeforeUnmount(stop)

  return { profile }
}
