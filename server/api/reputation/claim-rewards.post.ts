// Pay the credits a user's badges have earned — server/api/reputation/claim-rewards.
//
// Badges are computed on the client from the user's own data, which makes the
// client's view of them a DISPLAY, never a claim: anyone can call this route, but
// nobody can tell it what they earned. It recomputes the stats itself with the
// service role (the same query list the client runs — reputationQueries.ts — plus
// the replicated library count), runs the same pure engine, and pays only what it
// found. The body is ignored on purpose; there is nothing the caller could add.
//
// Paid once per (badge, tier): claim_badge_rewards (0147) owns that guarantee,
// so a replay, a second device, or two tabs racing all settle to one grant.
// Nothing here can over-pay — a stat the server cannot read floors to 0, which
// only ever means "not verified yet", and the client asks again next session.

import type { SupabaseClient } from '@supabase/supabase-js'
import { requestUserId } from '../../utils/requestUser'
import { serviceRoleClient } from '../../utils/supabaseService'
import type { Database } from '~/types/database.types'
import { badgeRewardKey, earnedBadgeRewards } from '~/utils/reputation'
import { serverReputation } from '../../utils/reputation'

type Db = SupabaseClient<Database>

export interface ClaimedBadgeReward {
  id: string
  tier: number
  credits: number
}

export interface ClaimRewardsResponse {
  /** Rewards THIS call paid (already-paid tiers are not repeated). */
  granted: ClaimedBadgeReward[]
  /** Credits added by this call. */
  total: number
  balance: number
  available: number
}

async function readBalance(db: Db, userId: string): Promise<{ balance: number; available: number }> {
  const { data } = await db.from('credit_accounts').select('balance, held').eq('user_id', userId).maybeSingle()
  const balance = Number(data?.balance ?? 0)
  const held = Number(data?.held ?? 0)
  return { balance, available: Math.max(0, balance - held) }
}

export default defineEventHandler(async (event): Promise<ClaimRewardsResponse> => {
  // Cookie (web) or Bearer (the mobile app's reputation screen): both resolve
  // to the same owner, and the server recomputes for that owner regardless.
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to claim badge rewards' })

  const db = serviceRoleClient()

  const { summary } = await serverReputation(db, userId)
  const earned = earnedBadgeRewards(summary)

  const { data: paid, error: paidError } = await db
    .from('badge_rewards')
    .select('badge_id, tier')
    .eq('user_id', userId)
  if (paidError) throw createError({ statusCode: 503, statusMessage: 'Could not read badge rewards' })
  const paidKeys = new Set((paid ?? []).map((row) => badgeRewardKey(row.badge_id, row.tier)))

  const owed = earned.filter((reward) => !paidKeys.has(badgeRewardKey(reward.id, reward.tier)))

  let granted: ClaimedBadgeReward[] = []
  if (owed.length) {
    const { data, error } = await db.rpc('claim_badge_rewards', {
      p_user_id: userId,
      p_rewards: owed.map((reward) => ({ badge: reward.id, tier: reward.tier, credits: reward.credits }))
    })
    if (error) throw createError({ statusCode: 503, statusMessage: 'Could not pay badge rewards' })
    granted = (data ?? [])
      .filter((row) => row.granted)
      .map((row) => ({ id: row.badge_id, tier: Number(row.tier), credits: Number(row.credits) }))
  }

  const { balance, available } = await readBalance(db, userId)
  return {
    granted,
    total: granted.reduce((sum, reward) => sum + reward.credits, 0),
    balance,
    available
  }
})
