// NASA Open APIs REST proxy. The key (or the shared DEMO_KEY) transits this
// route as the `api_key` query param but is never persisted server-side.

import { handleSimpleKeyedProxy, type SimpleKeyedProxyBody } from '../../utils/simpleKeyedProxy'

export default defineEventHandler(async (event) => {
  const body = await readBody<SimpleKeyedProxyBody>(event)
  return handleSimpleKeyedProxy(body, {
    label: 'NASA',
    baseUrl: 'https://api.nasa.gov',
    allowedPrefixes: ['/planetary/', '/neo/'],
    auth: { mode: 'query', key: 'api_key' }
  })
})
