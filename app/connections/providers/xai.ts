// Grok — xAI's models at api.x.ai (OpenAI-compatible). Venue id `xai`, not `grok`,
// because the key belongs to the xAI account; not to be confused with the `twitter`
// venue (X, the social network). An AI-tab key holder with a connect-time check
// (GET /v1/models); see ./lib/ai.

import { aiProvider } from './lib/ai'

export const xai = aiProvider({
  id: 'xai',
  name: 'Grok',
  description: 'xAI API key for Grok chat, reasoning and image models. Verified on add by listing the models it can reach; never exposed to widget code.'
})
