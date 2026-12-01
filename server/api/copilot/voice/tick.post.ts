// POST /api/copilot/voice/tick — pay for one more minute of a Kwami voice session.
//
// The browser calls this once a minute while a platform voice session is connected
// (minute N = VOICE_PREPAID_MINUTES + 1, + 2, …). Idempotent per (session, minute), so a
// retried tick never charges twice. A 402 tells the client to hang up.

import { creditsForVoiceMinutes } from '../../../../app/codegen/credits'
import { REALTIME_MODEL } from '../../../../app/kwami/voice/realtime'
import { validateVoiceTickBody } from '../../../../app/kwami/voice/sessionRequest'
import { chargeFlatCredits } from '../../../utils/billing/credits'
import { requestUserId } from '../../../utils/requestUser'
import { serviceRoleClient } from '../../../utils/supabaseService'
import type { Json } from '../../../../app/types/database.types'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to talk to Nexow' })

  const parsed = validateVoiceTickBody(await readBody(event))
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: parsed.message })
  const { sessionId, minute } = parsed.value

  let db: ReturnType<typeof serviceRoleClient>
  try {
    db = serviceRoleClient()
  } catch (err) {
    console.error('[kwami-voice] no service-role client', err)
    throw createError({ statusCode: 503, statusMessage: 'voice_unavailable', message: 'Voice is not available right now' })
  }
  const credits = creditsForVoiceMinutes(1)
  const charge = await chargeFlatCredits(db, userId, {
    credits,
    min: credits,
    kind: 'copilot',
    model: REALTIME_MODEL,
    label: 'voice:session',
    route: 'copilot:voice',
    idempotencyKey: `kwami-voice:${userId}:${sessionId}:${minute}`,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, voiceMinutes: 1 } as unknown as Json
  })
  if (charge.insufficient) {
    throw createError({ statusCode: 402, statusMessage: 'insufficient_credits', message: 'Not enough credits to keep talking' })
  }
  return { ok: true, minute, charged: charge.charged }
})
