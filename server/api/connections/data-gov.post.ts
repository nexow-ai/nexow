// Data.gov (api.data.gov gateway) REST proxy. The key transits this route as
// the `api_key` query param but is never persisted server-side.
//
// No path prefix restriction beyond the fixed host + GET-only: api.data.gov
// is itself a gateway fronting dozens of unrelated federal APIs (College
// Scorecard, NREL, FEC, Regulations.gov, ...) under arbitrary sub-paths —
// same "HOST + METHOD is the real boundary" reasoning as massive.post.ts.
// NASA's api.nasa.gov is a DIFFERENT host and is not reachable here even
// though it accepts api.data.gov-issued keys — see server/api/connections/
// nasa.post.ts for that.

import { handleSimpleKeyedProxy, type SimpleKeyedProxyBody } from '../../utils/simpleKeyedProxy'

export default defineEventHandler(async (event) => {
  const body = await readBody<SimpleKeyedProxyBody>(event)
  return handleSimpleKeyedProxy(body, {
    label: 'Data.gov',
    baseUrl: 'https://api.data.gov',
    allowedPrefixes: ['/'],
    auth: { mode: 'query', key: 'api_key' }
  })
})
