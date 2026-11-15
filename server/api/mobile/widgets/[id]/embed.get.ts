import { createError, getRouterParam, getQuery } from 'h3'
import { requestClient } from '~~/server/utils/requestUser'
import { dataRpc, type DataSession } from '~/widgets/dataCollab/contracts'
import { readMobileDataEmbed } from '~~/server/utils/mobileWidgetData'
import { assertSafeWidgetId, readWidgetEmbed, requireBearerToken, userIdFromBearerToken } from '~~/server/utils/widgetEmbed'
import { serviceRoleClient } from '~~/server/utils/supabaseService'

export default defineEventHandler(async (event) => {
  const widgetId = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  const token = requireBearerToken(event)
  const userId = await userIdFromBearerToken(token)
  const db = serviceRoleClient()
  const embed = await readWidgetEmbed(db, userId, widgetId)

  if (!embed) {
    throw createError({ statusCode: 404, statusMessage: 'Widget not found or has no runnable version' })
  }

  if (getQuery(event).collaboration === '1') {
    const sessions = await dataRpc<DataSession[]>(await requestClient(event), 'widget_data_sessions_list')
    const shared = sessions.find(session => session.status === 'owner' && session.widgetId === widgetId)
    if (shared) return { ...embed, ...await readMobileDataEmbed(event, shared.id) }
  }
  return embed
})
