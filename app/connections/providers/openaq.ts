// OpenAQ — free API-key air quality data. Service connector; the key is stored on
// connect (X-API-Key header upstream) and widgets call OpenAQ via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const openaq = openDataProvider({
  id: 'openaq',
  name: 'OpenAQ',
  description:
    "Open air-quality measurements worldwide (PM2.5/PM10/ozone/NO2). NOT currently usable from generated widget code: OpenAQ v3 requires the key as an X-API-Key header, but ctx.data.http()'s shared proxy only forwards Accept/Accept-Language/User-Agent and never attaches a stored credential, so authenticated calls are unreachable. Connecting only proves the key is non-empty. See the reference doc before building a widget against this venue.",
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('OpenAQ API key is required')
    // OpenAQ v3 requires an X-API-Key header — the open-HTTP proxy strips custom
    // auth headers, so we only verify the key is present at connect time.
    return {}
  }
})
