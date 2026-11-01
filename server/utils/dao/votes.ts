// Sponsored-vote budget: how much SOL Nexow is willing to spend on members' votes.
//
// Each sponsored vote costs the fee payer ~0.0011 SOL (fee + VoteRecord rent,
// measured on devnet). The DB already allows ONE sponsored vote per member per
// proposal; these caps bound the total spend if something still goes wrong.

import type { DaoSettings } from './settings'
import { getBalance } from './chain'
import type { Db } from './db'
import { readEventEnv } from '../runtimeEnv'
import type { H3Event } from 'h3'

/** Upper bound of what one sponsored vote may cost the fee payer (lamports). */
export const MAX_SPONSORED_VOTE_LAMPORTS = 1_800_000
/** Below this the fee payer stops sponsoring (it still needs SOL for finalize/execute). */
export const FEE_PAYER_FLOOR_LAMPORTS = 20_000_000
export const MAX_SPONSORED_VOTES_PER_USER_PER_DAY = 25

export function dailySponsorBudget(event: H3Event): number {
  const raw = Number(readEventEnv(event, 'NEXOW_DAO_SPONSOR_DAILY_LAMPORTS'))
  return Number.isFinite(raw) && raw > 0 ? raw : 2_000_000_000
}

export async function sponsorshipAvailable(event: H3Event, db: Db, settings: DaoSettings, userId: string, feePayer: string): Promise<boolean> {
  const since = new Date(Date.now() - 86_400_000).toISOString()
  const [mine, all, balance] = await Promise.all([
    db.from('dao_votes').select('id', { count: 'exact', head: true }).eq('voter_id', userId).neq('choice', 'veto').gte('created_at', since).in('status', ['sent', 'confirmed']),
    db.from('dao_votes').select('id', { count: 'exact', head: true }).neq('choice', 'veto').gte('created_at', since).in('status', ['sent', 'confirmed']),
    getBalance(settings.solana, feePayer)
  ])
  if ((mine.count ?? 0) >= MAX_SPONSORED_VOTES_PER_USER_PER_DAY) return false
  if ((all.count ?? 0) * MAX_SPONSORED_VOTE_LAMPORTS >= dailySponsorBudget(event)) return false
  return balance >= FEE_PAYER_FLOOR_LAMPORTS + MAX_SPONSORED_VOTE_LAMPORTS
}
