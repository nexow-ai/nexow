// Power a phone on or off. `power` is the user's INTENT; the step function moves
// the device toward it. Power-on is the expensive direction, so it is where every
// gate stands: plan, the account's online cap, the platform's device cap, and a
// balance pre-flight (a read, not a hold — holds expire in five minutes).
//
// Intent can be set ahead of the device: "on" while the phone is still being
// provisioned boots it the moment it is ready, and "on" while it is SAVING queues
// a restart from the freshly saved image (see endSession in advance.ts). "off"
// cancels either, and stops (saves) a running phone.

import { deviceMinutesCredits } from '~/billing/phonePricing'
import { clientPhone } from '~/utils/phones/phoneKind'
import { requireOnlineSlot, requirePhoneTier } from '../../../utils/phones/access'
import { requirePhonesConfig } from '../../../utils/phones/config'
import { loadOwnedPhone, phoneDeps, runPhoneSteps } from '../../../utils/phones/runner'
import { availableCredits, uuidParam } from '../../../utils/phones/routes'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { requireUserId } from '../../../utils/requestUser'

/** Minutes of device time the balance must cover before a power-on. */
const MIN_MINUTES_AT_POWER_ON = 10

/** Statuses a power-on is accepted from (as intent the step acts on later). */
const ON_FROM = new Set(['ready', 'provisioning', 'stopping'])

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use phones')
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
    if (row.status === 'starting' || row.status === 'online') return { phone: clientPhone(row) }
    if (!ON_FROM.has(row.status)) {
      throw createError({ statusCode: 409, statusMessage: `The phone is ${row.status}`, data: { error: 'not_ready', status: row.status } })
    }
    // A phone that is saving already holds its slot; the restart reuses it.
    if (row.status !== 'stopping') await requireOnlineSlot(db, userId, tier, config.genymotion.maxOnline)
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
      ...(power === 'on' && row.status === 'ready' ? { pause_reason: null, error: null, attempts: 0 } : {}),
      ...(row.status === 'ready' || row.status === 'online' || row.status === 'starting' ? { next_run_at: new Date().toISOString() } : {})
    })
    .eq('id', id)
    .eq('user_id', userId)
    .neq('status', 'deleting')
    .select('*')
    .maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not change the power state' })
  if (!data) throw createError({ statusCode: 409, statusMessage: 'The phone is being deleted', data: { error: 'not_ready', status: 'deleting' } })

  // Run the first step inline only where it is the next thing to do; a queued
  // intent (provisioning / saving) is picked up by the step already under way.
  const inline = data.status === 'ready' || data.status === 'online' || data.status === 'starting'
  const after = inline ? await runPhoneSteps(db, data, phoneDeps(db, config), '/api/phones/power', { steps: 1, budgetMs: 20_000 }) : data
  return { phone: clientPhone(after ?? data) }
})
