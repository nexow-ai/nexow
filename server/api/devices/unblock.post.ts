// Remove an entry from the account's deny list.
//
// A POST rather than a DELETE so it lands in the same rate-limited, body-capped
// guard scope as the rest of /api/devices/* (server/middleware/0.guard.ts only
// guards body-bearing POSTs).
//
// Unblocking does NOT un-revoke the devices the block ended: those sessions are
// over, and the person on that address signs in again like anyone else. Silently
// resurrecting them would be the surprising behaviour.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { invalidateIpBlocks } from '../../utils/ipBlockCache'
import type { ServiceClient } from '../../utils/deviceRows'

interface UnblockBody {
  id?: unknown
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<UnblockBody>(event)
  const id = body?.id
  if (typeof id !== 'string' || !id) {
    throw createError({ statusCode: 400, statusMessage: 'Missing block' })
  }

  const supabase = serviceRoleClient() as ServiceClient
  // The user_id filter is the authorization check — the service role bypasses RLS.
  const { data, error } = await supabase
    .from('user_ip_blocks')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
    .select('id')
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not unblock that address' })
  if (!data?.length) throw createError({ statusCode: 404, statusMessage: 'That address is not blocked' })

  // Unblocking must take effect at least as fast as blocking did — otherwise the
  // address stays locked out for the rest of the cache TTL after the row is gone.
  invalidateIpBlocks(userId)

  return { removed: data.length }
})
