// What the hero form may offer: the per-minute device price, whether numbers are
// available at all, and the countries a number can come from with its monthly
// price. Configured countries only (ops clears a country once its Twilio
// regulatory bundle is approved), intersected with what Twilio sells today. A
// deployment with the device provider but no number provider answers with
// `numbersAvailable: false` — the form then offers the Android device only.

import { requirePhonesConfig } from '../../utils/phones/config'
import { phoneCountryOffers } from '../../utils/phones/routes'
import { twilioClient } from '../../utils/phones/twilio'
import { requireUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  await requireUserId(event, 'Sign in to use phones')
  const config = requirePhonesConfig(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  return phoneCountryOffers(config, config.twilio ? twilioClient(config.twilio) : null)
})
