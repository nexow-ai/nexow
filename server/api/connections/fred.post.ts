// FRED (St. Louis Fed) REST proxy. The key transits this route as the
// `api_key` query param but is never persisted server-side. `file_type=json`
// is force-set on every request — FRED defaults to XML otherwise, which the
// venueGet passthrough cannot usefully parse.

import { handleSimpleKeyedProxy, type SimpleKeyedProxyBody } from '../../utils/simpleKeyedProxy'

export default defineEventHandler(async (event) => {
  const body = await readBody<SimpleKeyedProxyBody>(event)
  return handleSimpleKeyedProxy(body, {
    label: 'FRED',
    baseUrl: 'https://api.stlouisfed.org',
    allowedPrefixes: ['/fred/'],
    auth: { mode: 'query', key: 'api_key' },
    forcedParams: { file_type: 'json' }
  })
})
