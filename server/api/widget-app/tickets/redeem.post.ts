// POST /api/widget-app/tickets/redeem — use up a link and get the means to sign in.
//
// Holding the ticket is the only authentication, so everything that protects the account has
// to hold here too:
//   - single use, enforced by the claim itself
//   - it dies with the session that made it, so signing out everywhere also ends its links
//   - the owner's IP and country rules (the middleware keys on a cookie this has none of)
//   - no second factor is skipped: the session this leads to is aal1, so an account with a
//     factor reads nothing until it clears the code
//   - in the app, a link used on another device registers as a new device, and the device
//     ledger announces that, localized, on every device they have open. A hostile client can
//     skip that heartbeat, but making the link already took a live session of this account.
//
// The response is a magic-link token hash rather than a session. The page verifies it with
// its own browser client, which is what writes the session cookies on this host, and tokens
// never pass through this route. No email is sent: generateLink only creates the link.

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { readWidgetAppIdentity } from '~~/server/utils/widgetEmbed'
import {
  assertWidgetAppTicketOwnerAllowed,
  claimWidgetAppTicket,
  parseWidgetAppTicket,
  releaseWidgetAppTicket,
  widgetAppTicketSessionAlive
} from '~~/server/utils/widgetAppTickets'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const body = await readBody<{ ticket?: unknown }>(event)
  const ticket = parseWidgetAppTicket(body?.ticket)
  const db = serviceRoleClient()

  const claimed = await claimWidgetAppTicket(db, ticket)
  // One answer for "wrong", "spent" and "expired": telling them apart would tell someone
  // holding a guess that it was once real.
  if (!claimed) throw createError({ statusCode: 410, statusMessage: 'This link has expired or was already used' })

  try {
    if (!await widgetAppTicketSessionAlive(db, claimed.session_id)) {
      throw createError({ statusCode: 410, statusMessage: 'This link has expired or was already used' })
    }
    await assertWidgetAppTicketOwnerAllowed(event, db, claimed.user_id)

    const identity = await readWidgetAppIdentity(db, claimed.user_id, claimed.widget_id)
    if (!identity) throw createError({ statusCode: 404, statusMessage: 'Widget unavailable' })

    const { data: owner, error: ownerError } = await db.auth.admin.getUserById(claimed.user_id)
    if (ownerError) throw createError({ statusCode: 502, statusMessage: 'Sign-in service temporarily unavailable' })
    // An account with no email can't use a magic link. The page falls back to its sign-in form.
    const email = owner?.user?.email
    if (!email) throw createError({ statusCode: 422, statusMessage: 'Sign in to open this widget' })

    const { data: link, error: linkError } = await db.auth.admin.generateLink({ type: 'magiclink', email })
    const tokenHash = link?.properties?.hashed_token
    const type = link?.properties?.verification_type
    if (linkError || !tokenHash || !type) {
      throw createError({ statusCode: 502, statusMessage: 'Sign-in service temporarily unavailable' })
    }

    return { widgetId: claimed.widget_id, tokenHash, type }
  } catch (error) {
    await releaseWidgetAppTicket(db, claimed.id)
    throw error
  }
})
