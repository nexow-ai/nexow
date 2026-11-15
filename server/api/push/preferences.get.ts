import { requestUserId, requestClient } from '../../utils/requestUser'
import { notificationPreferences } from '~/native/notificationPreferences'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const db = await requestClient(event)
  const { data, error } = await db.from('user_notification_preferences')
    .select('preferences').eq('user_id', userId).maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Notification preferences unavailable' })
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { preferences: notificationPreferences(data?.preferences) }
})
