// Create a phone: validate the choice (a number from a country, or the Android
// device alone) and the accepted terms, check the plan and the caps, make sure the
// account can pay the first rent (numbers only) plus a few minutes, then insert
// the row and run the first steps inline (rent → number, or straight to the device
// image) so the user sees progress within the request on deployments where no
// cron runs.

import { PHONE_TERMS_VERSION } from '~/billing/phoneTiers'
import { deviceMinutesCredits, numberRentCredits } from '~/billing/phonePricing'
import { requirePhoneSlot, requirePhoneTier } from '../../utils/phones/access'
import { clientPhone } from '~/utils/phones/phoneKind'
import { phoneCountry, phoneCountryCleared, phoneNumbersEnabled, requirePhonesConfig } from '../../utils/phones/config'
import { availableCredits } from '../../utils/phones/routes'
import { phoneDeps, runPhoneSteps } from '../../utils/phones/runner'
import { twilioClient } from '../../utils/phones/twilio'
import { serviceRoleClient } from '../../utils/supabaseService'
import type { PhoneRow } from '../../utils/phones/claim'
import { requireUserId } from '../../utils/requestUser'

interface Body {
  /** False for the Android device alone. Absent means a number (the original API). */
  withNumber?: unknown
  countryCode?: unknown
  /** 'local' | 'mobile' — absent: the first type configured for the country. */
  numberType?: unknown
  termsVersion?: unknown
  label?: unknown
}

/** Minutes of device time the balance must cover on top of the first rent. */
const MIN_MINUTES_AT_CREATE = 10
const INLINE_BUDGET_MS = 25_000

export default defineEventHandler(async (event) => {
  await requireUserId(event, 'Sign in to use phones')
  const config = requirePhonesConfig(event)
  const { userId, tier } = await requirePhoneTier(event, 'create')

  const body = (await readBody<Body>(event).catch(() => null)) ?? {}
  const withNumber = body.withNumber !== false
  if (withNumber && !phoneNumbersEnabled(config)) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Phone numbers are not configured on this deployment',
      data: { error: 'numbers_not_configured' }
    })
  }
  const cc = withNumber && typeof body.countryCode === 'string' ? body.countryCode.trim().toUpperCase() : ''
  const type = body.numberType === 'mobile' || body.numberType === 'local' ? body.numberType : null
  const country = withNumber ? phoneCountry(config, cc, type) : null
  if (withNumber && (!country || !phoneCountryCleared(country))) {
    throw createError({ statusCode: 400, statusMessage: 'That country is not available', data: { error: 'country_unavailable' } })
  }
  if (body.termsVersion !== PHONE_TERMS_VERSION) {
    throw createError({ statusCode: 400, statusMessage: 'Accept the current phone terms', data: { error: 'terms_required', termsVersion: PHONE_TERMS_VERSION } })
  }
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : null

  const db = serviceRoleClient()
  await requirePhoneSlot(db, userId, tier)

  // Enough to buy the number (if any) and run the device for a few minutes — a
  // read, not a hold.
  let needed = deviceMinutesCredits(MIN_MINUTES_AT_CREATE, config.genymotion.minuteCents)
  if (country && config.twilio) {
    const monthly = country.monthlyCents ?? (await twilioClient(config.twilio).monthlyPriceCents(cc, country.type).catch(() => null))
    if (!monthly) throw createError({ statusCode: 503, statusMessage: 'No number price is available for that country right now' })
    needed += numberRentCredits(monthly)
  }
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
      // A device-only phone has no rent and no number to reserve: it starts at the
      // device image. A null country IS "no number" (0182; see phoneHasNumber).
      phase: country ? 'rent' : 'image',
      power: 'off',
      label,
      country_code: country ? cc : null,
      number_type: country ? country.type : null,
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
  return { phone: clientPhone(row ?? (inserted as PhoneRow)) }
})
