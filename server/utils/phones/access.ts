// Who may create or power on a phone. The hard gate — the client's copy of the
// tier decides what to OFFER, this decides what gets SERVED, because a phone
// spends the platform's money at two providers. Same shape and same refusals as
// server/utils/webEmbedAccess.ts: 401 signed out, 402 `plan_required`, and for the
// caps 402 `phone_limit` / `online_limit` or 503 `no_slots`.

import type { H3Event } from 'h3'
import type { AppearanceTier } from '~/billing/entitlements'
import { phoneCaps, phoneEntitled, phoneTier, type PhoneFeature } from '~/billing/phoneTiers'
import { requestUserId } from '../requestUser'
import { readAccountTier } from '../accountTier'
import { serviceRoleClient } from '../supabaseService'
import type { PhoneDb } from './claim'

const PLAN_NAME: Record<AppearanceTier, string> = {
  free: 'Free',
  supporter: 'Lite',
  sponsor: 'Elite'
}

/** Statuses that count against the "phones kept" cap. */
export const PHONE_KEPT_STATUSES = ['provisioning', 'ready', 'starting', 'online', 'stopping', 'suspended', 'error']
/** Statuses that count against the "phones on" caps (ours and the provider's). */
export const PHONE_ONLINE_STATUSES = ['starting', 'online', 'stopping']

/**
 * Assert the caller is signed in AND entitled to `feature`. Returns their id and
 * tier so the handler doesn't re-read either.
 */
export async function requirePhoneTier(
  event: H3Event,
  feature: PhoneFeature = 'create'
): Promise<{ userId: string; tier: AppearanceTier }> {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to use phones' })
  const tier = await readAccountTier(serviceRoleClient(), userId)
  if (!phoneEntitled(tier, feature)) {
    const required = phoneTier(feature)
    throw createError({
      statusCode: 402,
      statusMessage: `Phones need the ${PLAN_NAME[required]} plan`,
      data: { error: 'plan_required', feature, requiredTier: required, tier }
    })
  }
  return { userId, tier }
}

async function countPhones(db: PhoneDb, userId: string | null, statuses: string[]): Promise<number> {
  let query = db.from('phones').select('id', { count: 'exact', head: true }).in('status', statuses)
  if (userId) query = query.eq('user_id', userId)
  const { count, error } = await query
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not count phones' })
  return count ?? 0
}

/** Refuse a creation past the account's cap (402 `phone_limit`). */
export async function requirePhoneSlot(db: PhoneDb, userId: string, tier: AppearanceTier): Promise<void> {
  const caps = phoneCaps(tier)
  const used = await countPhones(db, userId, PHONE_KEPT_STATUSES)
  if (used >= caps.maxPhones) {
    throw createError({
      statusCode: 402,
      statusMessage: `Your plan includes ${caps.maxPhones} phones`,
      data: { error: 'phone_limit', limit: caps.maxPhones, used, tier }
    })
  }
}

/**
 * Refuse a power-on past the account's online cap (402 `online_limit`) or the
 * platform's device concurrency (503 `no_slots` — the provider cap is shared by
 * everyone, so this is "busy", not "upgrade").
 */
export async function requireOnlineSlot(
  db: PhoneDb,
  userId: string,
  tier: AppearanceTier,
  globalMax: number
): Promise<void> {
  const caps = phoneCaps(tier)
  const mine = await countPhones(db, userId, PHONE_ONLINE_STATUSES)
  if (mine >= caps.maxOnline) {
    throw createError({
      statusCode: 402,
      statusMessage: `Your plan runs ${caps.maxOnline} phone at a time`,
      data: { error: 'online_limit', limit: caps.maxOnline, used: mine, tier }
    })
  }
  const all = await countPhones(db, null, PHONE_ONLINE_STATUSES)
  if (all >= globalMax) {
    throw createError({
      statusCode: 503,
      statusMessage: 'All cloud phones are busy — try again in a few minutes',
      data: { error: 'no_slots' }
    })
  }
}
