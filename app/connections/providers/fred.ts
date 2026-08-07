// FRED (St. Louis Fed) — free API-key open macro data (GDP, CPI, unemployment,
// rates, thousands more series). No candle data of its own; widgets reach
// series through the venue-REST capability (ctx.data.venueGet), which routes
// through the Nitro proxy at /api/connections/fred — the key is attached
// server-side as the `api_key` query param (and `file_type=json` is forced,
// since FRED defaults to XML), never typed into widget-generated code.

import { venueRestProvider } from './lib/venueRest'

interface FredSeriesResponse {
  seriess?: unknown[]
}

export const fred = venueRestProvider({
  id: 'fred',
  name: 'FRED',
  description:
    "Federal Reserve Economic Data — GDP, CPI, unemployment, rates and thousands more macro series. Add a free key from fred.stlouisfed.org and read via ctx.data.venueGet({ provider: 'fred', path: '/fred/series/observations', params: { series_id: 'GDP' } }) — the key is attached server-side. See the reference doc for series/search and series/observations.",
  proxyRoute: 'fred',
  ping: { path: '/fred/series', params: { series_id: 'GDP' } },
  checkPingResponse(data) {
    const res = data as FredSeriesResponse
    if (!Array.isArray(res?.seriess)) throw new Error('FRED API key is invalid or the request was rejected')
  }
})
