// OpenAQ REST proxy. The key transits this route and is attached to the
// upstream request as an `X-API-Key` HEADER (never persisted server-side) —
// OpenAQ v3 has no query-param auth alternative, which is exactly why this
// venue needed its own proxy: the generic keyless ctx.data.http() proxy only
// forwards Accept/Accept-Language/User-Agent (server/utils/openHttp.ts) and
// could never set a custom auth header.

import { handleSimpleKeyedProxy, type SimpleKeyedProxyBody } from '../../utils/simpleKeyedProxy'

export default defineEventHandler(async (event) => {
  const body = await readBody<SimpleKeyedProxyBody>(event)
  return handleSimpleKeyedProxy(body, {
    label: 'OpenAQ',
    baseUrl: 'https://api.openaq.org',
    allowedPrefixes: ['/v3/'],
    auth: { mode: 'header', key: 'X-API-Key' }
  })
})
