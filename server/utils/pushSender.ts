// Fan one notification out to every browser an account has subscribed, and keep
// the subscription table honest while doing it.
//
// This is the only module server code should call to push. It owns three things
// callers keep getting wrong when they hand-roll it:
//
//   1. TOPIC FILTERING. A subscription opts in per topic, per device. A user who
//      turned off community pushes on their phone must not get one because the
//      sender forgot to filter.
//   2. REAPING. Push services answer 404/410 for endpoints the browser has
//      discarded. Those rows are deleted immediately; anything else that keeps
//      failing is retired after MAX_PUSH_FAILURES. Without this the table only
//      ever grows and every send gets slower.
//   3. NEVER THROWING. Push is a side effect of something more important (a bot
//      run, a DM insert). A push service having a bad day must not fail the
//      operation that triggered it — so the result is returned, not raised.
//
// Push is OPTIONAL: with no VAPID keys configured, pushToUser is a no-op that
// reports `skipped`. That's the state of any deployment that hasn't set the
// secrets, including most dev machines.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'
import type { Database } from '~/types/database.types'
import { buildPushPayload, type PushPayload, type PushTopic } from '~/native/pushContract'
import { notificationPreferences, type PushCategory } from '~/native/notificationPreferences'
import { readVapidKeys, sendWebPush, type VapidKeys } from './webPush'
import { readFcmCredentials, sendFcmPush, type FcmCredentials } from './fcmPush'

/** Consecutive failures before a subscription is retired. Generous: a phone that
 *  is off for a week produces timeouts, not a dead endpoint. */
export const MAX_PUSH_FAILURES = 8

/** Cap the fan-out per call. Someone signed in on 200 browsers is a bug or an
 *  attack, and either way a bot run shouldn't make 200 outbound requests. */
const MAX_SUBSCRIPTIONS_PER_SEND = 20

type ServiceClient = SupabaseClient<Database>

export interface PushSendSummary {
  /** How many endpoints accepted the message. */
  sent: number
  /** Endpoints that failed but were kept (transient). */
  failed: number
  /** Endpoints deleted because the push service said they're gone. */
  removed: number
  /** True when push isn't configured on this deployment — not a failure. */
  skipped: boolean
  reason?: 'notConfigured' | 'preferencesUnavailable' | 'disabled'
}

const EMPTY: PushSendSummary = { sent: 0, failed: 0, removed: 0, skipped: true }

interface SubscriptionRow {
  id: string
  endpoint: string
  /** Null on a native row: an FCM token carries no key material. */
  p256dh: string | null
  auth: string | null
  failure_count: number
  /** 'web' | 'ios' | 'android'. Absent on rows read before 0152 shipped. */
  platform?: string | null
}

/**
 * The credentials for each transport, read once per send.
 *
 * Either may be null — a deployment can have Web Push configured and not FCM,
 * or the reverse, and each set of rows is simply skipped without the other
 * noticing. "Push isn't set up here" is only true when BOTH are missing.
 */
interface Transports {
  vapid: VapidKeys | null
  fcm: FcmCredentials | null
}

function isNative(sub: SubscriptionRow): boolean {
  return sub.platform === 'ios' || sub.platform === 'android'
}

/** One row, over whichever transport it belongs to. */
async function send(
  transports: Transports,
  sub: SubscriptionRow,
  payload: PushPayload,
  body: string
) {
  if (isNative(sub)) {
    if (!transports.fcm) {
      return { ok: false, status: 0, expired: false, error: 'FCM not configured' }
    }
    return sendFcmPush(transports.fcm, sub, payload)
  }

  if (!transports.vapid) {
    return { ok: false, status: 0, expired: false, error: 'Web Push not configured' }
  }
  if (!sub.p256dh || !sub.auth) {
    // 0152 made these nullable for native rows; a web row without them cannot
    // be encrypted to. Retired by the failure counter rather than deleted on
    // sight — the row is malformed, which is worth noticing, not hiding.
    return { ok: false, status: 0, expired: false, error: 'Web subscription is missing its keys' }
  }
  return sendWebPush(transports.vapid, { ...sub, p256dh: sub.p256dh, auth: sub.auth }, body)
}

/**
 * Push `message` to every subscription of `userId` that opted into its topic.
 *
 * `event` is only used to read the VAPID keys; pass it when you have one. The
 * bot/agent sweeps run as Nitro tasks with no request event, hence the optional.
 */
