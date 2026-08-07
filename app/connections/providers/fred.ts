// FRED (St. Louis Fed) — free API-key open macro data. Service connector; the key
// is stored on connect and widgets reach series via ctx.data.http().

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const fred = openDataProvider({
  id: 'fred',
  name: 'FRED',
  description:
    'Federal Reserve Economic Data — GDP, CPI, unemployment, rates and thousands more macro series. Add a free key from fred.stlouisfed.org and query via ctx.data.http() against https://api.stlouisfed.org/fred/series/observations?series_id=…&api_key=…&file_type=json (put the key directly in the URL — ctx.data.http() attaches no stored credential). See the reference doc for the series/search and series/observations endpoints.',
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('FRED API key is required')
    const url =
      `https://api.stlouisfed.org/fred/series?series_id=GDP&api_key=${encodeURIComponent(apiKey.trim())}&file_type=json`
    await pingOpenHttp(url)
    return {}
  }
})
