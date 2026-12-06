// "Someone is watching this phone." Sent every 30 s by the streaming player; the
// idle auto-save keys off `last_seen_at`. Also advances the row when a step is due
// (metering, mostly) so a watched phone is billed on time even with no cron.

import { clientPhone } from '~/utils/phones/phoneKind'
import { requirePhonesConfig } from '../../../utils/phones/config'
import { loadOwnedPhone, phoneDeps, runPhoneStep } from '../../../utils/phones/runner'
import { uuidParam } from '../../../utils/phones/routes'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use phones')
  const config = requirePhonesConfig(event)
  const id = uuidParam(event, 'id')
  const db = serviceRoleClient()
  setResponseHeader(event, 'cache-control', 'no-store')

  // Only an ONLINE phone has a viewer to record: while it is stopping,
  // last_seen_at is the moment the stop was asked (see advance.ts).
  const { data, error } = await db
    .from('phones')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', userId)
    .eq('status', 'online')
    .select('*')
    .maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not record the heartbeat' })
  if (!data) {
    const row = await loadOwnedPhone(db, userId, id)
    if (!row) throw createError({ statusCode: 404, statusMessage: 'No such phone' })
    return { phone: clientPhone(row) }
  }

  try {
    const result = await runPhoneStep(db, data, phoneDeps(db, config), '/api/phones/heartbeat')
    return { phone: clientPhone(result.row ?? (await loadOwnedPhone(db, userId, id))) }
  } catch (err) {
    console.warn('[phones] heartbeat step failed', id, err instanceof Error ? err.message : err)
    return { phone: clientPhone(data) }
  }
})
