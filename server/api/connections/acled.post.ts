// The ACLED REST proxy. The caller's own key transits this route as the `key` query
// param but is never persisted server-side — same shape as guardian.post.ts.
//
// ACLED's read API also wants the account EMAIL alongside the key on some plans. That
// is deliberately NOT modelled as a second credential field: the current API accepts
// key-only auth, and a widget can pass `email` through params like any other filter if
// its account needs it, without this route having to store a second secret.

import { handleSimpleKeyedProxy, type SimpleKeyedProxyBody } from '../../utils/simpleKeyedProxy'

export default defineEventHandler(async (event) => {
  const body = await readBody<SimpleKeyedProxyBody>(event)
  return handleSimpleKeyedProxy(body, {
    label: 'ACLED',
    baseUrl: 'https://api.acleddata.com',
    // The read endpoints all live under /acled and /actor; keep the prefix list to
    // those rather than '/' so a typo fails fast instead of probing the host.
    allowedPrefixes: ['/acled', '/actor', '/country', '/region'],
    auth: { mode: 'query', key: 'key' }
  })
})
