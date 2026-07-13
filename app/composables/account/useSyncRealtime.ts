// Realtime bridge: cross-device sync nudge ("Live after Save"). When another of the
// user's devices pushes a snapshot, sync_push() bumps their public.user_sync row;
// Supabase Realtime pushes that UPDATE here (RLS's owner-only SELECT policy + the
// user_id filter keep it private), and we hand it to useSync().onRemoteRevision() —
// which flips the header Save button to "updates available" and, when this device is
// clean, live-pulls the new state.
//
// Only the tiny metadata row travels over Realtime; the heavy state bundle is NOT —
// the resulting pull fetches it from private Storage over HTTPS as usual. The channel
// is a module-level singleton (one per tab), started/stopped from the auth lifecycle
// in plugins/sync-realtime.client.ts. Mirrors useBotSignals.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

let channel: RealtimeChannel | null = null
// Which user the live channel is FILTERED on. An account switch moves the user straight
// from A to B without passing through null, so a bare `if (channel) return` would keep the
// channel bound to `user_id=eq.<A>` forever — and the account you just switched into would
// receive no live updates at all. Track the identity and re-subscribe when it changes.
let channelUserId: string | null = null

export function useSyncRealtime() {
  const supabase = useSupabaseClient<Database>()
  const sync = useSync()

  function start(userId: string) {
    if (channel && channelUserId === userId) return
    if (channel) stop() // switching accounts — the old channel is filtered on the old user
    channelUserId = userId
    channel = supabase
      .channel(`user-sync:${userId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'user_sync', filter: `user_id=eq.${userId}` },
        () => {
          // The payload's new revision is advisory; onRemoteRevision re-reads the
          // metadata authoritatively (and refreshes the token) before deciding.
          void sync.onRemoteRevision()
        }
      )
      .subscribe()
  }

  function stop() {
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
      channelUserId = null
    }
  }

  return { start, stop }
}
