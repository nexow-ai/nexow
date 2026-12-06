// The agent streams what was said. Batched (≤ 50 segments), only while the call is open and
// Kwami is invited — a call nobody invited Kwami to has no transcript, whatever a client sends.
// Speakers must be people on the call (or Kwami itself); anything else is dropped.

import { requireAgent, agentCallId, loadAgentCall } from '../../../utils/callAgent'
import { readJsonBody } from '../../../utils/roomLive'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { isUuid } from '#shared/utils/uuid'

export default defineEventHandler(async (event) => {
  requireAgent(event)
  const body = await readJsonBody(event)
  const callId = agentCallId(body.callId)
  const raw = Array.isArray(body.segments) ? body.segments.slice(0, 50) : []
  if (!raw.length) return { stored: 0 }

  const db = serviceRoleClient()
  await loadAgentCall(db, callId)
  const { data: people } = await db.from('call_participants').select('user_id').eq('call_id', callId)
  const onCall = new Set((people ?? []).map((p) => p.user_id))

  const rows = raw.flatMap((s) => {
    const seg = s as Record<string, unknown>
    const text = typeof seg.text === 'string' ? seg.text.trim().slice(0, 4000) : ''
    if (!text) return []
    const isKwami = seg.isKwami === true
    const speaker = isUuid(seg.speakerId) && onCall.has(seg.speakerId) ? seg.speakerId : null
    if (!isKwami && !speaker) return []
    return [{
      call_id: callId,
      speaker_id: isKwami ? null : speaker,
      is_kwami: isKwami,
      text,
      t_offset_ms: Math.max(0, Math.min(Number(seg.tOffsetMs) || 0, 2_147_483_000))
    }]
  })
  if (!rows.length) return { stored: 0 }
  const { error } = await db.from('call_transcript_segments').insert(rows)
  if (error) {
    console.error('[calls] transcript insert failed', error.message)
    throw createError({ statusCode: 500, statusMessage: 'call_failed' })
  }
  return { stored: rows.length }
})
