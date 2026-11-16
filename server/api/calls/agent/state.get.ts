// The agent asks, at join and whenever it wonders: is this call still open, in which mode, who
// invited me, who is on it? The data channel carries mode changes, but the database is the
// source of truth.

import { requireAgent, agentCallId, loadAgentCall } from '../../../utils/callAgent'
import { serviceRoleClient } from '../../../utils/supabaseService'

export default defineEventHandler(async (event) => {
  requireAgent(event)
  const callId = agentCallId(getQuery(event).callId)
  const db = serviceRoleClient()
  const call = await loadAgentCall(db, callId, { allowEnded: true })
  const { data: people } = await db.from('call_participants').select('user_id, state').eq('call_id', callId)
  const ids = (people ?? []).map((p) => p.user_id)
  const { data: profiles } = ids.length ? await db.from('profiles').select('id, display_name, username').in('id', ids) : { data: [] }
  const nameOf = new Map((profiles ?? []).map((p) => [p.id, p.display_name || p.username || '']))
  return {
    open: !call.ended_at,
    kind: call.kind,
    mode: call.kwami_mode,
    invokerId: call.kwami_invited_by,
    startedAt: call.started_at,
    participants: (people ?? []).map((p) => ({ id: p.user_id, state: p.state, name: nameOf.get(p.user_id) ?? '' }))
  }
})
