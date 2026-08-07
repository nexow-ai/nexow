// Data.gov — the free api.data.gov key. No candle data of its own; ONE key
// authenticates dozens of federal APIs hosted behind the same gateway
// (College Scorecard, NREL, FEC, Regulations.gov, and more — NASA's
// api.nasa.gov is a separate host and NOT reachable through this proxy; use
// the NASA connector for that). Widgets reach member APIs through the
// venue-REST capability (ctx.data.venueGet), routed through the Nitro proxy
// at /api/connections/data-gov — the key is attached server-side as the
// `api_key` query param.
//
// WHY THE PING TARGETS COLLEGE SCORECARD. api.data.gov's old CKAN catalog
// search API (catalog.data.gov/api/3/action/*) is gone — every path now
// answers 404 regardless of key, so pinging it could never prove the key
// works. College Scorecard is a stable, public, api.data.gov-fronted read,
// so a bad key still earns a real 403 `API_KEY_INVALID` there.

import { venueRestProvider } from './lib/venueRest'

interface CollegeScorecardResponse {
  results?: unknown[]
}

export const dataGov = venueRestProvider({
  id: 'data_gov',
  name: 'Data.gov',
  description:
    "US federal open data through the api.data.gov gateway. One free key (or DEMO_KEY) authenticates the federal APIs behind it — College Scorecard, NREL, FEC, Regulations.gov and more. Read via ctx.data.venueGet({ provider: 'data_gov', path: '/ed/collegescorecard/v1/schools', params: {...} }) — the key is attached server-side. (data.gov retired its CKAN catalog search API, so dataset discovery is browse-only at catalog.data.gov; point widgets at a specific member API instead.)",
  proxyRoute: 'data-gov',
  ping: { path: '/ed/collegescorecard/v1/schools', params: { per_page: 1, fields: 'id' } },
  checkPingResponse(data) {
    const res = data as CollegeScorecardResponse
    if (!Array.isArray(res?.results)) throw new Error('api.data.gov key is invalid or the request was rejected')
  }
})
