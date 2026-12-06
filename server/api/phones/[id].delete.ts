// Delete a phone: release the number and destroy the device, in that order of
// teardown steps (see stepDeleting). Marks the row deleting and runs the first
// step inline; the rest follows by sync/sweep. Idempotent, and deliberately not
// plan-gated — a lapsed Sponsor must still be able to stop paying rent.

import { clientPhone } from '~/utils/phones/phoneKind'
import { requirePhonesConfig } from '../../utils/phones/config'
import { loadOwnedPhone, phoneDeps, runPhoneSteps } from '../../utils/phones/runner'
import { uuidParam } from '../../utils/phones/routes'
import { serviceRoleClient } from '../../utils/supabaseService'
import { requireUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use phones')
  const config = requirePhonesConfig(event)
  const id = uuidParam(event, 'id')
  const db = serviceRoleClient()
  const row = await loadOwnedPhone(db, userId, id)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'No such phone' })

  setResponseHeader(event, 'cache-control', 'no-store')
  if (row.status !== 'deleting') {
    const { data, error } = await db
      .from('phones')
      .update({ status: 'deleting', power: 'off', phase: null, attempts: 0, error: null, next_run_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', userId)
      .select('*')
      .single()
    if (error || !data) throw createError({ statusCode: 503, statusMessage: 'Could not delete the phone' })
    const after = await runPhoneSteps(db, data, phoneDeps(db, config), '/api/phones/delete', { steps: 3, budgetMs: 20_000 })
    return { phone: clientPhone(after) }
  }
  const after = await runPhoneSteps(db, row, phoneDeps(db, config), '/api/phones/delete', { steps: 3, budgetMs: 20_000 })
  return { phone: clientPhone(after) }
})
