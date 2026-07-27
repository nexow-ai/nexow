// The Guardian Open Platform — free API-key news search. Service connector; the
// key is stored on connect and widgets call the content API via ctx.data.http().

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const guardian = openDataProvider({
  id: 'guardian',
  name: 'The Guardian',
  description:
    'The Guardian Open Platform for headlines and article search. Add a free developer key.',
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('Guardian API key is required')
    const url =
      `https://content.guardianapis.com/search?page-size=1&api-key=${encodeURIComponent(apiKey.trim())}`
    await pingOpenHttp(url)
    return {}
  }
})
