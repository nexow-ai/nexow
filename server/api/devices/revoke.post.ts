// End a session: one device, or every device except this one.
//
// This is the app-level half of revocation. It stamps revoked_at, and the realtime
// feed on user_devices carries that row straight to the device being revoked, which
// signs ITSELF out (app/plugins/devices.client.ts) — killing its refresh token at
// GoTrue for real. A device that is offline instead hits the refusal on its next
// heartbeat, before any of its data is hydrated.
//
// Why not revoke the token here: GoTrue has no per-session admin API. /logout takes
// scope local | others | global and is authenticated as the SESSION being ended;
// the admin routes only delete the user or reset the password (both of which log out
// EVERYTHING). So "sign out this one device" has to be modelled by the application,
// and the belt-and-braces for a device that never comes back online is the
// caller-side scope:'others' logout the client fires for `all: true`.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { isDeviceKey } from '~/devices/deviceContract'
import { readOwnedDevice, type ServiceClient } from '../../utils/deviceRows'
import { recordSecurityEvent } from '../../utils/securityRows'

interface RevokeBody {
  /** Revoke exactly this device. */
  deviceId?: unknown
  /** Revoke every device EXCEPT `keepDeviceKey` ("sign out everywhere else"). */
  all?: unknown
  keepDeviceKey?: unknown
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<RevokeBody>(event)
  const supabase = serviceRoleClient() as ServiceClient
  const nowIso = new Date().toISOString()

  if (body?.all === true) {
    // The caller names the device to KEEP by its key rather than by row id: the
    // browser always knows its own key, even on the very first call before it has
    // learned its row id.
    const keep = isDeviceKey(body.keepDeviceKey) ? body.keepDeviceKey : null
    let query = supabase
      .from('user_devices')
      .update({ revoked_at: nowIso, revoked_reason: 'others' })
      .eq('user_id', userId)
      .is('revoked_at', null)
    if (keep) query = query.neq('device_key', keep)
    const { data, error } = await query.select('id')
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not sign those devices out' })
    const revoked = data?.length ?? 0
    if (revoked) {
      await recordSecurityEvent(supabase, userId, {
        kind: 'device_revoked',
        subject: `${revoked} other device(s)`
      })
    }
    return { revoked }
  }

  const deviceId = body?.deviceId
  if (typeof deviceId !== 'string' || !deviceId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing device' })
  }
  // Ownership check: the service role bypasses RLS, so the user_id filter inside
  // readOwnedDevice IS the authorization.
  const device = await readOwnedDevice(supabase, userId, deviceId)
  if (device.revoked_at) return { revoked: 0, alreadyRevoked: true }

  const { error } = await supabase
    .from('user_devices')
    .update({ revoked_at: nowIso, revoked_reason: 'user' })
    .eq('id', device.id)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not sign that device out' })

  await recordSecurityEvent(supabase, userId, {
    kind: 'device_revoked',
    ip: device.last_ip,
    city: device.last_city,
    country: device.last_country,
    countryCode: device.last_country_code,
    subject: [device.browser, device.platform].filter(Boolean).join(' · ') || null,
    deviceId: device.id
  })

  return { revoked: 1 }
})
