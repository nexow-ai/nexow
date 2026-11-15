import { createError, getRouterParam, type H3Event } from 'h3'
import { requestClient, requestUserId } from './requestUser'
import { dataRpc, type DataSessionInfo } from '~/widgets/dataCollab/contracts'

export function mobileDataSessionId(event: H3Event): string {
  const id = getRouterParam(event, 'id') ?? ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Invalid collaboration' })
  return id
}

export async function mobileDataClient(event: H3Event) {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to open shared widgets' })
  return { userId, client: await requestClient(event) }
}

export async function mobileDataRpc<T>(client: unknown, name: string, params: Record<string, unknown>): Promise<T> {
  try { return await dataRpc<T>(client, name, params) }
  catch (error) {
    const message = error instanceof Error ? error.message : ''
    const code = (error as { code?: string } | null)?.code
    const conflict = code === '40001' || message.includes('data_conflict')
    const revoked = code === '42501' || /access_revoked|not_authorized|owner_required/.test(message)
    throw createError({ statusCode: conflict ? 409 : revoked ? 403 : 503,
      statusMessage: conflict ? 'data_conflict' : revoked ? 'access_revoked' : 'Shared widget temporarily unavailable',
      data: { code: conflict ? '40001' : revoked ? '42501' : 'unavailable' } })
  }
}

export async function readMobileDataEmbed(event: H3Event, id: string) {
  const { userId, client } = await mobileDataClient(event)
  const info = await mobileDataRpc<DataSessionInfo>(client, 'widget_data_info', { p_session: id })
  return { id: 'shared-data:' + id, title: info.title, code: info.source.code, files: info.source.files,
    dataSession: { id, viewerId: userId } }
}
