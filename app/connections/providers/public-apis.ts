// Public APIs directory — the community public-apis list (nexow-ai fork), filtered
// to the entries that need NO authentication and speak https. One keyless service
// venue stands in for the whole directory: widgets reach any listed API through
// ctx.data.http(), and the per-category reference docs under
// assets/connections/docs/public_apis/** name them all. Regenerate the directory
// data + docs with `bun scripts/generate-public-apis.mjs`.

import { openDataProvider } from './lib/openData'

export const publicApis = openDataProvider({
  id: 'public_apis',
  name: 'Public APIs',
  description:
    'Directory of ~700 keyless public data APIs — animals, books, geocoding, government, science, sports, transport, weather and more. Reach any of them via ctx.data.http(); the per-category docs list every API.'
})
