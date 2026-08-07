// The Guardian Open Platform REST proxy. The key transits this route as the
// `api-key` query param (note the hyphen) but is never persisted server-side.
//
// No path prefix restriction beyond the fixed host + GET-only: the content
// API's own content-id lookups are arbitrary paths (e.g. `/world/2026/aug/
// 07/<slug>`, echoed back in a search result's `apiUrl`), not a small fixed
// set — same "HOST + METHOD is the real boundary" reasoning as
// massive.post.ts.

import { handleSimpleKeyedProxy, type SimpleKeyedProxyBody } from '../../utils/simpleKeyedProxy'

export default defineEventHandler(async (event) => {
  const body = await readBody<SimpleKeyedProxyBody>(event)
  return handleSimpleKeyedProxy(body, {
    label: 'Guardian',
    baseUrl: 'https://content.guardianapis.com',
    allowedPrefixes: ['/'],
    auth: { mode: 'query', key: 'api-key' }
  })
})
