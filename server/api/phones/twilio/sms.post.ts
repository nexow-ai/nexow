// Twilio's inbound-SMS webhook. Unauthenticated by design (Twilio's egress) and
// outside the per-IP guard — the signature is the authentication, verified
// against the FIXED canonical URL the number was configured with, never the
// request's Host (two hostnames reach this Worker).
//
// A verified message is stored once (the MessageSid is the dedupe key) and
// delivered into the running device by the next streaming view. Twilio gets an
// empty TwiML either way: an unknown number or a duplicate is still a 200, because
// a 4xx would make Twilio retry something we will never accept.

import { phoneWebhookUrls, phonesConfig } from '../../../utils/phones/config'
import { parseTwilioForm, validateTwilioSignature } from '../../../utils/phones/twilio'
import { serviceRoleClient } from '../../../utils/supabaseService'

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>'
const MAX_BODY_CHARS = 4000

export default defineEventHandler(async (event) => {
  const twilio = phonesConfig(event)?.twilio
  if (!twilio) throw createError({ statusCode: 503, statusMessage: 'Phone numbers are not configured on this deployment' })

  const raw = (await readRawBody(event, 'utf8')) ?? ''
  const params = parseTwilioForm(raw)
  const signature = getRequestHeader(event, 'x-twilio-signature')
  const ok = await validateTwilioSignature(twilio.authToken, phoneWebhookUrls(twilio).sms, params, signature)
  if (!ok) {
    console.warn('[phones] webhook signature rejected', params.MessageSid ?? '(no sid)')
    throw createError({ statusCode: 403, statusMessage: 'Invalid signature' })
  }

  setResponseHeader(event, 'content-type', 'text/xml')
  setResponseHeader(event, 'cache-control', 'no-store')

  const sid = params.MessageSid || params.SmsSid || ''
  const to = params.To || ''
  const from = params.From || ''
  if (!sid || !to) return EMPTY_TWIML

  const db = serviceRoleClient()
  const { data: phone } = await db
    .from('phones')
    .select('id, user_id')
    .eq('phone_number', to)
    .neq('status', 'deleting')
    .maybeSingle()
  if (!phone) {
    console.warn('[phones] SMS for an unknown number', sid)
    return EMPTY_TWIML
  }

  const numMedia = Number.parseInt(params.NumMedia ?? '0', 10)
  const { error } = await db.from('phone_messages').upsert(
    {
      phone_id: phone.id,
      user_id: phone.user_id,
      direction: 'inbound',
      from_number: from || 'unknown',
      to_number: to,
      body: (params.Body ?? '').slice(0, MAX_BODY_CHARS),
      num_media: Number.isFinite(numMedia) ? numMedia : 0,
      provider_sid: sid
    },
    { onConflict: 'provider_sid', ignoreDuplicates: true }
  )
  if (error) {
    // Let Twilio retry: nothing was stored.
    console.error('[phones] message insert failed', sid, error.message)
    throw createError({ statusCode: 500, statusMessage: 'store failed' })
  }
  return EMPTY_TWIML
})
