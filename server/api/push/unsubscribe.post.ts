// Drop this browser's push endpoint.
//
// Scoped to the caller's own rows: the endpoint is the only identifier the client
// has, and an unauthenticated delete-by-endpoint would let anyone who learns one
// silence someone else's alerts.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<{ endpoint?: unknown }>(event)
  if (typeof body?.endpoint !== 'string' || !body.endpoint) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid push endpoint' })
  }

  const supabase = serviceRoleClient()
  const { error } = await supabase
    .from('user_push_subscriptions')
    .delete()
    .eq('user_id', userId)
    .eq('endpoint', body.endpoint)

  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not remove the push subscription' })
  return { ok: true }
})
