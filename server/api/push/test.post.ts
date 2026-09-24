// "Send a test notification to this device."
//
// The one honest way to verify a push setup: permission granted, subscription
// stored, VAPID keys valid, service worker showing it. Each of those can be
// individually fine while the chain is broken, and only a real round trip proves
// otherwise — so this route deliberately goes all the way out to the push
// service rather than faking a local notification.

import { requestUserId } from '../../utils/requestUser'
import { serviceRoleClient } from '../../utils/supabaseService'
import { readVapidKeys } from '../../utils/webPush'
import { readFcmCredentials } from '../../utils/fcmPush'
import { pushToSubscriptions } from '../../utils/pushSender'
import { buildPushPayload } from '~/native/pushContract'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })

  // Either transport is enough to have something to test: a deployment may
  // push to phones and not browsers, or the reverse.
  const transports = { vapid: readVapidKeys(event), fcm: readFcmCredentials(event) }
  if (!transports.vapid && !transports.fcm) {
    throw createError({ statusCode: 503, statusMessage: 'Push is not configured on this server' })
  }

  const body = await readBody<{ endpoint?: unknown }>(event)
  const supabase = serviceRoleClient()

  // Target one endpoint when the caller names it (the Device tab tests the
  // browser the user is looking at), otherwise every device they have.
  let query = supabase
    .from('user_push_subscriptions')
    .select('id, endpoint, p256dh, auth, failure_count, platform')
    .eq('user_id', userId)
  if (typeof body?.endpoint === 'string' && body.endpoint) query = query.eq('endpoint', body.endpoint)

  const { data, error } = await query.limit(20)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read your push subscriptions' })
  if (!data?.length) {
    throw createError({ statusCode: 404, statusMessage: 'This device is not subscribed to push' })
  }

  const payload = buildPushPayload({
    title: 'Nexow',
    body: 'Push notifications are working on this device.',
    topic: 'system',
    tag: 'nexow-push-test',
    url: '/'
  })!

  const summary = await pushToSubscriptions(supabase, transports, data, payload)
  // A test that reached nobody is a failed test, even though nothing threw —
  // say so rather than returning a cheerful { sent: 0 }.
  if (summary.sent === 0) {
    throw createError({
      statusCode: 502,
      statusMessage: summary.removed
        ? 'The push service has dropped this subscription — turn push off and on again'
        : 'The push service rejected the test notification'
    })
  }
  return summary
})
