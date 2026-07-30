// Realtime bridge: bot AND agent signals → the widget event bus. A bot's emit()
// inserts a row into public.bot_signals (an agent's emit_signal into
// public.agent_signals); Supabase Realtime pushes that INSERT to the owner's
// browser (RLS + the user_id filter keep it private), and we fan it out on the bus
// under `bot:<id>` / `agent:<id>`. Any widget that did ctx.on('bot:<id>', …) or
// ctx.on('agent:<id>', …) then reacts — the server → client half of Links.
//
// The channel is a module-level singleton (one per tab), started/stopped from the
// auth lifecycle in plugins/bot-signals.client.ts. Both tables ride ONE channel —
// a second channel would double the socket bookkeeping for the same lifecycle.
//
// Survival kit (the live-widget half of the mobile-wake work): a bare .subscribe()
// meant a channel that died while the tab was backgrounded stayed dead for the rest
// of the session — every bus-driven widget silently stopped reacting. The channel
// now resubscribes with capped backoff on failure and rejoins immediately on wake.
// (Missed BUS signals are transient by design; `notify` deliveries also land in the
// DB-backed inbox, which hydrates on its own lifecycle.)

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { onWake } from '~/sync/wake'

type SignalRow = Database['public']['Tables']['bot_signals']['Row']
type AgentSignalRow = Database['public']['Tables']['agent_signals']['Row']

const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

let channel: RealtimeChannel | null = null
// Which user the live channel is FILTERED on. An account switch moves the user straight
// from A to B without passing through null, so a bare `if (channel) return` would leave the
// channel bound to `user_id=eq.<A>` and the account you switched INTO would never receive
// its bot signals. Track the identity and re-subscribe when it changes.
let channelUserId: string | null = null
let channelSeq = 0
let resubTimer: ReturnType<typeof setTimeout> | null = null
let resubAttempt = 0
let unbindWake: (() => void) | null = null

export function useBotSignals() {
  const supabase = useSupabaseClient<Database>()
  const bus = useWidgetBus()
  const inbox = useBotInbox()

  function subscribe(userId: string) {
    // Unique topic per subscribe: removeChannel is fire-and-forget, and re-subscribing
    // under an identical topic while the old channel tears down collides.
    const ch = supabase
      .channel(`bot-signals:${userId}:${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'bot_signals', filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as SignalRow
          const data = (row.payload ?? {}) as Record<string, unknown>
          // Route by delivery: notify → the alert inbox; bus → subscribing widgets.
          if (row.delivery === 'bus') {
            bus.broadcast(`bot:${row.bot_id}`, { topic: row.topic, ...data })
          } else {
            inbox.add({
              id: row.id,
              botId: row.bot_id,
              topic: row.topic,
              payload: data,
              createdAt: new Date(row.created_at).getTime()
            })
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'agent_signals', filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as AgentSignalRow
          const data = (row.payload ?? {}) as Record<string, unknown>
          if (row.delivery === 'bus') {
            bus.broadcast(`agent:${row.agent_id}`, { topic: row.topic, ...data })
          } else {
            inbox.add({
              id: row.id,
              botId: row.agent_id,
              source: 'agent',
              topic: row.topic,
              payload: data,
              createdAt: new Date(row.created_at).getTime()
            })
          }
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