export async function pushToUser(
  supabase: ServiceClient,
  userId: string,
  message: {
    title: unknown
    body?: unknown
    topic: PushTopic
    category?: PushCategory
    tag?: string
    url?: string
    data?: Record<string, string | number | boolean>
  },
  event?: H3Event
): Promise<PushSendSummary> {
  const transports: Transports = { vapid: readVapidKeys(event), fcm: readFcmCredentials(event) }
  if (!transports.vapid && !transports.fcm) return { ...EMPTY, reason: 'notConfigured' }

  const category = message.category ?? (message.topic === 'community' ? null : message.topic)
  if (category) {
    const { data: preferenceRow, error: preferenceError } = await supabase
      .from('user_notification_preferences').select('preferences').eq('user_id', userId).maybeSingle()
    // Fail closed for delivery preferences: an unavailable preference store must
    // not turn an explicit opt-out back on. The durable inbox is unaffected.
    if (preferenceError) return { ...EMPTY, reason: 'preferencesUnavailable' }
    if (!notificationPreferences(preferenceRow?.preferences)[category]) return { ...EMPTY, reason: 'disabled' }
  }
  const payload = buildPushPayload({ ...message, data: { ...message.data, userId } })
  if (!payload) return { sent: 0, failed: 0, removed: 0, skipped: false }

  const { data, error } = await supabase
    .from('user_push_subscriptions')
    .select('id, endpoint, p256dh, auth, failure_count, platform')
    .eq('user_id', userId)
    .contains('topics', [message.topic])
    .limit(MAX_SUBSCRIPTIONS_PER_SEND)

  if (error || !data?.length) return { sent: 0, failed: 0, removed: 0, skipped: false }

  return deliver(supabase, transports, data as SubscriptionRow[], payload)
}

/** Send to an explicit set of subscriptions (the "test this device" route). */
export async function pushToSubscriptions(
  supabase: ServiceClient,
  transports: Transports,
  subscriptions: SubscriptionRow[],
  payload: PushPayload
): Promise<PushSendSummary> {
  return deliver(supabase, transports, subscriptions, payload)
}

async function deliver(
  supabase: ServiceClient,
  transports: Transports,
  subscriptions: SubscriptionRow[],
  payload: PushPayload
): Promise<PushSendSummary> {
  const body = JSON.stringify(payload)
  const nowIso = new Date().toISOString()

  // Concurrent: these are independent HTTP calls to (often) different services,
  // and a bot run is on a clock. Neither sender ever rejects, so no settled
  // dance — and a row whose transport is not configured on this deployment is
  // reported as a plain failure rather than retired, because the endpoint is
  // fine and the deployment is what is missing.
  const results = await Promise.all(
    subscriptions.map(async (sub) => ({ sub, result: await send(transports, sub, payload, body) }))
  )

  const expired: string[] = []
  const retired: string[] = []
  const succeeded: string[] = []
  const failed: { id: string, count: number }[] = []

  for (const { sub, result } of results) {
    if (result.ok) {
      succeeded.push(sub.id)
    } else if (result.expired) {
      expired.push(sub.id)
    } else {
      const count = sub.failure_count + 1
      if (count >= MAX_PUSH_FAILURES) retired.push(sub.id)
      else failed.push({ id: sub.id, count })
    }
  }

  // Bookkeeping is best-effort: the notification has already been delivered (or
  // not), and losing a failure counter is not worth surfacing an error to a
  // caller that only wanted to alert someone.
  // PromiseLike, not Promise: a PostgREST builder is a thenable that only
  // executes when awaited — which is exactly what we want (build now, run all at
  // once) but it is not a Promise instance.
  const writes: PromiseLike<unknown>[] = []
  const dead = [...expired, ...retired]
  if (dead.length) {
    writes.push(supabase.from('user_push_subscriptions').delete().in('id', dead))
  }
  if (succeeded.length) {
    writes.push(
      supabase
        .from('user_push_subscriptions')
        .update({ last_used_at: nowIso, failure_count: 0, last_failure_at: null })
        .in('id', succeeded)
    )
  }
  for (const f of failed) {
    writes.push(
      supabase
        .from('user_push_subscriptions')
        .update({ failure_count: f.count, last_failure_at: nowIso })
        .eq('id', f.id)
    )
  }
  await Promise.all(writes).catch(() => { /* bookkeeping only */ })

  return {
    sent: succeeded.length,
    failed: failed.length,
    removed: dead.length,
    skipped: false
  }
}
