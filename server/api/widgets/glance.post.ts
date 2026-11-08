// POST /api/widgets/glance — store the glance a widget published with
// ctx.glance.set (or clear it with ctx.glance.clear, glance: null).
//
// Called by the widget host (useWidgetBridge) on the web with the session
// cookie and inside the mobile app's frame with its Bearer token; both resolve
// to the same owner. See server/utils/widgetGlance.ts for the rules.

import { createError, readBody } from 'h3'
import { requestUserId } from '~~/server/utils/requestUser'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { assertSafeWidgetId } from '~~/server/utils/widgetEmbed'
import { writeWidgetGlance } from '~~/server/utils/widgetGlance'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '~~/server/utils/rateLimit'

/** Per account: a widget re-rendering in a loop must not hammer the table. */
const RATE_LIMIT = 60
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to publish a glance' })

  const now = Date.now()
  if (rateStore.size > 5000) pruneRateLimit(rateStore, now)
  const rl = hitRateLimit(rateStore, userId, RATE_LIMIT, RATE_WINDOW_MS, now)
  if (!rl.allowed) throw createError({ statusCode: 429, statusMessage: 'Too many glance updates' })

  const body = await readBody<{ widgetId?: unknown, glance?: unknown }>(event)
  const widgetId = assertSafeWidgetId(typeof body?.widgetId === 'string' ? body.widgetId : '')
  if (body?.glance === undefined) throw createError({ statusCode: 400, statusMessage: 'Missing glance' })

  const result = await writeWidgetGlance(serviceRoleClient(), userId, widgetId, body.glance, now)
  return { ok: true, changed: result.changed, glance: result.glance }
})
