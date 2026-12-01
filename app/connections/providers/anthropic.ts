// Claude (Anthropic) — an AI-tab key holder like the others: the user's own Anthropic
// key, verified on add against GET /v1/models. Its models then show up in every model
// selector as their own section (private mode: browser → api.anthropic.com); see ./lib/ai.

import { aiProvider } from './lib/ai'

export const anthropic = aiProvider({
  id: 'anthropic',
  name: 'Claude',
  description: 'Your own Anthropic API key — Claude models on your own account, called straight from this browser. Verified on add; never exposed to widget code.'
})
