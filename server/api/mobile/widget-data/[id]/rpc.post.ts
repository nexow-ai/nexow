import { mobileDataClient, mobileDataRpc, mobileDataSessionId } from '~~/server/utils/mobileWidgetData'

export default defineEventHandler(async event => {
  const id = mobileDataSessionId(event)
  const { client } = await mobileDataClient(event)
  const body = await readBody<Record<string, unknown>>(event)
  const methods: Record<string, string> = { info: 'widget_data_info', accessible: 'widget_data_accessible', write: 'widget_data_write' }
  const method = typeof body?.method === 'string' ? methods[body.method] : undefined
  if (!method || !Object.hasOwn(methods, String(body.method))) throw createError({ statusCode: 400, statusMessage: 'Invalid shared data operation' })
  if (body.method === 'write' && (!Array.isArray(body.updates) || body.updates.length > 1000 || JSON.stringify(body.updates).length > 500_000)) throw createError({ statusCode: 400, statusMessage: 'Invalid shared data updates' })
  const result = await mobileDataRpc(client, method, { p_session: id, ...(body.method === 'write' ? { p_updates: body.updates } : {}) })
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { result }
})
