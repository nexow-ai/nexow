// The Guardian Open Platform — free API-key news search over the article
// archive. No candle data of its own; widgets reach the content API through
// the venue-REST capability (ctx.data.venueGet), routed through the Nitro
// proxy at /api/connections/guardian — the key is attached server-side as
// the `api-key` query param (note the hyphen — Guardian's own convention,
// not `api_key`).

import { venueRestProvider } from './lib/venueRest'

interface GuardianSearchResponse {
  response?: { status?: string }
}

export const guardian = venueRestProvider({
  id: 'guardian',
  name: 'The Guardian',
  description:
    "The Guardian Open Platform — headlines and full-text article search back to 1999. Add a free developer key (non-commercial use) from open-platform.theguardian.com and read via ctx.data.venueGet({ provider: 'guardian', path: '/search', params: { q: '...' } }) — the key is attached server-side. See the reference doc for section/date filters and show-fields.",
  proxyRoute: 'guardian',
  ping: { path: '/search', params: { 'page-size': 1 } },
  checkPingResponse(data) {
    const res = data as GuardianSearchResponse
    if (res?.response?.status !== 'ok') throw new Error('Guardian API key is invalid or the request was rejected')
  }
})
