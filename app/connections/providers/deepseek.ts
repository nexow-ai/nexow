// DeepSeek — chat and reasoning models at api.deepseek.com (OpenAI-compatible). An
// AI-tab key holder with a connect-time check (GET /models); see ./lib/ai.

import { aiProvider } from './lib/ai'

export const deepseek = aiProvider({
  id: 'deepseek',
  name: 'DeepSeek',
  description: 'DeepSeek API key for its chat and reasoning models. Verified on add by listing the models it can reach; never exposed to widget code.'
})
