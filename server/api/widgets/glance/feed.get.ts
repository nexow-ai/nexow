// GET /api/widgets/glance/feed — the account's glances, for a native home
// screen widget refreshing with the app closed. Authenticated by the glance
// token alone (X-Glance-Token), which can read this and nothing else.

import { createError, getQuery, setResponseHeader } from 'h3'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { readGlanceFeed, requireGlanceFeedToken, resolveGlanceFeedToken, hashGlanceFeedToken, parseGlanceFeedIds } from '~~/server/utils/glanceFeed'
import { refreshNativeGlances } from '~~/server/utils/nativeGlanceRefresh'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '~~/server/utils/rateLimit'

/** WidgetKit allows a few dozen refreshes a day and WorkManager one per 30
 *  minutes: anything much past that is not a widget. */
const RATE_LIMIT = 120
const RATE_WINDOW_MS = 60 * 60_000
const rateStore = new Map<string, RateLimitState>()

export default defineEventHandler(async (event) => {
  const token = requireGlanceFeedToken(event)
  const now = Date.now()
  if (rateStore.size > 5000) pruneRateLimit(rateStore, now)
  if (!hitRateLimit(rateStore, hashGlanceFeedToken(token), RATE_LIMIT, RATE_WINDOW_MS, now).allowed) {
    throw createError({ statusCode: 429, statusMessage: 'Too many glance reads' })
  }

  const db = serviceRoleClient()
  const userId = await resolveGlanceFeedToken(db, token, now)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'This glance token was revoked' })

  setResponseHeader(event, 'cache-control', 'private, no-store')
  const query=getQuery(event)
  const ids=parseGlanceFeedIds(query.ids)
  if (query.refresh === '1') {
    if (!ids) throw createError({statusCode:400,statusMessage:'Choose widget ids to refresh'})
    return refreshNativeGlances(db,userId,ids,event,now)
  }
  return readGlanceFeed(db, userId, now, ids)
})
