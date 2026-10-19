// A streaming session for the browser's web player: the instance's WebRTC
// address and a short-lived access token. Only for an ONLINE phone the caller
// owns, and only with the plan — this is the moment the device becomes usable.
// The platform API token never leaves the server; the player gets just this token.

import { requirePhoneTier } from '../../../utils/phones/access'
import { requirePhonesConfig } from '../../../utils/phones/config'
import { genymotionClient } from '../../../utils/phones/genymotion'
import { loadOwnedPhone } from '../../../utils/phones/runner'
import { requirePhoneUser, uuidParam } from '../../../utils/phones/routes'
import { serviceRoleClient } from '../../../utils/supabaseService'

export default defineEventHandler(async (event) => {
  const userId = await requirePhoneUser(event)
  const config = requirePhonesConfig(event)
  await requirePhoneTier(event, 'create')
  const id = uuidParam(event, 'id')
  const db = serviceRoleClient()
  const row = await loadOwnedPhone(db, userId, id)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'No such phone' })
  setResponseHeader(event, 'cache-control', 'no-store')

  if (row.status !== 'online' || !row.geny_instance_uuid) {
    throw createError({ statusCode: 409, statusMessage: 'The phone is not online', data: { error: 'not_online', status: row.status } })
  }

  const geny = genymotionClient(config.genymotion.apiToken)
  let instance
  try {
    instance = await geny.getInstance(row.geny_instance_uuid)
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'The device provider is not answering' })
  }
  if (!instance || instance.state !== 'ONLINE' || !instance.webrtcUrl) {
    // The row is behind the device; the next step will reconcile it.
    await db.from('phones').update({ next_run_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId)
    throw createError({ statusCode: 409, statusMessage: 'The phone is not online', data: { error: 'not_online', status: instance?.state ?? 'gone' } })
  }

  let accessToken: string
  try {
    accessToken = await geny.accessToken(instance.uuid)
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'Could not open a streaming session' })
  }

  await db.from('phones').update({ last_seen_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId)
  return { webrtcUrl: instance.webrtcUrl, accessToken, expiresAt: null as string | null }
})
