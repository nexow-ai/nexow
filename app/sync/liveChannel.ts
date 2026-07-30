// The survival kit every per-user realtime channel needs, in one place.
//
// A `.subscribe()` with no status handling is fine right up until the socket dies —
// and on a backgrounded mobile/PWA tab it dies routinely, without a clean close. The
// channel then stays dead for the rest of the session while the UI keeps rendering
// whatever it last saw, which reads as "the app stopped updating" rather than as an
// error. Realtime also never replays what was missed, so rejoining is only half the
// job: something has to go and ASK what changed.
//
// The four properties, learned one incident at a time in replicator.ts / layoutSync.ts:
//
//  * UNIQUE TOPIC PER SUBSCRIBE. removeChannel is fire-and-forget; re-subscribing
//    under the same topic collides with the channel still tearing down.
//  * GENERATION GUARD. realtime-js delivers a final CLOSED to a channel's own callback
//    when it is removed. Without an identity check that echo re-triggers the resubscribe
//    that just replaced it — tearing down the healthy channel every backoff period.
//  * CAPPED-BACKOFF RESUBSCRIBE on CHANNEL_ERROR / TIMED_OUT / CLOSED.
//  * GAP RECOVERY on every (re)SUBSCRIBE, plus on wake — where it also force-rejoins,
//    because the backoff timer was frozen with the tab and may be 30s from firing.
//
// Callers keep owning their data (`onResync` is theirs); this owns the socket.

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { onWake } from '~/sync/wake'

const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

export interface LiveChannelOptions {
  /** Topic prefix; a per-subscribe sequence number is appended. */
  name: string
  client: SupabaseClient
  /** Attach the subscriptions. Called fresh for every (re)subscribe. */
  bind: (channel: RealtimeChannel) => RealtimeChannel
  /** Re-read authoritative state: on every (re)SUBSCRIBE and on wake. Realtime does
   *  not replay rows missed while the socket was down, so this is what closes the gap. */
  onResync?: () => void
}

export interface LiveChannel {
  stop: () => void
}

/** Subscribe a channel that survives sleeping tabs, dropped sockets and wake-ups. */
export function startLiveChannel(opts: LiveChannelOptions): LiveChannel {
  const { name, client, bind, onResync } = opts
  let channel: RealtimeChannel | null = null
  let seq = 0
  let resubTimer: ReturnType<typeof setTimeout> | null = null
  let attempt = 0
  let stopped = false

  function subscribe(): void {
    const ch = bind(client.channel(`${name}:${++seq}`))
    channel = ch
    ch.subscribe((status) => {
      if (stopped || channel !== ch) return
      if (status === 'SUBSCRIBED') {
        attempt = 0
        onResync?.()
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleResubscribe()
      }
    })
  }

  function scheduleResubscribe(): void {
    if (resubTimer || stopped) return
    const delay = RESUBSCRIBE_DELAYS_MS[Math.min(attempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
    attempt++
    resubTimer = setTimeout(() => {
      resubTimer = null
      if (stopped) return
      rebind()
    }, delay)
  }

  function rebind(): void {
    // Detach BEFORE removeChannel so the generation guard swallows the final CLOSED.
    const old = channel
    channel = null
    if (old) void client.removeChannel(old)
    subscribe()
  }

  subscribe()

  const unbindWake = onWake(() => {
    if (stopped) return
    onResync?.()
    const state = (channel as unknown as { state?: string } | null)?.state
    if (state === 'joined' || state === 'joining') return
    if (resubTimer) {
      clearTimeout(resubTimer)
      resubTimer = null
    }
    attempt = 0
    rebind()
  })

  return {
    stop() {
      stopped = true
      unbindWake()
      if (resubTimer) {
        clearTimeout(resubTimer)
        resubTimer = null
      }
      if (channel) void client.removeChannel(channel)
      channel = null
    }
  }
}
