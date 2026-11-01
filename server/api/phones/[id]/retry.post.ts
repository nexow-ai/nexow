// Try a failed phone again: back to provisioning (keeping whatever was already
// bought or created — the steps adopt it), or clear a provider failure on a ready
// phone. Plan-gated like create: this can spend.

import { phoneHasNumber } from '~/utils/phones/phoneKind'
import { requirePhoneTier } from '../../../utils/phones/access'
import { requirePhonesConfig } from '../../../utils/phones/config'
import { loadOwnedPhone, phoneDeps, runPhoneSteps } from '../../../utils/phones/runner'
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

  if (row.status !== 'error' && row.status !== 'ready') return { phone: row }
  const back = row.status === 'error' && !row.geny_recipe_uuid
  const { data, error } = await db
    .from('phones')
    .update({
      status: back ? 'provisioning' : 'ready',
      phase: back ? (!phoneHasNumber(row) ? 'image' : row.rent_paid_until ? 'number' : 'rent') : null,
      attempts: 0,
      error: null,
      pause_reason: null,
      next_run_at: new Date().toISOString()
    })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .single()
  if (error || !data) throw createError({ statusCode: 503, statusMessage: 'Could not retry the phone' })
  const after = await runPhoneSteps(db, data, phoneDeps(db, config), '/api/phones/retry', { steps: 2, budgetMs: 20_000 })
  return { phone: after ?? data }
})
