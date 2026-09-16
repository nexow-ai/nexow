import { createError, getRouterParam, readBody } from 'h3'
import {
  assertSafeWidgetId,
  type WidgetStoreMethod,
  requireBearerToken,
  runWidgetStoreMethod,
  userIdFromBearerToken
} from '~~/server/utils/widgetEmbed'
import { serviceRoleClient } from '~~/server/utils/supabaseService'

const METHODS = new Set<WidgetStoreMethod>(['list', 'get', 'put', 'delete'])

export default defineEventHandler(async (event) => {
  const widgetId = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  const token = requireBearerToken(event)
  const userId = await userIdFromBearerToken(token)
  const db = serviceRoleClient()
  const body = await readBody<{ method?: unknown; key?: unknown; value?: unknown }>(event)
  const method = typeof body?.method === 'string' ? body.method : ''

  if (!METHODS.has(method as WidgetStoreMethod)) {
    throw createError({ statusCode: 400, statusMessage: 'Unknown ctx.store method' })
  }

  const result = await runWidgetStoreMethod(
    db,
    userId,
    widgetId,
    method as WidgetStoreMethod,
    body.key as string | undefined,
    body.value
  )
  return { result }
})
