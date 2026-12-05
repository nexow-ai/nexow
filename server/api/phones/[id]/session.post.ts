// A streaming session for the browser's web player: the instance's WebRTC
// address and a short-lived access token. Only for an ONLINE phone the caller
// owns, and only with the plan — this is the moment the device becomes usable.
// The platform API token never leaves the server; the player gets just this token.
//
// Also what the handset needs to look right and work fully: the device's real
// screen size (from the hardware profile — the frame takes its aspect from it),
// the file-upload endpoint (drag an APK or a file in), and the phone's number so
// the device's SIM can carry it.

import { clientPhone } from '~/utils/phones/phoneKind'
import { requirePhoneTier } from '../../../utils/phones/access'
import { requirePhonesConfig } from '../../../utils/phones/config'
import { genymotionClient, type GenyDisplay } from '../../../utils/phones/genymotion'
import { loadOwnedPhone } from '../../../utils/phones/runner'
import { uuidParam } from '../../../utils/phones/routes'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { requireUserId } from '../../../utils/requestUser'

// A hardware profile never changes its screen; one read per isolate is plenty.
const displayCache = new Map<string, GenyDisplay | null>()

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use phones')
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

  const profile = config.genymotion.hardwareProfileUuid
  if (!displayCache.has(profile)) displayCache.set(profile, await geny.hardwareDisplay(profile).catch(() => null))

  await db.from('phones').update({ last_seen_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId).eq('status', 'online')
  return {
    webrtcUrl: instance.webrtcUrl,
    accessToken,
    expiresAt: null as string | null,
    fileUploadUrl: instance.fileUploadUrl,
    display: displayCache.get(profile) ?? null,
    phone: clientPhone(row)
  }
})
