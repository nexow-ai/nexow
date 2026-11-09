// POST /api/widgets/glance/token — mint the read-only token the native home
// screen widgets use to fetch their glances with the app closed. Signed in
// (cookie or Bearer session); the token is returned once and never stored in
// the clear. See server/utils/glanceFeed.ts.
//
// The token outlives the session (until sign-out revokes it), so the session is
// confirmed live with the auth server first: a JWT alone stays valid for up to
// an hour after it was signed out.

import { createError, readBody } from 'h3'
import { requestLiveUserId } from '~~/server/utils/requestUser'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { issueGlanceFeedToken } from '~~/server/utils/glanceFeed'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '~~/server/utils/rateLimit'

const RATE_LIMIT = 10
const RATE_WINDOW_MS = 60 * 60_000
const rateStore = new Map<string, RateLimitState>()

export default defineEventHandler(async (event) => {
  const userId = await requestLiveUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })

  const now = Date.now()
  if (rateStore.size > 5000) pruneRateLimit(rateStore, now)
  if (!hitRateLimit(rateStore, userId, RATE_LIMIT, RATE_WINDOW_MS, now).allowed) {
    throw createError({ statusCode: 429, statusMessage: 'Too many glance tokens' })
  }

  const body = await readBody<{ label?: unknown, replaces?: unknown }>(event).catch(() => null)
  const token = await issueGlanceFeedToken(serviceRoleClient(), userId, {
    label: typeof body?.label === 'string' ? body.label : null,
    replaces: typeof body?.replaces === 'string' ? body.replaces : null
  })
  return { token }
})
