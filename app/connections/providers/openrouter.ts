// OpenRouter — one key routing to hundreds of models across labs. An AI-tab key
// holder with a connect-time check against GET /api/v1/key (its /models list is
// public, so it would accept any key); see ./lib/ai.

import { aiProvider } from './lib/ai'

export const openrouter = aiProvider({
  id: 'openrouter',
  name: 'OpenRouter',
  description: 'OpenRouter API key — one key for models from every major lab. Verified on add against the key-info endpoint; never exposed to widget code.'
})
