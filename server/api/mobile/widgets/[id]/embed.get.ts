import { createError, getRouterParam } from 'h3'
import { assertSafeWidgetId, readWidgetEmbed, requireBearerToken, userIdFromBearerToken } from '~~/server/utils/widgetEmbed'
import { serviceRoleClient } from '~~/server/utils/supabaseService'

export default defineEventHandler(async (event) => {
  const widgetId = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  const token = requireBearerToken(event)
  const db = serviceRoleClient()
  const userId = await userIdFromBearerToken(token, db)
  const embed = await readWidgetEmbed(db, userId, widgetId)

  if (!embed) {
    throw createError({ statusCode: 404, statusMessage: 'Widget not found or has no runnable version' })
  }

  return embed
})
