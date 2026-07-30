// Firecrawl — crawl/scrape-to-markdown API for LLM pipelines (docs.firecrawl.dev).
// Thin key holder: the API is POST + Bearer-header auth, which the open-HTTP
// proxy (GET-only, credential headers stripped) cannot carry and pingOpenHttp
// cannot send, so there is deliberately NO connect-time validate (same stance as
// Browserbase). The stored key is consumed by agent tools and server-side
// research jobs, never by ctx.data.http().

import { openDataProvider } from './lib/openData'

export const firecrawl = openDataProvider({
  id: 'firecrawl',
  name: 'Firecrawl',
  description:
    'Web crawling API that turns sites into clean markdown/JSON for LLM agents. Add your Firecrawl API key here so agent tools and research jobs can scrape on your own account — the key is not reachable from ctx.data.http().',
  requiresKey: true
})
