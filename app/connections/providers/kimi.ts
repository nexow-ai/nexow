// Kimi — Moonshot AI's models at api.moonshot.ai (the international platform;
// OpenAI-compatible). An AI-tab key holder with a connect-time check
// (GET /v1/models); see ./lib/ai.

import { aiProvider } from './lib/ai'

export const kimi = aiProvider({
  id: 'kimi',
  name: 'Kimi',
  description: 'Moonshot AI API key for the Kimi models. Verified on add by listing the models it can reach; never exposed to widget code.'
})
