// Who may HOST a live screen, and with how many people. The hard gate behind
// /api/screens/collab/*.
//
// The client's copy of the tier (app/composables/collab/useCollabAccess.ts) is a
// hint for what to offer. This is what decides what happens, because hosting
// costs real money — a Realtime connection per participant for the life of the
// session — and a client-side gate on something we pay for is a suggestion.
//
// It is also why `create_collab_session` and `add_collab_member` are granted to
// service_role only in migration 0129: if they were callable from PostgREST, a
// free account could start a session and a Supporter could seat fifteen people
// without ever passing through here. Every other collab RPC is client-callable,
// because none of them can increase what a session costs.

import type { H3Event } from 'h3'
import { serverSupabaseUser } from '#supabase/server'
import type { AppearanceTier } from '~/billing/entitlements'
import {
  collabEntitled,
  collabSeats,
  collabSessionLimit,
  collabTier,
  type CollabFeature
} from '~/billing/collabTiers'
import { authUserId } from './authUserId'
import { readAccountTier } from './accountTier'
import { serviceRoleClient } from './supabaseService'
import { appTable } from './widgetApps/deployments'

const PLAN_NAME: Record<AppearanceTier, string> = {
  free: 'Free',
  supporter: 'Lite',
  sponsor: 'Elite'
}

const FEATURE_NAME: Record<CollabFeature, string> = {
  host: 'live collaboration',
  multiSession: 'several live screens at once',
  presenter: 'presenter mode'
}

function sentenceCase(value: string): string {
  return `${value[0]?.toUpperCase() ?? ''}${value.slice(1)}`
}

/**
 * Assert the caller is signed in AND entitled to `feature`. Returns their id and
 * tier so the handler doesn't re-read either.
 */
export async function requireCollabTier(
  event: H3Event,
  feature: CollabFeature = 'host'
): Promise<{ userId: string; tier: AppearanceTier }> {
  const user = await serverSupabaseUser(event)
  if (!user) {
    throw createError({ statusCode: 401, statusMessage: `Sign in to use ${FEATURE_NAME[feature]}` })
  }
  const userId = authUserId(user)
  const tier = await readAccountTier(serviceRoleClient(), userId)
  if (!collabEntitled(tier, feature)) {
    const required = collabTier(feature)
    throw createError({
      statusCode: 402,
      statusMessage: `${sentenceCase(FEATURE_NAME[feature])} needs the ${PLAN_NAME[required]} plan`,
      data: { error: 'plan_required', feature, requiredTier: required, tier }
    })
  }
  return { userId, tier }
}

/**
 * Assert this account may run one MORE live session.
 *
 * Supporter hosts one screen at a time; the second is the Sponsor rung, so the
 * refusal names `multiSession` rather than `host` — otherwise a Supporter who is
 * already hosting would be told to buy the plan they already have.
 */
export async function requireCollabSessionSlot(
  event: H3Event,
  userId: string,
  tier: AppearanceTier
): Promise<void> {
  const db = serviceRoleClient()
  const [screens, widgets] = await Promise.all([
    db.from('screen_collab_sessions').select('id', { count: 'exact', head: true }).eq('owner_id', userId).neq('status', 'ended'),
    appTable<{ id: string }>(db, 'widget_data_sessions').select('id', { count: 'exact', head: true }).eq('owner_id', userId).eq('active', true)
  ])
  const count = (screens.count ?? 0) + (widgets.count ?? 0)
  const error = screens.error || widgets.error
  // Fail CLOSED on a ledger blip, the readAccountTier rule: we must never keep
  // granting a paid feature we can no longer confirm was paid for.
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not check your live sessions' })

  if ((count ?? 0) >= collabSessionLimit(tier)) {
    throw createError({
      statusCode: 402,
      statusMessage: `${sentenceCase(FEATURE_NAME.multiSession)} needs the ${PLAN_NAME.sponsor} plan`,
      data: { error: 'session_limit', limit: collabSessionLimit(tier), tier }
    })
  }
}

/**
 * Assert this session has room for one more collaborator on the OWNER's plan.
 *
 * Counted from the roster rather than from presence: a seat is a standing
 * invitation, not a connection. Charging by who happens to be online would mean
 * an owner could invite twenty people and simply hope they never overlap.
 */
export async function requireCollabSeat(
  event: H3Event,
  sessionId: string,
  ownerId: string,
  tier: AppearanceTier
): Promise<void> {
  const db = serviceRoleClient()
  const { count, error } = await db
    .from('screen_collab_members')
    .select('profile_id', { count: 'exact', head: true })
    .eq('session_id', sessionId)
    .neq('role', 'owner')
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not check the collaborator list' })

  const limit = collabSeats(tier)
  if ((count ?? 0) >= limit) {
    throw createError({
      statusCode: 402,
      statusMessage: `Your plan seats ${limit} collaborator${limit === 1 ? '' : 's'} on a screen`,
      data: { error: 'seat_limit', limit, tier, ownerId }
    })
  }
}
