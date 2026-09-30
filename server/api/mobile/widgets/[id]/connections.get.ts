// The connections one widget needs, credentials included, for the mobile frame.
//
// A widget on the phone runs in a WebView on /embed/w/<id> with nothing but the
// Bearer token the app put on the page request: no session cookie, so none of
// the vault or replication machinery the web's useConnections leans on. Without
// this route every keyed venue answered "Connect OANDA to use this data" on a
// phone whose web tab, signed into the same account, was happily reading OANDA.
//
// Scoped to the widget in the path: only the venues its code names are joined
// and decrypted (server/utils/mobileConnections.ts says how, and names the one
// exception). The widget is read as the caller's own — a widget id from another
// account is a 404, never a listing.
//
// Two clients on purpose. The connection docs are read AS THE CALLER, through
// RLS: the "Second factor required" policy (migration 0101) applies to a phone
// session exactly as it applies to a browser one, and an aal1 session on an
// account with a factor lists nothing here — no docs, so no secrets opened. The
// secrets themselves are service-role rows (INSERT is service-role only), read
// and decrypted server-side as /api/vault/list does. The vault step-up
// middleware guards this path alongside the vault routes.
//
// An empty read on such a session is "hidden", not "none": answering it with an
// empty list is how the frame came to say "Connect OANDA" to a connected account.
// So an aal1 session on an account with a verified factor gets a 403 carrying
// `{ stepUp: 'mfa' }` — the same shape the step-up middleware uses — and the app
// can ask for the code instead of the widget blaming the connection.
//
// Bearer only. A cookie session has the web's own listing; a route that took
// both would be a second way to hydrate the browser's vault cache.

import { createError, getRouterParam, setResponseHeader } from 'h3'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { requestClient, requestUserClaims, requestUserId } from '~~/server/utils/requestUser'
import { secondFactorHidesRows } from '~~/server/utils/sessionAal'
import { assertSafeWidgetId, readWidgetEmbed, requireBearerToken } from '~~/server/utils/widgetEmbed'
import { cloudSecretsConfigured } from '~~/server/utils/secretBox'
import { selectVaultRows } from '~~/server/utils/vaultRows'
import { joinMobileConnections, secretOpener, widgetVenueScope } from '~~/server/utils/mobileConnections'

export default defineEventHandler(async (event) => {
  const widgetId = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  requireBearerToken(event)
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to read connections' })

  if (!cloudSecretsConfigured(event)) {
    throw createError({ statusCode: 503, statusMessage: 'The secrets vault is not available on this deployment' })
  }

  const service = serviceRoleClient()
  const embed = await readWidgetEmbed(service, userId, widgetId)
  if (!embed) throw createError({ statusCode: 404, statusMessage: 'Widget not found or has no runnable version' })
  const scope = widgetVenueScope(embed.code, embed.files ?? [], embed.venues ?? [])

  const rls = await requestClient(event)
  const { data: docs, error } = await rls
    .from('user_docs')
    .select('doc_id, data')
    .eq('collection', 'connection')
    .eq('deleted', false)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the connections' })

  setResponseHeader(event, 'cache-control', 'no-store')
  if (!docs?.length) {
    const claims = await requestUserClaims(event).catch(() => null)
    if (await secondFactorHidesRows(claims, service as never, userId)) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Verify your authenticator app to read your connections',
        data: { stepUp: 'mfa' }
      })
    }
    return { connections: [], undecryptable: [] }
  }

  let rows
  try {
    rows = await selectVaultRows(service as never, userId)
  } catch {
    throw createError({ statusCode: 500, statusMessage: 'Could not read the vault' })
  }

  return joinMobileConnections(docs, rows, scope, secretOpener(event))
})
