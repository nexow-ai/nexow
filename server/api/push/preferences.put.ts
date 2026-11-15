import { requestUserId, requestClient } from '../../utils/requestUser'
import { PUSH_CATEGORIES, notificationPreferences } from '~/native/notificationPreferences'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const body = await readBody<{ preferences?: unknown }>(event)
  const raw = body?.preferences
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).length !== PUSH_CATEGORIES.length
    || PUSH_CATEGORIES.some(key => typeof (raw as Record<string, unknown>)[key] !== 'boolean')) {
    throw createError({ statusCode: 400, statusMessage: 'Provide a boolean for every notification category' })
  }
  const preferences = notificationPreferences(raw)
  const db = await requestClient(event)
  const { error } = await db.from('user_notification_preferences')
    .upsert({ user_id: userId, preferences, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not save notification preferences' })
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { preferences }
})
