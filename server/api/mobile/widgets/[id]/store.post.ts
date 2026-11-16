import { createError, getRouterParam, readBody, setResponseHeader } from 'h3'
import {
  assertSafeWidgetId,
  type WidgetStoreMethod,
  requireBearerToken,
  userIdFromBearerToken
} from '~~/server/utils/widgetEmbed'
import { requestClient } from '~~/server/utils/requestUser'
import { parseMobileWidgetWriteMutation, runMobileWidgetStoreMethod } from '~~/server/utils/mobileWidgetPersistence'

const METHODS = new Set<WidgetStoreMethod>(['list', 'get', 'put', 'delete'])

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'private, no-store')
  const widgetId = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  const token = requireBearerToken(event)
  const userId = await userIdFromBearerToken(token)
  const db = await requestClient(event)
  const body = await readBody<{ method?: unknown; key?: unknown; value?: unknown }>(event)
  const method = typeof body?.method === 'string' ? body.method : ''

  if (!METHODS.has(method as WidgetStoreMethod)) {
    throw createError({ statusCode: 400, statusMessage: 'Unknown ctx.store method' })
  }

  const mutation = method === 'put' || method === 'delete' ? parseMobileWidgetWriteMutation(body) : undefined
  const result = await runMobileWidgetStoreMethod(
    db,
    userId,
    widgetId,
    method as WidgetStoreMethod,
    body.key as string | undefined,
    body.value,
    mutation
  )
  return mutation === null ? { result: result.result } : result
})
