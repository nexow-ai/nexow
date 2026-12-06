// Try a failed phone again: back to provisioning (keeping whatever was already
// bought or created — the steps adopt it), or clear a provider failure on a ready
// phone. Plan-gated like create: this can spend.
//
// Two failures need more than a reset to ever succeed:
//   * `image_failed` — the failed image keeps its deterministic name, so the next
//     step would adopt it again: it is deleted first and duplicated afresh;
//   * a refunded first rent — the retry must be a NEW charge, not a replay of the
//     settled-then-refunded one: `rent_epoch` moves (migration 0215, best-effort).

import { clientPhone, phoneHasNumber } from '~/utils/phones/phoneKind'
import { requirePhoneTier } from '../../../utils/phones/access'
import { requirePhonesConfig } from '../../../utils/phones/config'
import { genymotionClient } from '../../../utils/phones/genymotion'
import { loadOwnedPhone, phoneDeps, runPhoneSteps } from '../../../utils/phones/runner'
import { uuidParam } from '../../../utils/phones/routes'
import { serviceRoleClient } from '../../../utils/supabaseService'
import type { PhoneRow } from '../../../utils/phones/claim'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use phones')
  const config = requirePhonesConfig(event)
  await requirePhoneTier(event, 'create')
  const id = uuidParam(event, 'id')
  const db = serviceRoleClient()
  const row = await loadOwnedPhone(db, userId, id)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'No such phone' })
  setResponseHeader(event, 'cache-control', 'no-store')

  if (row.status !== 'error' && row.status !== 'ready') return { phone: clientPhone(row) }

  const reset: Partial<PhoneRow> = { attempts: 0, error: null, pause_reason: null, next_run_at: new Date().toISOString() }
  if (row.status === 'error' && row.error === 'image_failed' && row.geny_image_uuid) {
    await genymotionClient(config.genymotion.apiToken).deleteImage(row.geny_image_uuid).catch(() => {})
    Object.assign(reset, { geny_image_uuid: null, geny_recipe_uuid: null })
  }
  const back = row.status === 'error' && (!row.geny_recipe_uuid || reset.geny_recipe_uuid === null)
  const rentAgain = back && phoneHasNumber(row) && !row.rent_paid_until && !row.twilio_number_sid
  const { data, error } = await db
    .from('phones')
    .update({
      ...reset,
      status: back ? 'provisioning' : 'ready',
      phase: back ? (!phoneHasNumber(row) ? 'image' : row.rent_paid_until ? 'number' : 'rent') : null
    })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .single()
  if (error || !data) throw createError({ statusCode: 503, statusMessage: 'Could not retry the phone' })

  let current = data as PhoneRow
  if (rentAgain) {
    const epoch = Number((row as { rent_epoch?: number | null }).rent_epoch ?? 0) + 1
    const bumped = await db.from('phones').update({ rent_epoch: epoch } as Partial<PhoneRow>).eq('id', id).eq('user_id', userId)
    if (!bumped.error) current = { ...current, rent_epoch: epoch } as PhoneRow
  }
  const after = await runPhoneSteps(db, current, phoneDeps(db, config), '/api/phones/retry', { steps: 3, budgetMs: 20_000 })
  return { phone: clientPhone(after ?? current) }
})
