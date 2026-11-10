// POST /api/widget-app/tickets — mint a one-time sign-in link for one of your own widgets.
//
// Cookie or Bearer, so the mobile app can use this too. An aal1 session on an account with a
// second factor is refused: it hasn't finished signing in, and must not be able to mint a
// credential for another device. The session is checked with the auth server rather than from
// its JWT alone, and the ticket is tied to it, so that signing out also ends every link that
// session made. See server/utils/widgetAppTickets.ts.

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { requestLiveUserId, requestUserClaims } from '~~/server/utils/requestUser'
import { secondFactorHidesRows } from '~~/server/utils/sessionAal'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { assertSafeWidgetId, readWidgetAppIdentity } from '~~/server/utils/widgetEmbed'
import { issueWidgetAppTicket, WIDGET_APP_TICKET_KINDS, type WidgetAppTicketKind } from '~~/server/utils/widgetAppTickets'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const userId = await requestLiveUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to install this widget' })

  const body = await readBody<{ widgetId?: unknown; kind?: unknown }>(event)
  const widgetId = assertSafeWidgetId(typeof body?.widgetId === 'string' ? body.widgetId : '')
  const kind = body?.kind as WidgetAppTicketKind
  if (!WIDGET_APP_TICKET_KINDS.includes(kind)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid link kind' })
  }

  const db = serviceRoleClient()
  const claims = await requestUserClaims(event).catch(() => null)
  if (await secondFactorHidesRows(claims, db as never, userId)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Verify your authenticator app to install this widget',
      data: { stepUp: 'mfa' }
    })
  }

  // Service role, so this filter is what limits it to the caller's own widgets.
  const identity = await readWidgetAppIdentity(db, userId, widgetId)
  if (!identity) throw createError({ statusCode: 404, statusMessage: 'Widget unavailable' })

  const sessionId = (claims as { session_id?: unknown } | null)?.session_id
  if (typeof sessionId !== 'string' || !sessionId) {
    throw createError({ statusCode: 401, statusMessage: 'Sign in to install this widget' })
  }

  return issueWidgetAppTicket(db, { userId, widgetId, kind, sessionId })
})
