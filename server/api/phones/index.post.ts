// Create a phone: validate the country and the accepted terms, check the plan and
// the caps, make sure the account can pay the first rent plus a few minutes, then
// insert the row and run the first steps inline (rent → number) so the user sees a
// number within the request on deployments where no cron runs.

import { PHONE_TERMS_VERSION } from '~/billing/phoneTiers'
import { deviceMinutesCredits, numberRentCredits } from '~/billing/phonePricing'
import { requirePhoneSlot, requirePhoneTier } from '../../utils/phones/access'
import { phoneCountry, requirePhonesConfig } from '../../utils/phones/config'
import { availableCredits, requirePhoneUser } from '../../utils/phones/routes'
import { phoneDeps, runPhoneSteps } from '../../utils/phones/runner'
import { twilioClient } from '../../utils/phones/twilio'
import { serviceRoleClient } from '../../utils/supabaseService'
import type { PhoneRow } from '../../utils/phones/claim'

interface Body {
  countryCode?: unknown
  termsVersion?: unknown
  label?: unknown
}

/** Minutes of device time the balance must cover on top of the first rent. */
const MIN_MINUTES_AT_CREATE = 10
const INLINE_BUDGET_MS = 25_000

export default defineEventHandler(async (event): Promise<{ phone: PhoneRow }> => {
  await requirePhoneUser(event)
  const config = requirePhonesConfig(event)
  const { userId, tier } = await requirePhoneTier(event, 'create')

  const body = (await readBody<Body>(event).catch(() => null)) ?? {}
  const cc = typeof body.countryCode === 'string' ? body.countryCode.trim().toUpperCase() : ''
  const country = phoneCountry(config, cc)
  if (!country) throw createError({ statusCode: 400, statusMessage: 'That country is not available', data: { error: 'country_unavailable' } })
  if (body.termsVersion !== PHONE_TERMS_VERSION) {
    throw createError({ statusCode: 400, statusMessage: 'Accept the current phone terms', data: { error: 'terms_required', termsVersion: PHONE_TERMS_VERSION } })
  }
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : null

  const db = serviceRoleClient()
  await requirePhoneSlot(db, userId, tier)

  // Enough to buy the number and run it for a few minutes — a read, not a hold.
  const twilio = twilioClient(config.twilio)
  const monthly = country.monthlyCents ?? (await twilio.monthlyPriceCents(cc, country.type).catch(() => null))
  if (!monthly) throw createError({ statusCode: 503, statusMessage: 'No number price is available for that country right now' })
  const needed = numberRentCredits(monthly) + deviceMinutesCredits(MIN_MINUTES_AT_CREATE, config.genymotion.minuteCents)
  const available = await availableCredits(db, userId)
  if (available < needed) {
    throw createError({
      statusCode: 402,
      statusMessage: 'insufficient_credits',
      data: { error: 'insufficient_credits', needed, balance: available }
    })
  }

  const { data: inserted, error } = await db
    .from('phones')
    .insert({
      user_id: userId,
      status: 'provisioning',
      phase: 'rent',
      power: 'off',
      label,
      country_code: cc,
      number_type: country.type,
      terms_version: PHONE_TERMS_VERSION,
      terms_accepted_at: new Date().toISOString()
    })
    .select('*')
    .single()
  if (error || !inserted) throw createError({ statusCode: 503, statusMessage: 'Could not create the phone' })

  setResponseHeader(event, 'cache-control', 'no-store')
  const row = await runPhoneSteps(db, inserted as PhoneRow, phoneDeps(db, config), '/api/phones', {
    steps: 2,
    budgetMs: INLINE_BUDGET_MS
  })
  return { phone: row ?? (inserted as PhoneRow) }
})
