// OpenAQ — free API-key air quality data (PM2.5/PM10/ozone/NO2 from
// government and research monitors worldwide). No candle data of its own;
// widgets reach it through the venue-REST capability (ctx.data.venueGet),
// routed through the Nitro proxy at /api/connections/openaq — the key is
// attached server-side as an `X-API-Key` HEADER (OpenAQ v3 has no query-param
// alternative). This is the reason OpenAQ needed its own proxy rather than
// the generic keyless ctx.data.http() one: that shared proxy only forwards
// Accept/Accept-Language/User-Agent (see server/utils/openHttp.ts), so it
// could never attach a header-only credential.

import { venueRestProvider } from './lib/venueRest'

interface OpenaqLocationsResponse {
  results?: unknown[]
}

export const openaq = venueRestProvider({
  id: 'openaq',
  name: 'OpenAQ',
  description:
    "Open air-quality measurements worldwide (PM2.5/PM10/ozone/NO2) from government and research monitors. Add a free OpenAQ API key and read via ctx.data.venueGet({ provider: 'openaq', path: '/v3/locations', params: { coordinates: '...', radius: 10000 } }) — the key is attached server-side as the X-API-Key header the venue requires. See the reference doc for endpoints.",
  proxyRoute: 'openaq',
  ping: { path: '/v3/locations', params: { limit: 1 } },
  checkPingResponse(data) {
    const res = data as OpenaqLocationsResponse
    if (!Array.isArray(res?.results)) throw new Error('OpenAQ API key is invalid or the request was rejected')
  }
})
