// Realtime bridge: deployed-backend signals → the widget event bus. A backend's
// ctx.emit(topic, payload) inserts a row into public.widget_app_signals; Supabase
// Realtime pushes that INSERT to the deployer's browser (RLS + the user_id filter
// keep it private), and we fan it out on the bus under the row's topic VERBATIM —
// a bot converted to a widget keeps emitting `bot:<id>`, an agent `agent:<id>`, so
// every widget that did ctx.on('bot:<id>', …) keeps reacting. This is the
// server → client half of Wires.
//
// For one release the legacy tables ride the same channel: a bot or agent that
// has not been migrated yet still inserts into bot_signals / agent_signals, and
// its `bus` rows are routed exactly as before. Their `notify` rows are NOT routed
// here any more — the alert inbox is gone; ctx.notify writes a `notice` user_doc
// that Account → Notices renders (and useAppBadge counts).
//
// The channel is a module-level singleton (one per tab), started/stopped from the
// auth lifecycle in plugins/bot-signals.client.ts. All three tables ride ONE
// channel — a second channel would double the socket bookkeeping for the same
// lifecycle.
//
// Survival kit (the live-widget half of the mobile-wake work): a bare .subscribe()
// meant a channel that died while the tab was backgrounded stayed dead for the rest
// of the session — every bus-driven widget silently stopped reacting. The channel
// resubscribes with capped backoff on failure and rejoins immediately on wake.
// (Missed BUS signals are transient by design.)

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { onWake } from '~/sync/wake'

type AppSignalRow = Database['public']['Tables']['widget_app_signals']['Row']
type SignalRow = Database['public']['Tables']['bot_signals']['Row']
type AgentSignalRow = Database['public']['Tables']['agent_signals']['Row']

const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

let channel: RealtimeChannel | null = null
// Which user the live channel is FILTERED on. An account switch moves the user straight
// from A to B without passing through null, so a bare `if (channel) return` would leave the
// channel bound to `user_id=eq.<A>` and the account you switched INTO would never receive
// its signals. Track the identity and re-subscribe when it changes.
let channelUserId: string | null = null
let channelSeq = 0
let resubTimer: ReturnType<typeof setTimeout> | null = null
let resubAttempt = 0
let unbindWake: (() => void) | null = null

export function useAppSignals() {
  const supabase = useSupabaseClient<Database>()
  const bus = useWidgetBus()

  function subscribe(userId: string) {
    // Unique topic per subscribe: removeChannel is fire-and-forget, and re-subscribing
    // under an identical topic while the old channel tears down collides.
    const ch = supabase
      .channel(`app-signals:${userId}:${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'widget_app_signals', filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as AppSignalRow
          if (typeof row.topic !== 'string' || !row.topic) return
          // Topic and payload verbatim: the backend chose both, and the converted
          // automations already fold `{ topic, ...data }` into the payload themselves.
          bus.broadcast(row.topic, row.payload ?? {})
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'bot_signals', filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as SignalRow
          if (row.delivery !== 'bus') return
          const data = (row.payload ?? {}) as Record<string, unknown>
          bus.broadcast(`bot:${row.bot_id}`, { topic: row.topic, ...data })
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'agent_signals', filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as AgentSignalRow
          if (row.delivery !== 'bus') return
          const data = (row.payload ?? {}) as Record<string, unknown>
          bus.broadcast(`agent:${row.agent_id}`, { topic: row.topic, ...data })
        }
      )
    channel = ch
    ch.subscribe((status) => {
      // Generation guard: the final CLOSED a removed channel receives must not tear
      // down its healthy replacement.
      if (channelUserId !== userId || channel !== ch) return
      if (status === 'SUBSCRIBED') {
        resubAttempt = 0
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleResubscribe(userId)
      }
    })
  }

  function scheduleResubscribe(userId: string) {
    if (resubTimer || channelUserId !== userId) return
    const delay = RESUBSCRIBE_DELAYS_MS[Math.min(resubAttempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
    resubAttempt++
    resubTimer = setTimeout(() => {
      resubTimer = null
      if (channelUserId !== userId) return
      rebind(userId)
    }, delay)
  }

  /** Drop the current channel (detached first, so the guard eats its CLOSED) and
   *  subscribe a fresh one. */
  function rebind(userId: string) {
    const old = channel
    channel = null
    if (old) void supabase.removeChannel(old)
    subscribe(userId)
  }

  function start(userId: string) {
    // Auth not hydrated yet — the plugin will call again once the id exists.
    if (!userId) return
    if (channel && channelUserId === userId) return
    if (channel) stop() // switching accounts — the old channel is filtered on the old user
    channelUserId = userId
    subscribe(userId)
    // Wake: a thawed tab rejoins NOW instead of waiting out a heartbeat timeout —
    // bus-driven widgets should react again the moment the screen is back.
    unbindWake?.()
    unbindWake = onWake(() => {
      if (channelUserId !== userId) return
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

  function stop() {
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
  }

  return { start, stop }
}
