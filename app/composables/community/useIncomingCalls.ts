// Incoming call rings. Always-on (unlike the chat-scoped DM channels): mounted once at the
// app root by AccountCallHost. A ring is a call_participants row for me in state 'invited',
// delivered over postgres_changes (RLS lets me see only my own calls). The row is resolved to
// the call + who is calling, and removed when I answer, decline, or the call closes.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { ref } from 'vue'
import type { Database } from '~/types/database.types'

export interface IncomingCall {
  callId: string
  kind: 'dm' | 'group'
  media: 'audio' | 'video'
  initiatorId: string
  name: string
  avatarUrl: string | null
  groupId: string | null
}

const incoming = ref<IncomingCall[]>([])
let channel: RealtimeChannel | null = null
let seq = 0

export function useIncomingCalls() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  function drop(callId: string): void {
    incoming.value = incoming.value.filter((c) => c.callId !== callId)
  }

  async function resolve(callId: string): Promise<void> {
    if (incoming.value.some((c) => c.callId === callId)) return
    const { data: call } = await supabase
      .from('calls').select('id, kind, media, status, initiator_id, group_id, ended_at').eq('id', callId).maybeSingle()
    if (!call || call.ended_at) return
    const { data: who } = await supabase
      .from('profiles').select('display_name, username, avatar_url').eq('id', call.initiator_id).maybeSingle()
    incoming.value = [...incoming.value, {
      callId,
      kind: call.kind as 'dm' | 'group',
      media: call.media as 'audio' | 'video',
      initiatorId: call.initiator_id,
      name: who?.display_name || who?.username || '',
      avatarUrl: who?.avatar_url ?? null,
      groupId: call.group_id
    }]
  }

  function start(): void {
    if (!import.meta.client || channel) return
    const uid = auth.userId.value
    if (!uid) return
    channel = supabase
      .channel(`incoming-calls-${uid}-${++seq}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'call_participants', filter: `user_id=eq.${uid}` }, (payload) => {
        const row = payload.new as { call_id?: string, state?: string }
        if (!row?.call_id) return
        if (row.state === 'invited') void resolve(row.call_id)
        else drop(row.call_id)
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'calls' }, (payload) => {
        const row = payload.new as { id?: string, ended_at?: string | null }
        if (row?.id && row.ended_at) drop(row.id)
      })
      .subscribe()
    // A ring that arrived while the tab was closed/asleep: pick up what is still ringing.
    void supabase
      .from('call_participants').select('call_id').eq('user_id', uid).eq('state', 'invited')
      .then(({ data }) => { for (const r of data ?? []) void resolve(r.call_id) })
  }

  function stop(): void {
    if (channel) void supabase.removeChannel(channel)
    channel = null
    incoming.value = []
  }

  return { incoming, start, stop, drop }
}
