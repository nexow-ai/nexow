// Kwami's minute meter. The agent calls this once a minute while it is in a call; the
// person who invited it pays (the same per-minute rate as Kwami voice, label `voice:bot`),
// idempotent per {call, minute}. `stop: true` means out of credits — the agent leaves.

import { creditsForVoiceMinutes } from '../../../../app/codegen/credits'
import { REALTIME_MODEL } from '../../../../app/kwami/voice/realtime'
import { chargeFlatCredits } from '../../../utils/billing/credits'
import { requireAgent, agentCallId, loadAgentCall } from '../../../utils/callAgent'
import { readJsonBody } from '../../../utils/roomLive'
import { serviceRoleClient } from '../../../utils/supabaseService'
import type { Json } from '../../../../app/types/database.types'

/** A call is capped like a voice session. */
const MAX_MINUTE = 240

export default defineEventHandler(async (event) => {
  requireAgent(event)
  const body = await readJsonBody(event)
  const callId = agentCallId(body.callId)
  const minute = Math.floor(Number(body.minute))
  if (!Number.isFinite(minute) || minute < 0 || minute > MAX_MINUTE) throw createError({ statusCode: 400, statusMessage: 'invalid_minute' })

  const db = serviceRoleClient()
  const call = await loadAgentCall(db, callId)
  const payer = call.kwami_invited_by
  if (!payer) return { stop: true, reason: 'no_inviter' }

  const credits = creditsForVoiceMinutes(1)
  const charge = await chargeFlatCredits(db, payer, {
    credits,
    min: credits,
    kind: 'copilot',
    model: REALTIME_MODEL,
    label: 'voice:bot',
    route: 'calls:kwami',
    idempotencyKey: `kwami-call:${callId}:${minute}`,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, voiceMinutes: 1 } as unknown as Json
  })
  return charge.insufficient ? { stop: true, reason: 'insufficient_credits' } : { stop: false }
})
