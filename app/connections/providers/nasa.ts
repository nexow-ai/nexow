// NASA Open APIs — free API key (DEMO_KEY ok for light use). Service connector;
// the key is stored on connect and widgets call NASA endpoints via ctx.data.http().

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const nasa = openDataProvider({
  id: 'nasa',
  name: 'NASA Open APIs',
  description:
    'NASA Open APIs (APOD, NEO, Earth imagery, …). Add a free key (DEMO_KEY works for light testing).',
  requiresKey: true,
  async validate({ apiKey }) {
    const key = apiKey?.trim()
    if (!key) throw new Error('NASA API key is required (DEMO_KEY is fine for light testing)')
    const url = `https://api.nasa.gov/planetary/apod?api_key=${encodeURIComponent(key)}`
    await pingOpenHttp(url)
    return {}
  }
})
