// POST /api/copilot/voice/speak — one chunk of Kwami's answer read aloud by ElevenLabs.
//
// With an ElevenLabs voice the Realtime session (session.post) is only the ears; each
// chunk the Copilot writes comes here and goes back as MP3. The ElevenLabs key never
// leaves the server.
//
// Billing is per character (creditsForElevenChars), charged BEFORE the provider is
// called (an account without credits never makes ElevenLabs generate a thing) and
// idempotent per (session, chunk). An upstream failure gives the credits back.
//
// Voice Library voices need a paid ElevenLabs plan: on a 402 the chunk is read once more
// with a premade voice (as LEX does), so a free-plan key still talks.
//
// Under /api/copilot/* → the codegen guard scope (kill switch, per-IP rate limit).

import { creditsForElevenChars } from '../../../../app/codegen/credits'
import { validateVoiceSpeakBody } from '../../../../app/kwami/voice/sessionRequest'
import { ELEVEN_DEFAULT_VOICE } from '../../../../app/kwami/voice/voicePersonas'
import { chargeFlatCredits, refundFlatCredits } from '../../../utils/billing/credits'
import { requestUserId } from '../../../utils/requestUser'
import { readEventEnv } from '../../../utils/runtimeEnv'
import { serviceRoleClient } from '../../../utils/supabaseService'
import type { Json } from '../../../../app/types/database.types'

/** Same defaults as LEX (lexdictum/server/utils/elevenlabs.ts). */
const DEFAULT_API_URL = 'https://api.elevenlabs.io'
const DEFAULT_TTS_MODEL = 'eleven_v4_turbo'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to talk to Nexow' })

  const env = (name: string) => readEventEnv(event, name) || process.env[name]
  const apiKey = env('NUXT_ELEVENLABS_API_KEY')
  if (!apiKey) throw createError({ statusCode: 503, statusMessage: 'voice_unavailable', message: 'ElevenLabs voices are not configured on this server' })

  const parsed = validateVoiceSpeakBody(await readBody(event))
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: parsed.message })
  const req = parsed.value

  let db: ReturnType<typeof serviceRoleClient>
  try {
    db = serviceRoleClient()
  } catch (err) {
    console.error('[kwami-voice] no service-role client', err)
    throw createError({ statusCode: 503, statusMessage: 'voice_unavailable', message: 'Voice is not available right now' })
  }
  const model = env('NUXT_ELEVENLABS_TTS_MODEL') || DEFAULT_TTS_MODEL
  const credits = creditsForElevenChars(req.text.length)
  const idempotencyKey = `kwami-eleven:${userId}:${req.sessionId}:${req.chunkId}`
  const charge = await chargeFlatCredits(db, userId, {
    credits,
    min: credits,
    kind: 'copilot',
    model,
    label: 'voice:speak',
    route: 'copilot:voice',
    idempotencyKey,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, characters: req.text.length } as unknown as Json
  })
  if (charge.insufficient) {
    throw createError({ statusCode: 402, statusMessage: 'insufficient_credits', message: 'Not enough credits to talk to Nexow' })
  }

  const base = env('NUXT_ELEVENLABS_API_URL') || DEFAULT_API_URL
  const speak = (voice: string) =>
    fetch(`${base}/v1/text-to-speech/${voice}/stream?output_format=mp3_44100_64`, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
      body: JSON.stringify({ text: req.text, model_id: model, ...(req.language !== 'auto' ? { language_code: req.language } : {}) })
    }).catch((err: unknown) => {
      console.error('[kwami-voice] eleven failed', err instanceof Error ? err.message : err)
      return null
    })

  let res = await speak(req.voice)
  if (res?.status === 402 && req.voice !== ELEVEN_DEFAULT_VOICE) {
    console.warn('[kwami-voice] eleven refused the voice (plan); reading with the default one')
    res = await speak(ELEVEN_DEFAULT_VOICE)
  }
  if (!res || !res.ok || !res.body) {
    if (res) console.error('[kwami-voice] eleven refused', res.status, (await res.text().catch(() => '')).slice(0, 300))
    await refundFlatCredits(db, userId, { credits: charge.charged, idempotencyKey: `${idempotencyKey}:refund`, label: 'voice:speak refund' })
    throw createError({ statusCode: 502, statusMessage: 'voice_upstream', message: 'Could not read that aloud' })
  }

  setResponseHeader(event, 'Content-Type', 'audio/mpeg')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return res.body
})
