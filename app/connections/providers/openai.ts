// OpenAI — GPT chat/reasoning models plus GPT Image and Sora, at api.openai.com.
// An AI-tab key holder with a connect-time check (GET /v1/models); see ./lib/ai.

import { aiProvider } from './lib/ai'

export const openai = aiProvider({
  id: 'openai',
  name: 'OpenAI',
  description: 'OpenAI API key (GPT, GPT Image, Sora). Verified on add by listing the models it can reach; never exposed to widget code.'
})
