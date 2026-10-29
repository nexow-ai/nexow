// Gemini — Google's models through the Gemini API (AI Studio key). An AI-tab key
// holder with a connect-time check (GET /v1beta/models); see ./lib/ai.

import { aiProvider } from './lib/ai'

export const gemini = aiProvider({
  id: 'gemini',
  name: 'Gemini',
  description: 'Gemini API key from Google AI Studio (Gemini, Imagen, Veo). Verified on add by listing the models it can reach; never exposed to widget code.'
})
