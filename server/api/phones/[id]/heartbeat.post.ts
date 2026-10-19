// "Someone is watching this phone." Sent every 30 s by the streaming player; the
// idle auto-save keys off `last_seen_at`. Also advances the row when a step is due
// (metering, mostly) so a watched phone is billed on time even with no cron.

import { requirePhonesConfig } from '../../../utils/phones/config'
import { loadOwnedPhone, phoneDeps, runPhoneStep } from '../../../utils/phones/runner'
import { requirePhoneUser, uuidParam } from '../../../utils/phones/routes'
import { serviceRoleClient } from '../../../utils/supabaseService'

export default defineEventHandler(async (event) => {
  const userId = await requirePhoneUser(event)
  const config = requirePhonesConfig(event)
  const id = uuidParam(event, 'id')
  const db = serviceRoleClient()
  setResponseHeader(event, 'cache-control', 'no-store')

  const { data, error } = await db
    .from('phones')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not record the heartbeat' })
  if (!data) throw createError({ statusCode: 404, statusMessage: 'No such phone' })

  try {
    const result = await runPhoneStep(db, data, phoneDeps(db, config), '/api/phones/heartbeat')
    return { phone: result.row ?? (await loadOwnedPhone(db, userId, id)) }
  } catch (err) {
    console.warn('[phones] heartbeat step failed', id, err instanceof Error ? err.message : err)
    return { phone: data }
  }
})
