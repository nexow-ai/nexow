// Native clients consume the same model contract as the web selector.
import { COPILOT_MODELS, DEFAULT_COPILOT_MODEL, COPILOT_MAX_ROUNDS, COPILOT_MAX_TOKENS } from '../../../app/copilot/copilotContract'
import { COPILOT_MAX_HISTORY_MESSAGES } from '../../../app/copilot/copilotRun'
import { requestUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  if (!await requestUserId(event)) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  setHeader(event, 'cache-control', 'private, no-store')
  return { models: COPILOT_MODELS, defaultModel: DEFAULT_COPILOT_MODEL, maxHistoryMessages: COPILOT_MAX_HISTORY_MESSAGES, maxRounds: COPILOT_MAX_ROUNDS, maxTokens: COPILOT_MAX_TOKENS }
})
