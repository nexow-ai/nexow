// Forget a device: drop its row and its login history.
//
// Distinct from revoke, which ENDS a session and keeps the record. This is for the
// laptop you sold — nothing to sign out, just a row you don't want in the list.
//
// A device that is still signed in is refused: removing its row would delete the
// revocation flag along with it, so the device would sail past its next heartbeat,
// re-register itself, and reappear in the list looking brand new. Revoke first,
// then remove — the UI enforces the same order.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { readOwnedDevice, type ServiceClient } from '../../utils/deviceRows'

interface RemoveBody {
  deviceId?: unknown
  /** The caller's own key — a device may always remove itself is NOT the rule here;
   *  this exists so the server can refuse to let a browser delete its own live row. */
  callerDeviceKey?: unknown
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<RemoveBody>(event)
  const deviceId = body?.deviceId
  if (typeof deviceId !== 'string' || !deviceId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing device' })
  }

  const supabase = serviceRoleClient() as ServiceClient
  const device = await readOwnedDevice(supabase, userId, deviceId)

  if (device.device_key === body?.callerDeviceKey) {
    throw createError({ statusCode: 400, statusMessage: 'You cannot remove the device you are using' })
  }
  if (!device.revoked_at) {
    throw createError({ statusCode: 409, statusMessage: 'Sign this device out before removing it' })
  }

  // Logins cascade with the device row (FK on delete cascade).
  const { error } = await supabase.from('user_devices').delete().eq('id', device.id)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not remove that device' })

  return { removed: 1 }
})
