// POST /api/copilot/voice/session — start a Kwami voice session on the platform key.
//
// Kwami's ears and mouth are an OpenAI Realtime session (see app/kwami/voice/realtime.ts);
// the browser connects to it over WebRTC with a SHORT-LIVED client secret minted here,
// so the platform key never leaves the server. The secret only has to be valid long
// enough to connect (60 s) — the session itself then lasts up to an hour.
//
// Billing is by connected minute (creditsForVoiceMinutes): the first
// VOICE_PREPAID_MINUTES are charged here, the rest by /tick once a minute. The secret
// is minted BEFORE the charge — minting costs nothing until used — and is withheld when
// the charge can't be paid, so an account without credits never gets a usable key.
//
// Under /api/copilot/* → the codegen guard scope (kill switch, per-IP rate limit).

import { createHash } from 'node:crypto'
import { creditsForVoiceMinutes, VOICE_PREPAID_MINUTES } from '../../../../app/codegen/credits'
import { REALTIME_CLIENT_SECRETS_URL, REALTIME_MODEL, realtimeSessionConfig } from '../../../../app/kwami/voice/realtime'
import { validateVoiceSessionBody } from '../../../../app/kwami/voice/sessionRequest'
import { chargeFlatCredits } from '../../../utils/billing/credits'
import { requestUserId } from '../../../utils/requestUser'
import { readEventEnv } from '../../../utils/runtimeEnv'
import { serviceRoleClient } from '../../../utils/supabaseService'
import type { Json } from '../../../../app/types/database.types'

/** How long the minted secret can be used to OPEN a session. */
const SECRET_TTL_S = 60

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to talk to Nexow' })

  const apiKey = readEventEnv(event, 'NUXT_OPENAI_API_KEY') || readEventEnv(event, 'OPENAI_API_KEY') || process.env.NUXT_OPENAI_API_KEY || process.env.OPENAI_API_KEY
  if (!apiKey) throw createError({ statusCode: 503, statusMessage: 'voice_unavailable', message: 'Voice is not configured on this server' })

  const parsed = validateVoiceSessionBody(await readBody(event))
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: parsed.message })
  const req = parsed.value

  const res = await fetch(REALTIME_CLIENT_SECRETS_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      // OpenAI binds this to the secret for abuse tracing; a hash, never the raw id.
      'OpenAI-Safety-Identifier': createHash('sha256').update(`nexow:${userId}`).digest('hex')
    },
    body: JSON.stringify({
      expires_after: { anchor: 'created_at', seconds: SECRET_TTL_S },
      session: realtimeSessionConfig({
        voice: req.voice,
        speed: req.speed,
        delivery: req.delivery,
        language: req.language,
        uiLanguage: req.uiLanguage,
        mode: req.mode
      })
    })
  }).catch((err: unknown) => {
    console.error('[kwami-voice] mint failed', err instanceof Error ? err.message : err)
    return null
  })
  if (!res || !res.ok) {
    if (res) console.error('[kwami-voice] mint refused', res.status, (await res.text().catch(() => '')).slice(0, 300))
    throw createError({ statusCode: 502, statusMessage: 'voice_upstream', message: 'Could not start a voice session' })
  }
  const minted = (await res.json().catch(() => null)) as { value?: unknown, expires_at?: unknown } | null
  const value = typeof minted?.value === 'string' ? minted.value : ''
  if (!value) throw createError({ statusCode: 502, statusMessage: 'voice_upstream', message: 'Could not start a voice session' })

  let db: ReturnType<typeof serviceRoleClient>
  try {
    db = serviceRoleClient()
  } catch (err) {
    console.error('[kwami-voice] no service-role client', err)
    throw createError({ statusCode: 503, statusMessage: 'voice_unavailable', message: 'Voice is not available right now' })
  }
  const credits = creditsForVoiceMinutes(VOICE_PREPAID_MINUTES)
  const charge = await chargeFlatCredits(db, userId, {
    credits,
    min: credits,
    kind: 'copilot',
    model: REALTIME_MODEL,
    label: 'voice:session',
    route: 'copilot:voice',
    // A retried start of the same session pays once.
    idempotencyKey: `kwami-voice:${userId}:${req.sessionId}:0`,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, voiceMinutes: VOICE_PREPAID_MINUTES } as unknown as Json
  })
  if (charge.insufficient) {
    throw createError({ statusCode: 402, statusMessage: 'insufficient_credits', message: 'Not enough credits to talk to Nexow' })
  }

  setResponseHeader(event, 'Cache-Control', 'no-store')
  return {
    value,
    expiresAt: typeof minted?.expires_at === 'number' ? minted.expires_at : null,
    model: REALTIME_MODEL,
    sessionId: req.sessionId,
    prepaidMinutes: VOICE_PREPAID_MINUTES,
    creditsPerMinute: creditsForVoiceMinutes(1)
  }
})
