// Add an address or range to the account's deny list.
//
// A block is retroactive: any device currently sitting on the matching address is
// revoked in the same call, so "block this IP" ends the session it is describing
// instead of only fencing off the next one. That is what the button means when
// someone is looking at an unfamiliar login.
//
// The input is normalized through the same parser the heartbeat matches with
// (normalizeIpRule), so '203.0.113.09', '::ffff:203.0.113.9' and '203.0.113.9'
// cannot become three rows that each fail to block the address the user meant.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { findBlockingRule, normalizeIpRule, parseIpRule } from '../../utils/ipBlocks'
import { clientIp } from '../../utils/deviceGeo'
import { readDevices, toBlockRecord, type ServiceClient } from '../../utils/deviceRows'
import { invalidateIpBlocks } from '../../utils/ipBlockCache'
import { clampLabel, DEVICE_FIELD_CAPS, isDeviceKey } from '~/devices/deviceContract'

interface BlockBody {
  ip?: unknown
  note?: unknown
  /** The caller's own device key — used to refuse a block that would lock it out. */
  callerDeviceKey?: unknown
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<BlockBody>(event)
  const raw = typeof body?.ip === 'string' ? body.ip.trim() : ''
  if (!raw || raw.length > DEVICE_FIELD_CAPS.blockIp) {
    throw createError({ statusCode: 400, statusMessage: 'Enter an IP address or range' })
  }
  const rule = normalizeIpRule(raw)
  const parsed = parseIpRule(raw)
  if (!rule || !parsed) {
    throw createError({ statusCode: 400, statusMessage: 'That is not a valid IP address or CIDR range' })
  }

  // Refuse a rule that covers the address the request itself came from. Locking
  // yourself out of your own account with one click, with no way back in from the
  // affected network, is not a decision worth honouring silently.
  const callerIp = clientIp(event)
  if (findBlockingRule(callerIp, [{ ip: rule }])) {
    throw createError({
      statusCode: 400,
      statusMessage: 'That range covers the address you are connected from'
    })
  }

  const supabase = serviceRoleClient() as ServiceClient
  const note = clampLabel(body?.note, DEVICE_FIELD_CAPS.blockNote)

  const { data, error } = await supabase
    .from('user_ip_blocks')
    .upsert({ user_id: userId, ip: rule, note }, { onConflict: 'user_id,ip' })
    .select('*')
    .single()
  if (error || !data) throw createError({ statusCode: 500, statusMessage: 'Could not block that address' })

  // The request-path guard reads a cached copy — drop it so the very next request
  // from the blocked address is refused rather than waiting out the TTL.
  invalidateIpBlocks(userId)

  // Retroactive: end every session currently on the blocked address. The realtime
  // feed delivers the revocation to those devices immediately; the heartbeat
  // refuses them if they are offline right now.
  const callerKey = isDeviceKey(body?.callerDeviceKey) ? body.callerDeviceKey : null
  const devices = await readDevices(supabase, userId)
  const hit = devices.filter(
    (d) => !d.revoked_at && d.device_key !== callerKey && findBlockingRule(d.last_ip, [{ ip: rule }])
  )
  if (hit.length) {
    await supabase
      .from('user_devices')
      .update({ revoked_at: new Date().toISOString(), revoked_reason: 'ip_blocked' })
      .in('id', hit.map((d) => d.id))
  }

  return { block: toBlockRecord(data), revoked: hit.length }
})
