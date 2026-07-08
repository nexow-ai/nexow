// Realtime bridge: bot signals → the widget event bus. A bot's
// emit() inserts a row into public.bot_signals; Supabase Realtime pushes that
// INSERT to the owner's browser (RLS + the user_id filter keep it private), and we
// fan it out on the bus under `bot:<id>`. Any widget that did
// ctx.on('bot:<id>', …) then reacts — the server → client half of Links.
//
// The channel is a module-level singleton (one per tab), started/stopped from the
// auth lifecycle in plugins/bot-signals.client.ts.

import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

type SignalRow = Database['public']['Tables']['bot_signals']['Row']

let channel: RealtimeChannel | null = null

export function useBotSignals() {
  const supabase = useSupabaseClient<Database>()
  const bus = useWidgetBus()
  const inbox = useBotInbox()

  function start(userId: string) {
    if (channel) return
    channel = supabase
      .channel('bot-signals')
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
      .subscribe()
  }

  function stop() {
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
    }
  }

  return { start, stop }
}
