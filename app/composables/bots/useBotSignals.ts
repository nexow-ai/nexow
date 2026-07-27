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

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

type SignalRow = Database['public']['Tables']['bot_signals']['Row']
type AgentSignalRow = Database['public']['Tables']['agent_signals']['Row']

let channel: RealtimeChannel | null = null
// Which user the live channel is FILTERED on. An account switch moves the user straight
// from A to B without passing through null, so a bare `if (channel) return` would leave the
// channel bound to `user_id=eq.<A>` and the account you switched INTO would never receive
// its bot signals. Track the identity and re-subscribe when it changes.
let channelUserId: string | null = null

export function useBotSignals() {
  const supabase = useSupabaseClient<Database>()
  const bus = useWidgetBus()
  const inbox = useBotInbox()

  function start(userId: string) {
    // Auth not hydrated yet — the plugin will call again once the id exists.
    if (!userId) return
    if (channel && channelUserId === userId) return
    if (channel) stop() // switching accounts — the old channel is filtered on the old user
    channelUserId = userId
    channel = supabase
      .channel(`bot-signals:${userId}`)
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
