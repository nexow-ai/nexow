// Read proxy for the Google pack Fast Connectors (Docs, Slides, Tasks, Contacts,
// YouTube Studio, Analytics, Search Console): ctx.data.venueGet lands here.
//
// No credential in the body: the caller's Nexow session identifies the owner and the
// server holds their encrypted Google grant (server/utils/googleOAuth.ts). Which
// Google paths are reachable, on which host, is decided by server/utils/googleRest.ts.
// Read-only by construction: read-only scopes AND an allow-list of read routes.

import { googleFetch, requireGoogleUser } from '../../utils/googleOAuth'
import { parseGoogleRestService, resolveGoogleRead } from '../../utils/googleRest'

interface Body {
  service?: unknown
  path?: unknown
  params?: unknown
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'cache-control', 'private, no-store')
  const userId = await requireGoogleUser(event)
  const b = ((await readBody<Body>(event)) ?? {}) as Body
  const service = parseGoogleRestService(b.service)
  if (!service) throw createError({ statusCode: 400, statusMessage: 'Unknown Google service' })
  const read = resolveGoogleRead(service, b.path, b.params)
  return await googleFetch<unknown>(event, userId, service, read.url, {
    method: read.method,
    query: read.query,
    ...(read.body ? { body: read.body } : {})
  })
})
