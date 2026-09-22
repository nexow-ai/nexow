import { getRouterParam, readBody } from 'h3'
import {
  assertPlainObject,
  assertSafeWidgetId,
  requireBearerToken,
  userIdFromBearerToken,
  writeWidgetState
} from '~~/server/utils/widgetEmbed'
import { serviceRoleClient } from '~~/server/utils/supabaseService'

export default defineEventHandler(async (event) => {
  const widgetId = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  const token = requireBearerToken(event)
  const userId = await userIdFromBearerToken(token)
  const db = serviceRoleClient()
  const body = await readBody<{ state?: unknown }>(event)
  const state = assertPlainObject(body?.state, 'Widget state must be an object')

  await writeWidgetState(db, userId, widgetId, state)
  return { ok: true }
})
