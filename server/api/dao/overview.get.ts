// GET /api/dao/overview — the DAO at a glance: both treasuries (on-chain USDC + SOL,
// the bounty escrow, the off-chain credits pool), membership, the marketplace fee
// governance has set, and recent treasury activity. Public; cached briefly because
// every field costs an RPC or a count.

import { daoSettings } from '../../utils/dao/settings'
import { daoKeys, treasuryAddresses } from '../../utils/dao/build'
import { getBalance, getTokenBalance, recentSignatures } from '../../utils/dao/chain'
import { isMissingTable } from '../../utils/dao/db'
import { serviceRoleClient } from '../../utils/supabaseService'
import type { DaoOverview } from '../../../app/dao/types'

let cache: { at: number; value: DaoOverview } | null = null
const TTL_MS = 30_000

export default defineEventHandler(async (event): Promise<DaoOverview> => {
  const settings = daoSettings(event)
  if (!settings.enabled) throw createError({ statusCode: 503, statusMessage: 'dao_not_configured' })
  setResponseHeader(event, 'cache-control', 'public, max-age=30')
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value

  const db = serviceRoleClient()
  const keys = daoKeys(settings)
  const t = await treasuryAddresses(keys)

  const [pool, fee, members, active] = await Promise.all([
    db.from('dao_credit_pool').select('balance, reserved').eq('id', 1).maybeSingle(),
    db.from('dao_params').select('value').eq('key', 'dao_fee_bps').maybeSingle(),
    db.from('dao_members').select('minted_weight').is('unlinked_at', null).not('user_id', 'is', null).limit(10_000),
    db.from('dao_proposals').select('id', { count: 'exact', head: true }).in('state', ['voting', 'cooloff'])
  ])
  if (isMissingTable(pool.error) || isMissingTable(members.error)) {
    throw createError({ statusCode: 503, statusMessage: 'dao_not_migrated' })
  }

  const [treasurySol, treasuryUsdc, escrowSol, escrowUsdc, activity] = await Promise.all([
    getBalance(settings.solana, t.treasuryNative.toBase58()).catch(() => 0),
    getTokenBalance(settings.solana, t.treasuryUsdc.toBase58()).catch(() => 0n),
    getBalance(settings.solana, t.escrowNative.toBase58()).catch(() => 0),
    getTokenBalance(settings.solana, t.escrowUsdc.toBase58()).catch(() => 0n),
    recentSignatures(settings.solana, t.treasuryUsdc.toBase58(), 12).catch(() => [])
  ])

  const weights = members.data ?? []
  const value: DaoOverview = {
    treasury: { sol: treasurySol, usdcUnits: treasuryUsdc.toString() },
    escrow: { sol: escrowSol, usdcUnits: escrowUsdc.toString() },
    pool: { balance: Number(pool.data?.balance ?? 0), reserved: Number(pool.data?.reserved ?? 0) },
    members: weights.filter(m => Number(m.minted_weight) > 0).length,
    totalWeight: weights.reduce((sum, m) => sum + Number(m.minted_weight ?? 0), 0),
    feeBps: typeof fee.data?.value === 'number' ? fee.data.value : 0,
    activeProposals: active.count ?? 0,
    activity: activity.map(a => ({ signature: a.signature, blockTime: a.blockTime, ok: a.err == null }))
  }
  cache = { at: Date.now(), value }
  return value
})
