// Live online presence for DMs, on a single shared Realtime presence channel.
// Every viewer with the Messages surface open tracks their own user id on the
// `dm-presence` channel; the union of everyone's tracked ids is who's "online".
// Ephemeral — no database table, nothing persisted; when you close the surface
// you drop off the channel and others see you go offline.
//
// Singleton with a tiny reference count so the Messages tab and the open chat can
// each start()/stop() it without tearing the channel down under the other.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { computed, ref } from 'vue'
import type { Database } from '~/types/database.types'

interface PresenceMeta { uid: string }

const onlineIds = ref<Set<string>>(new Set())
let channel: RealtimeChannel | null = null
let refCount = 0

export function useDmPresence() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const onlineCount = computed(() => onlineIds.value.size)

  function isOnline(id: string | null | undefined): boolean {
    return !!id && onlineIds.value.has(id)
  }

  function rebuild(): void {
    if (!channel) return
    const state = channel.presenceState<PresenceMeta>()
    const ids = new Set<string>()
    for (const key of Object.keys(state)) {
      for (const meta of state[key] ?? []) if (meta.uid) ids.add(meta.uid)
    }
    onlineIds.value = ids
  }

  function start(): void {
    if (!import.meta.client) return
    const uid = auth.userId.value
    if (!uid) return
    refCount += 1
    if (channel) return
    channel = supabase
      .channel('dm-presence', { config: { presence: { key: uid } } })
      .on('presence', { event: 'sync' }, rebuild)
      .on('presence', { event: 'join' }, rebuild)
      .on('presence', { event: 'leave' }, rebuild)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void channel?.track({ uid })
      })
  }

  function stop(): void {
    refCount = Math.max(0, refCount - 1)
    if (refCount > 0) return
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
    }
    onlineIds.value = new Set()
  }

  return { onlineIds, onlineCount, isOnline, start, stop }
}
