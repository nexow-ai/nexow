// Everything the Devices tab renders, in one round trip: the account's devices,
// its recent login history and its blocked-IP list.
//
// All three tables are owner-readable under RLS, so a client COULD select them
// directly — this endpoint exists so the panel has one authoritative shape (the
// camelCase contract, with the row→record mapping in one place) and so the same
// read serves the live realtime patches, which carry raw rows through the same
// mapper. Realtime keeps it fresh; this is the initial load and the manual refresh.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import {
  readDevices,
  readIpBlocks,
  readLogins,
  toBlockRecord,
  toDeviceRecord,
  toLoginRecord,
  type ServiceClient
} from '../../utils/deviceRows'
import type { DevicesResponse } from '~/devices/deviceContract'

export default defineEventHandler(async (event): Promise<DevicesResponse> => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const supabase = serviceRoleClient() as ServiceClient
  const [devices, logins, blocks] = await Promise.all([
    readDevices(supabase, userId),
    readLogins(supabase, userId),
    readIpBlocks(supabase, userId)
  ])

  return {
    devices: devices.map(toDeviceRecord),
    logins: logins.map(toLoginRecord),
    blocks: blocks.map(toBlockRecord)
  }
})
