// OpenAQ — free API-key air quality data. Service connector; the key is stored on
// connect (X-API-Key header upstream) and widgets call OpenAQ via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const openaq = openDataProvider({
  id: 'openaq',
  name: 'OpenAQ',
  description:
    'Open air-quality measurements worldwide. Add a free OpenAQ API key to connect.',
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('OpenAQ API key is required')
    // OpenAQ v3 requires an X-API-Key header — the open-HTTP proxy strips custom
    // auth headers, so we only verify the key is present at connect time.
    return {}
  }
})
