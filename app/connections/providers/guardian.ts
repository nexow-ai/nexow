// The Guardian Open Platform — free API-key news search. Service connector; the
// key is stored on connect and widgets call the content API via ctx.data.http().

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const guardian = openDataProvider({
  id: 'guardian',
  name: 'The Guardian',
  description:
    "The Guardian Open Platform — headlines and full-text article search back to 1999. Add a free developer key (non-commercial use) and query via ctx.data.http() against https://content.guardianapis.com/search?q=…&api-key=… (note the hyphen: api-key, not api_key — put it directly in the URL, ctx.data.http() attaches no stored credential). See the reference doc for section/date filters and show-fields.",
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('Guardian API key is required')
    const url =
      `https://content.guardianapis.com/search?page-size=1&api-key=${encodeURIComponent(apiKey.trim())}`
    await pingOpenHttp(url)
    return {}
  }
})
