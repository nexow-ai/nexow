// Tavily — AI-native web search API (docs.tavily.com). Thin key holder: the API
// is POST-only with Bearer-header auth, so the open-HTTP proxy (GET-only,
// credential headers stripped) cannot reach it at all and pingOpenHttp cannot
// ping it, meaning there is deliberately NO connect-time validate (same stance
// as Browserbase). The stored key is consumed by agent tools and copilots for
// grounded research, never by ctx.data.http().

import { openDataProvider } from './lib/openData'

export const tavily = openDataProvider({
  id: 'tavily',
  name: 'Tavily',
  description:
    'AI-native web search API built for agents — ranked results, snippets, and research answers. Add your Tavily API key here so agent tools and copilots can search on your account — the key is not reachable from ctx.data.http().',
  requiresKey: true
})
