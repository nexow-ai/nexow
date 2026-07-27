// FRED (St. Louis Fed) — free API-key open macro data. Service connector; the key
// is stored on connect and widgets reach series via ctx.data.http().

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const fred = openDataProvider({
  id: 'fred',
  name: 'FRED',
  description:
    'Federal Reserve Economic Data. Add a free FRED API key to query macro series via ctx.data.http().',
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('FRED API key is required')
    const url =
      `https://api.stlouisfed.org/fred/series?series_id=GDP&api_key=${encodeURIComponent(apiKey.trim())}&file_type=json`
    await pingOpenHttp(url)
    return {}
  }
})
