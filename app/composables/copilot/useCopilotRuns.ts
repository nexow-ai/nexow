// Cross-device awareness of durable Copilot runs (copilot_runs).
//
// A platform-mode turn runs on the server (see ~/copilot/copilotRun.ts). This
// composable is how ANY signed-in device knows about it: it mirrors the account's
// active runs — id, conversation, turn, status, checkpointed progress, a pending
// trade confirmation — into shared state over one realtime channel per tab (the
// useWidgetBuildJobs pattern, started/stopped from plugins/copilot-runs.client.ts).
//
// Events are ADVISORY, notify-then-fetch: the row carries the full request payload,
// which can exceed the realtime record cap, so on any event the slim active set is
// refetched. useCopilot subscribes to `onChange` and does the actual mirroring into
// its sessions (paint the checkpoint, adopt the finished doc, show the confirm
// dialog); this module only keeps the map honest.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { onWake } from '~/sync/wake'
import {
  isActiveRunStatus,
  readRunProgress,
  STALE_RUN_MS,
  type CopilotRunConfirm,
  type CopilotRunProgress,
  type CopilotRunStatus
} from '~/copilot/copilotRun'

export interface MirroredCopilotRun {
  id: string
  conversationId: string
  turnId: string
  status: CopilotRunStatus
  progress: CopilotRunProgress | null
  pendingConfirm: CopilotRunConfirm | null
  error: string | null
  updatedAt: number
}

/** Runs settled this recently are still reported (with their terminal status), so a
 *  device that was mirroring one learns HOW it ended and can adopt the doc. */
const RECENT_SETTLED_MS = 5 * 60_000

let channel: RealtimeChannel | null = null
let channelUserId: string | null = null
let channelSeq = 0
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let resubTimer: ReturnType<typeof setTimeout> | null = null
let resubAttempt = 0
let unbindWake: (() => void) | null = null
const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
const listeners = new Set<(runs: Record<string, MirroredCopilotRun>) => void>()

/** Runs by CONVERSATION id (one active turn per conversation at a time). */
export function useCopilotRunState() {
  return useState<Record<string, MirroredCopilotRun>>('nexow-copilot-runs', () => ({}))
}

/** True once the first fetch after (re)start landed — before that, "no run" means
 *  "don't know yet", and a reload must not declare a live turn interrupted. */
export function useCopilotRunsReady() {
  return useState<boolean>('nexow-copilot-runs-ready', () => false)
}

/** Subscribe to every change of the mirrored set. Returns the unsubscribe. */
export function onCopilotRunsChange(fn: (runs: Record<string, MirroredCopilotRun>) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useCopilotRuns() {
  const supabase = useSupabaseClient<Database>()
  const runs = useCopilotRunState()
  const ready = useCopilotRunsReady()

  async function refresh(userId: string): Promise<void> {
    if (!userId) return
    const since = new Date(Date.now() - RECENT_SETTLED_MS).toISOString()
    // Every caller fires this and forgets it (`void refresh(…)`), so a query that
    // THROWS rather than returning `{ error }` became an unhandled rejection — in the
    // app, and in 54 test files whose mocked client stops short of `.or()`, which is
    // what kept the full suite red with every test passing. A failed background
    // refresh just leaves the mirror as it was; the next wake or realtime event
    // refreshes again.
    const query = () => supabase
      .from('copilot_runs')
      .select('id, conversation_id, turn_id, status, progress, pending_confirm, error, updated_at')
      .eq('user_id', userId)
      .or(`status.in.(queued,running),updated_at.gte."${since}"`)
      .order('updated_at', { ascending: true })
    let result: Awaited<ReturnType<typeof query>>
    try {
      result = await query()
    } catch (err) {
      console.warn('[nexow] copilot runs refresh failed', err)
      return
    }
    const { data, error } = result
    if (error || !data || channelUserId !== userId) return
    const now = Date.now()
    const next: Record<string, MirroredCopilotRun> = {}
    for (const row of data) {
      const updatedAt = Date.parse(row.updated_at)
      // A row nothing has touched in STALE_RUN_MS is not a run in progress; mirroring
      // it would keep the conversation locked with a spinner that never resolves.
      if (isActiveRunStatus(row.status) && Number.isFinite(updatedAt) && now - updatedAt > STALE_RUN_MS) continue
      const status = row.status as CopilotRunStatus
      const prev = next[row.conversation_id]
      // Newest wins per conversation (rows arrive oldest-first); an active run always
      // beats a settled one.
      if (prev && isActiveRunStatus(prev.status) && !isActiveRunStatus(status)) continue
      next[row.conversation_id] = {
        id: row.id,
        conversationId: row.conversation_id,
        turnId: row.turn_id,
        status,
        progress: readRunProgress(row.progress),
        pendingConfirm: (row.pending_confirm as CopilotRunConfirm | null) ?? null,
        error: row.error,
        updatedAt
      }
    }
    runs.value = next
    ready.value = true
    for (const fn of listeners) {
      try {
        fn(next)
      } catch (err) {
        console.warn('[nexow] copilot run listener failed', err)
      }
    }
  }

  function scheduleRefresh(userId: string): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void refresh(userId)
    }, 150)
  }

  function subscribe(userId: string): void {
    const ch = supabase
      .channel(`copilot-runs:${userId}:${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'copilot_runs', filter: `user_id=eq.${userId}` },
        () => scheduleRefresh(userId)
      )
    channel = ch
    ch.subscribe((status) => {
      if (channelUserId !== userId || channel !== ch) return
      if (status === 'SUBSCRIBED') {
        resubAttempt = 0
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
    if (!userId) return
    if (channel && channelUserId === userId) return
    if (channel) stop()
    channelUserId = userId
    ready.value = false
    void refresh(userId)
    subscribe(userId)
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
    runs.value = {}
    ready.value = false
  }

  /** Re-read now (after a send, a stop, a confirm) without waiting for realtime. */
  function refreshNow(): void {
    if (channelUserId) void refresh(channelUserId)
  }

  return { runs, ready, start, stop, refresh, refreshNow }
}
