// Wikipedia / Wikimedia REST — keyless knowledge API. Service connector; widgets
// call page summaries etc. via ctx.data.http().

import { openDataProvider } from './lib/openData'

export const wikipedia = openDataProvider({
  id: 'wikipedia',
  name: 'Wikipedia',
  description:
    'Wikimedia REST API for Wikipedia lookups. Keyless via ctx.data.http() against https://en.wikipedia.org/api/rest_v1/page/summary/<Title> (underscores for spaces; 404 = not found), full-text search at https://en.wikipedia.org/w/rest.php/v1/search/page?q=…, and "on this day" at /api/rest_v1/feed/onthisday/all/<MM>/<DD>. Any language subdomain works; wrap thumbnails with ctx.image().'
})
