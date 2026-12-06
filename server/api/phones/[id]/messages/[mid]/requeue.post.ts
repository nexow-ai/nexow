// "Send it to the device again": clear the delivery mark so the next streaming
// view injects the message once more.

import { uuidParam } from '../../../../../utils/phones/routes'
import { serviceRoleClient } from '../../../../../utils/supabaseService'
import { requireUserId } from '../../../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use phones')
  const id = uuidParam(event, 'id')
  const mid = uuidParam(event, 'mid')
  const db = serviceRoleClient()
  const { data, error } = await db
    .from('phone_messages')
    .update({ delivered_to_device_at: null, delivery_error: null })
    .eq('id', mid)
    .eq('phone_id', id)
    .eq('user_id', userId)
    .select('*')
    .maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not update the message' })
  if (!data) throw createError({ statusCode: 404, statusMessage: 'No such message' })
  setResponseHeader(event, 'cache-control', 'no-store')
  return { message: data }
})
