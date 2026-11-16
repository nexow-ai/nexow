// Native clients consume the same model contract as the web selector.
import { COPILOT_MODELS, DEFAULT_COPILOT_MODEL, COPILOT_MAX_ROUNDS, COPILOT_MAX_TOKENS } from '../../../app/copilot/copilotContract'
import { COPILOT_MAX_HISTORY_MESSAGES } from '../../../app/copilot/copilotRun'
import { creditsForVoiceMinutes, VOICE_MAX_SESSION_MINUTES, VOICE_PREPAID_MINUTES } from '../../../app/codegen/credits'
import { requestUserId } from '../../utils/requestUser'
import { readEventEnv } from '../../utils/runtimeEnv'

export default defineEventHandler(async (event) => {
  if (!await requestUserId(event)) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  setHeader(event, 'cache-control', 'private, no-store')
  // Kwami's voice (/api/copilot/voice/*): what a minute costs and whether this server can
  // mint a session at all, so a client can say both BEFORE the first call — the session
  // route only answers once it has charged the first minutes.
  const voiceKey = readEventEnv(event, 'NUXT_OPENAI_API_KEY') || readEventEnv(event, 'OPENAI_API_KEY')
  return {
    models: COPILOT_MODELS,
    defaultModel: DEFAULT_COPILOT_MODEL,
    maxHistoryMessages: COPILOT_MAX_HISTORY_MESSAGES,
    maxRounds: COPILOT_MAX_ROUNDS,
    maxTokens: COPILOT_MAX_TOKENS,
    voice: {
      available: !!voiceKey,
      creditsPerMinute: creditsForVoiceMinutes(1),
      prepaidMinutes: VOICE_PREPAID_MINUTES,
      maxSessionMinutes: VOICE_MAX_SESSION_MINUTES
    }
  }
})
