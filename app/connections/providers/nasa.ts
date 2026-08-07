// NASA Open APIs — free API key (DEMO_KEY ok for light use). Service connector;
// the key is stored on connect and widgets call NASA endpoints via ctx.data.http().

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const nasa = openDataProvider({
  id: 'nasa',
  name: 'NASA Open APIs',
  description:
    'NASA Open APIs — Astronomy Picture of the Day, Near Earth Object tracking, Earth imagery and more. Query via ctx.data.http() against https://api.nasa.gov/… with api_key=<key> in the URL (ctx.data.http() attaches no stored credential). The literal DEMO_KEY works for anyone with no signup, heavily rate-limited — a widget can hardcode api_key=DEMO_KEY for light use. See the reference doc for endpoints.',
  requiresKey: true,
  async validate({ apiKey }) {
    const key = apiKey?.trim()
    if (!key) throw new Error('NASA API key is required (DEMO_KEY is fine for light testing)')
    const url = `https://api.nasa.gov/planetary/apod?api_key=${encodeURIComponent(key)}`
    await pingOpenHttp(url)
    return {}
  }
})
