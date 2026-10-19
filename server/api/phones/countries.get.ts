// The countries a phone can be created in, with the monthly number price — the
// hero form's first step. Configured countries only (ops clears a country once its
// Twilio regulatory bundle is approved), intersected with what Twilio sells today.

import { requirePhonesConfig } from '../../utils/phones/config'
import { phoneCountryOffers, requirePhoneUser } from '../../utils/phones/routes'
import { twilioClient } from '../../utils/phones/twilio'

export default defineEventHandler(async (event) => {
  await requirePhoneUser(event)
  const config = requirePhonesConfig(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  return phoneCountryOffers(config, twilioClient(config.twilio))
})
