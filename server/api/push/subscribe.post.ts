// Register (or re-own) this browser's push endpoint.
//
// The row is keyed by endpoint, globally — a push subscription belongs to a
// service-worker registration, not an account, so two accounts on one browser
// share one endpoint. Whoever subscribes last owns it; see the 0089 migration
// comment for why the alternative leaks one account's alerts to another.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { DEFAULT_PUSH_TOPICS, isPushTopic, type PushTopic } from '~/native/pushContract'

interface SubscribeRequest {
  endpoint?: unknown
  keys?: { p256dh?: unknown, auth?: unknown }
  deviceKey?: unknown
  userAgent?: unknown
  topics?: unknown
}

/** Push endpoints are https URLs at the browser vendor's push service. Anything
 *  else is either a mistake or someone trying to make our server POST at a host
 *  of their choosing — this row is a fetch target, so it is validated as one. */
function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

/** base64url key material, length-bounded. p256dh is a 65-byte point (88 chars
 *  b64url), auth is 16 bytes (22 chars); allow slack rather than pinning exact
 *  lengths, and let the encrypt step reject anything genuinely malformed. */
function isKeyMaterial(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+=*$/.test(value)
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<SubscribeRequest>(event)
  if (!isPushEndpoint(body?.endpoint)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid push endpoint' })
  }
  if (!isKeyMaterial(body?.keys?.p256dh, 128) || !isKeyMaterial(body?.keys?.auth, 64)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid subscription keys' })
  }

  const topics: PushTopic[] = Array.isArray(body?.topics)
    ? [...new Set(body.topics.filter(isPushTopic))]
    : [...DEFAULT_PUSH_TOPICS]
  if (!topics.length) topics.push(...DEFAULT_PUSH_TOPICS)

  const deviceKey = typeof body?.deviceKey === 'string' && body.deviceKey.length <= 128 ? body.deviceKey : null
  const userAgent = typeof body?.userAgent === 'string' ? body.userAgent.slice(0, 512) : null

  const supabase = serviceRoleClient()
  const { error } = await supabase
    .from('user_push_subscriptions')
    .upsert(
      {
        user_id: userId,
        endpoint: body.endpoint,
        p256dh: body.keys.p256dh as string,
        auth: body.keys.auth as string,
        device_key: deviceKey,
        user_agent: userAgent,
        topics,
        // A re-subscribe is a fresh start: whatever failures the previous owner
        // of this endpoint accumulated are not this subscription's problem.
        failure_count: 0,
        last_failure_at: null
      },
      { onConflict: 'endpoint' }
    )

  if (error) {
    throw createError({ statusCode: 500, statusMessage: 'Could not save the push subscription' })
  }

  return { ok: true, topics }
})
