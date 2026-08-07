// Apify — actor platform for web scraping and automation (docs.apify.com/api/v2).
// Key holder for agent tools, with a real connect-time validate: the Apify API
// accepts the token as a ?token= query param, so GET /v2/users/me pings cleanly
// through the open-HTTP proxy. Verified live: a bad token gets 401 JSON
// ({"error":{"type":"user-or-token-not-found"}}), which pingOpenHttp turns into
// a thrown error; a good token returns the account profile with 200.

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const apify = openDataProvider({
  id: 'apify',
  name: 'Apify',
  description:
    'Actor platform for web scraping and automation — run store actors or your own crawlers via API. Add your Apify API token here so agent tools and scheduled scrapes can run on your account — the token is not reachable from ctx.data.http().',
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('Apify API token is required')
    const url =
      `https://api.apify.com/v2/users/me?token=${encodeURIComponent(apiKey.trim())}`
    await pingOpenHttp(url)
    return {}
  }
})
