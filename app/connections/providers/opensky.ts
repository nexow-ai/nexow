// OpenSky Network — live ADS-B flight tracking. Service connector; widgets read
// current state vectors via ctx.data.http(). Verified live: anonymous GET
// https://opensky-network.org/api/states/all?lamin=…&lomin=…&lamax=…&lomax=…
// returns real aircraft states with an x-rate-limit-remaining header counting
// down a 400-credits/day anonymous budget (10s data resolution, live-only — no
// history). Keyless on purpose: OpenSky retired Basic auth for OAuth2
// client-credentials tokens, so the venue JSON's optional "username" field can
// authenticate nothing and should be dropped rather than stored as a dead
// credential — anonymous access is the honest v1.

import { openDataProvider } from './lib/openData'

export const opensky = openDataProvider({
  id: 'opensky',
  name: 'OpenSky Network',
  description:
    'Live ADS-B flight tracking from the OpenSky Network. Keyless current state vectors via ctx.data.http() against https://opensky-network.org/api/states/all (add a lamin/lomin/lamax/lomax bounding box; anonymous access is limited to ~400 requests/day at 10s resolution — poll gently and cache).'
})
