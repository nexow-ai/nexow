// Power a phone on or off. `power` is the user's INTENT; the step function moves
// the device toward it. Power-on is the expensive direction, so it is where every
// gate stands: plan, the account's online cap, the platform's device cap, and a
// balance pre-flight (a read, not a hold — holds expire in five minutes).

import { deviceMinutesCredits } from '~/billing/phonePricing'
import { requireOnlineSlot, requirePhoneTier } from '../../../utils/phones/access'
import { requirePhonesConfig } from '../../../utils/phones/config'
import { loadOwnedPhone, phoneDeps, runPhoneSteps } from '../../../utils/phones/runner'
import { availableCredits, requirePhoneUser, uuidParam } from '../../../utils/phones/routes'
import { serviceRoleClient } from '../../../utils/supabaseService'

/** Minutes of device time the balance must cover before a power-on. */
const MIN_MINUTES_AT_POWER_ON = 10

export default defineEventHandler(async (event) => {
  const userId = await requirePhoneUser(event)
  const config = requirePhonesConfig(event)
  const id = uuidParam(event, 'id')
  const body = (await readBody<{ power?: unknown }>(event).catch(() => null)) ?? {}
  const power = body.power === 'on' ? 'on' : body.power === 'off' ? 'off' : null
  if (!power) throw createError({ statusCode: 400, statusMessage: 'power must be "on" or "off"' })

  const db = serviceRoleClient()
  const row = await loadOwnedPhone(db, userId, id)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'No such phone' })
  setResponseHeader(event, 'cache-control', 'no-store')

  if (power === 'on') {
    const { tier } = await requirePhoneTier(event, 'create')
    if (row.status === 'suspended') {
      throw createError({ statusCode: 402, statusMessage: 'The number rent is unpaid', data: { error: 'rent_unpaid' } })
    }
    if (row.status === 'starting' || row.status === 'online') return { phone: row }
    if (row.status !== 'ready') {
      throw createError({ statusCode: 409, statusMessage: `The phone is ${row.status}`, data: { error: 'not_ready', status: row.status } })
    }
    await requireOnlineSlot(db, userId, tier, config.genymotion.maxOnline)
    const needed = deviceMinutesCredits(MIN_MINUTES_AT_POWER_ON, config.genymotion.minuteCents)
    const available = await availableCredits(db, userId)
    if (available < needed) {
      throw createError({ statusCode: 402, statusMessage: 'insufficient_credits', data: { error: 'insufficient_credits', needed, balance: available } })
    }
  }

  const { data, error } = await db
    .from('phones')
    .update({
      power,
      ...(power === 'on' ? { pause_reason: null, error: null, attempts: 0 } : {}),
      next_run_at: new Date().toISOString()
    })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .single()
  if (error || !data) throw createError({ statusCode: 503, statusMessage: 'Could not change the power state' })

  const after = await runPhoneSteps(db, data, phoneDeps(db, config), '/api/phones/power', { steps: 1, budgetMs: 20_000 })
  return { phone: after ?? data }
})
