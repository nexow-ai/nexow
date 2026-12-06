// The phone's inbox, newest first. A read through RLS.

import { requestClient, requireUserId } from '../../../utils/requestUser'
import { uuidParam } from '../../../utils/phones/routes'

const MAX_LIMIT = 100

export default defineEventHandler(async (event) => {
  await requireUserId(event, 'Sign in to use phones')
  const id = uuidParam(event, 'id')
  const query = getQuery(event)
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number(query.limit) || 50))
  const before = typeof query.before === 'string' && Number.isFinite(Date.parse(query.before)) ? query.before : null

  const client = await requestClient(event)
  let q = client.from('phone_messages').select('*').eq('phone_id', id).order('created_at', { ascending: false }).limit(limit)
  if (before) q = q.lt('created_at', before)
  const { data, error } = await q
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not read the inbox' })
  setResponseHeader(event, 'cache-control', 'no-store')
  return { messages: data ?? [] }
})
