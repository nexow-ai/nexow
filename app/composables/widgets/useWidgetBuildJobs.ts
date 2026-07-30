// Cross-device awareness of durable background widget builds (widget_build_jobs).
//
// A platform-mode chat build whose browser disconnected keeps running server-side
// (see server/utils/widgetBuildJobs.ts). This composable is how ANY signed-in device
// knows that: it mirrors the user's ACTIVE (queued/running) jobs into shared state,
// keyed by widget id, over one realtime channel per tab (the useBotSignals pattern,
// started/stopped from plugins/widget-build-jobs.client.ts).
//
// Events are treated as ADVISORY, notify-then-fetch style (the user_docs precedent):
// a job row carries the full request payload, which can exceed the realtime record
// cap, so on any event we refetch the slim active set instead of trusting the event
// payload. A widget leaving the active set means its job settled — 'done' arrives
// through user_docs replication (the built record), 'error' surfaces as the chat's
// retryable interrupted card.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { onWake } from '~/sync/wake'

export interface ActiveWidgetBuild {
  jobId: string
  status: 'queued' | 'running'
  /** Coarse live phase (thinking / reading-docs / writing) pushed by the runner. */
  phase: string | null
  updatedAt: number
}

let channel: RealtimeChannel | null = null
// Which user the live channel is FILTERED on (account switches go A→B without
// passing through null — the useBotSignals rebind pattern).
let channelUserId: string | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let channelSeq = 0
let resubTimer: ReturnType<typeof setTimeout> | null = null
let resubAttempt = 0
let unbindWake: (() => void) | null = null
const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

/** The active-builds map alone (widget id → job), for consumers that only read —
 *  e.g. useWidgetChat deciding between "building in background" and "interrupted". */
export function useWidgetBuildState() {
  return useState<Record<string, ActiveWidgetBuild>>('nexow-widget-builds', () => ({}))
}

export function useWidgetBuildJobs() {
  const supabase = useSupabaseClient<Database>()
  const builds = useWidgetBuildState()

  async function refresh(userId: string): Promise<void> {
    // Never hit PostgREST with an unhydrated identity (`user_id=eq.undefined` → 400).
    if (!userId) return
    const { data, error } = await supabase
      .from('widget_build_jobs')
      .select('id, widget_id, status, phase, updated_at')
      .eq('user_id', userId)
      .in('status', ['queued', 'running'])
    if (error || !data || channelUserId !== userId) return
    const next: Record<string, ActiveWidgetBuild> = {}
    for (const row of data) {
      next[row.widget_id] = {
        jobId: row.id,
        status: row.status as 'queued' | 'running',
        phase: row.phase,
        updatedAt: Date.parse(row.updated_at)
      }
    }
    builds.value = next
  }

  // Coalesce event bursts (claim + phase updates land close together).
  function scheduleRefresh(userId: string): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void refresh(userId)
    }, 200)
  }

  /**
   * Subscribe the build-jobs feed with the survival kit the other sync channels have.
   *
   * This channel decides whether a widget looks like it is BUILDING. Left bare, a
   * socket that died while the phone was backgrounded never came back, and `builds`
   * froze at whatever it last saw: either every later build was invisible, or a
   * finished one span forever. The unique topic per subscribe matters too —
   * removeChannel is fire-and-forget, so re-subscribing under the old fixed topic
   * collided with the channel still tearing down.
   */
  function subscribe(userId: string): void {
    const ch = supabase
      .channel(`widget-builds:${userId}:${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'widget_build_jobs', filter: `user_id=eq.${userId}` },
        () => scheduleRefresh(userId)
      )
    channel = ch
    ch.subscribe((status) => {
      // Generation guard: the final CLOSED delivered to a replaced channel must not
      // tear down its healthy successor.
      if (channelUserId !== userId || channel !== ch) return
      if (status === 'SUBSCRIBED') {
        resubAttempt = 0
        // Gap recovery: whatever changed while the socket was down comes in via the
        // refetch on (re)subscribe.
        void refresh(userId)
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleResubscribe(userId)
      }
    })
  }

  function scheduleResubscribe(userId: string): void {
    if (resubTimer || channelUserId !== userId) return
    const delay = RESUBSCRIBE_DELAYS_MS[Math.min(resubAttempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
    resubAttempt++
    resubTimer = setTimeout(() => {
      resubTimer = null
      if (channelUserId !== userId) return
      rebind(userId)
    }, delay)
  }

  function rebind(userId: string): void {
    const old = channel
    channel = null
    if (old) void supabase.removeChannel(old)
    subscribe(userId)
  }

  function start(userId: string): void {
    // Auth not hydrated yet — the plugin will call again once the id exists.
    if (!userId) return
    if (channel && channelUserId === userId) return
    if (channel) stop()
    channelUserId = userId
    void refresh(userId)
    subscribe(userId)
    // Wake: a thawed device re-reads the active jobs immediately and rejoins a dead
    // channel, instead of waiting out a heartbeat and a frozen backoff timer while
    // showing a build state that stopped being true hours ago.
    unbindWake?.()
    unbindWake = onWake(() => {
      if (channelUserId !== userId) return
      void refresh(userId)
      const state = (channel as unknown as { state?: string } | null)?.state
      if (state === 'joined' || state === 'joining') return
      if (resubTimer) {
        clearTimeout(resubTimer)
        resubTimer = null
      }
      resubAttempt = 0
      rebind(userId)
    })
  }

  function stop(): void {
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    if (resubTimer) {
      clearTimeout(resubTimer)
      resubTimer = null
    }
    resubAttempt = 0
    unbindWake?.()
    unbindWake = null
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
    }
    channelUserId = null
    builds.value = {}
  }

  return { builds, start, stop, refresh }
}
