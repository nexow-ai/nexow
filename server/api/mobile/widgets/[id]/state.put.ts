import { getRouterParam, readBody, setResponseHeader } from 'h3'
import {
  assertSafeWidgetId,
  requireBearerToken,
  userIdFromBearerToken
} from '~~/server/utils/widgetEmbed'
import { requestClient } from '~~/server/utils/requestUser'
import { commitMobileWidgetState, parseMobileWidgetWriteMutation } from '~~/server/utils/mobileWidgetPersistence'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'private, no-store')
  const widgetId = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  const token = requireBearerToken(event)
  const userId = await userIdFromBearerToken(token)
  const db = await requestClient(event)
  const body = await readBody<{ state?: unknown }>(event)
  const mutation = parseMobileWidgetWriteMutation(body)
  const result = await commitMobileWidgetState(db, userId, widgetId, body?.state, mutation)
  return mutation === null ? { ok: true } : result
})
