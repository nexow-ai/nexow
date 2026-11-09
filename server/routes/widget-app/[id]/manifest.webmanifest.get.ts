import { createError, defineEventHandler, getQuery, getRouterParam, setHeader } from 'h3'
import { assertSafeWidgetId, readWidgetAppIdentity } from '~~/server/utils/widgetEmbed'
import { widgetAppManifestSignatureValid, widgetAppSignedIconPath } from '~~/server/utils/widgetApp'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { widgetAppManifest } from '~/widgets/pwa/contract'

// No session here on purpose (see widgetAppManifestUrl). The signature is checked before
// anything is read, so an unsigned request costs no database work.
export default defineEventHandler(async (event) => {
  const id = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  const query = getQuery(event)
  const userId = typeof query.u === 'string' ? query.u : ''
  const signature = typeof query.sig === 'string' ? query.sig : ''
  if (!await widgetAppManifestSignatureValid(event, userId, id, signature)) {
    throw createError({ statusCode: 403, statusMessage: 'Invalid manifest link' })
  }
  const identity = await readWidgetAppIdentity(serviceRoleClient(), userId, id)
  if (!identity) throw createError({ statusCode: 404, statusMessage: 'Widget unavailable' })
  setHeader(event, 'content-type', 'application/manifest+json')
  // Revalidated each time, so a new name or icon reaches the browser's update check.
  setHeader(event, 'cache-control', 'no-cache')
  return widgetAppManifest(id, identity.title, {
    pwa: identity.pwa,
    launch: typeof query.launch === 'string' ? query.launch : null,
    device: typeof query.d === 'string' ? query.d : null,
    consent: query.c === '1',
    // Until icons are drawn for it: the phone's icon, else the last still through icon.get.ts,
    // which redirects to Nexow's own icon when there's neither.
    fallbackIcon: identity.pwa
      ? null
      : { src: identity.iconUrl ?? widgetAppSignedIconPath(id, userId, signature) }
  })
})
