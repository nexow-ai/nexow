// Twilio's inbound-call webhook. Phones take no calls yet: a verified call is
// rejected with TwiML (the caller hears busy). Same trust model as sms.post.ts.

import { phoneWebhookUrls, phonesConfig } from '../../../utils/phones/config'
import { parseTwilioForm, validateTwilioSignature } from '../../../utils/phones/twilio'

const REJECT_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response><Reject reason="busy"/></Response>'

export default defineEventHandler(async (event) => {
  const twilio = phonesConfig(event)?.twilio
  if (!twilio) throw createError({ statusCode: 503, statusMessage: 'Phone numbers are not configured on this deployment' })
  const raw = (await readRawBody(event, 'utf8')) ?? ''
  const params = parseTwilioForm(raw)
  const ok = await validateTwilioSignature(
    twilio.authToken,
    phoneWebhookUrls(twilio).voice,
    params,
    getRequestHeader(event, 'x-twilio-signature')
  )
  if (!ok) throw createError({ statusCode: 403, statusMessage: 'Invalid signature' })
  setResponseHeader(event, 'content-type', 'text/xml')
  setResponseHeader(event, 'cache-control', 'no-store')
  return REJECT_TWIML
})
