// POST /api/widget-app/tickets/peek — what a link is for, without using it up.
//
// Holding the ticket is the only authentication. The install page brands itself with this
// and, for a link from another device, shows whose account it would sign in to before anyone
// commits to it. POST so link previewers and QR scanners that pre-fetch URLs never touch it.

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { readWidgetAppIdentity } from '~~/server/utils/widgetEmbed'
import { maskWidgetAppEmail, parseWidgetAppTicket, peekWidgetAppTicket } from '~~/server/utils/widgetAppTickets'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const body = await readBody<{ ticket?: unknown }>(event)
  const ticket = parseWidgetAppTicket(body?.ticket)
  const db = serviceRoleClient()
  const row = await peekWidgetAppTicket(db, ticket)
  if (!row) throw createError({ statusCode: 410, statusMessage: 'This link has expired or was already used' })

  const identity = await readWidgetAppIdentity(db, row.user_id, row.widget_id)
  if (!identity) throw createError({ statusCode: 404, statusMessage: 'Widget unavailable' })

  const { data } = await db.auth.admin.getUserById(row.user_id)
  return {
    widgetId: row.widget_id,
    // Not secret (it's in every public storage URL), and only a ticket holder sees it. Lets a
    // device signed in as someone else ask, instead of opening the wrong account's widget.
    ownerId: row.user_id,
    kind: row.kind,
    expiresAt: row.expires_at,
    title: identity.title,
    accent: identity.pwa?.accent ?? null,
    iconUrl: identity.pwa?.icons.any512 ?? identity.iconUrl,
    account: maskWidgetAppEmail(data?.user?.email)
  }
})
