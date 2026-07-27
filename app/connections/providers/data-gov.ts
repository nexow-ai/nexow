// Data.gov catalog — free api.data.gov key. Service connector; the key is stored
// on connect and widgets search the CKAN catalog via ctx.data.http().

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const dataGov = openDataProvider({
  id: 'data_gov',
  name: 'Data.gov',
  description:
    'US federal open-data catalog (CKAN). Add a free api.data.gov key to search datasets.',
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('api.data.gov key is required')
    const url =
      `https://catalog.data.gov/api/3/action/package_search?rows=1&api_key=${encodeURIComponent(apiKey.trim())}`
    await pingOpenHttp(url)
    return {}
  }
})
