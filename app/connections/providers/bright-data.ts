// Bright Data — web data platform: proxies, unlocker, scraping browser, datasets
// (docs.brightdata.com). Thin key holder: every API surface authenticates with a
// Bearer header, which the open-HTTP proxy strips and pingOpenHttp cannot send,
// so there is deliberately NO connect-time validate (same stance as Browserbase).
// The stored token is consumed by agent tools and collection jobs, never by
// ctx.data.http().

import { openDataProvider } from './lib/openData'

export const brightData = openDataProvider({
  id: 'bright_data',
  name: 'Bright Data',
  description:
    'Web data platform (proxies, unlocker, scraping browser, datasets) for hard-to-reach sites and large-scale collection. Add your Bright Data API token here so agent tools can collect on your account — the token is not reachable from ctx.data.http().',
  requiresKey: true
})
