// GET /api/dao/config — which on-chain DAO this deployment governs. Public: every
// address here is public on chain anyway, and the client needs them to show
// explorer links and to know whether the DAO is live at all.

import { PublicKey } from '@solana/web3.js'
import { daoSettings } from '../../utils/dao/settings'
import { daoKeys, treasuryAddresses } from '../../utils/dao/build'
import { decodeGovernance, getAccount } from '../../utils/dao/chain'
import { Governance } from '../../utils/dao/sdk'
import { feePayerKey } from '../../utils/dao/keys'
import { isMissingTable } from '../../utils/dao/db'
import { serviceRoleClient } from '../../utils/supabaseService'
import { DAO_PROPOSE_MIN_WEIGHT } from '../../../app/dao/weight'
import type { DaoConfig } from '../../../app/dao/types'

let timingCache: { key: string; at: number; votingTime: number | null; cooloffTime: number | null; approvePct: number | null } | null = null

export default defineEventHandler(async (event): Promise<DaoConfig> => {
  const settings = daoSettings(event)
  const base: DaoConfig = {
    enabled: false,
    reason: 'not_configured',
    cluster: settings.solana.cluster,
    programId: settings.programId,
    realm: settings.realm,
    communityMint: settings.communityMint,
    councilMint: settings.councilMint,
    usdcMint: settings.solana.usdcMint,
    treasuryGovernance: settings.treasuryGovernance,
    bountyGovernance: settings.bountyGovernance,
    treasury: { native: '', usdc: '' },
    escrow: { native: '', usdc: '' },
    feePayer: '',
    councilWallets: settings.councilWallets,
    proposeMinWeight: DAO_PROPOSE_MIN_WEIGHT,
    votingTime: null,
    cooloffTime: null,
    approvePct: null
  }
  setResponseHeader(event, 'cache-control', 'public, max-age=60')
  if (!settings.enabled) {
    if (settings.missing.includes('NEXOW_SOLANA_RPC_URL')) {
      console.warn('[dao] off: public Solana RPCs refuse Cloudflare Workers; set NEXOW_SOLANA_RPC_URL to a provider')
      return { ...base, reason: 'rpc_blocked' }
    }
    return base
  }

  const { error } = await serviceRoleClient().from('dao_params').select('key').limit(1)
  if (isMissingTable(error)) return { ...base, reason: 'not_migrated' }

  const keys = daoKeys(settings)
  const t = await treasuryAddresses(keys)
  let votingTime: number | null = null
  let cooloffTime: number | null = null
  let approvePct: number | null = null
  if (timingCache && timingCache.key === settings.treasuryGovernance && Date.now() - timingCache.at < 10 * 60_000) {
    votingTime = timingCache.votingTime
    cooloffTime = timingCache.cooloffTime
    approvePct = timingCache.approvePct
  } else {
    try {
      const raw = await getAccount(settings.solana, settings.treasuryGovernance)
      if (raw) {
        const gov = decodeGovernance<{ config: { baseVotingTime: number; votingCoolOffTime: number; communityVoteThreshold?: { type: number; value?: number } } }>(Governance, raw, settings.programId)
        votingTime = gov.config.baseVotingTime
        cooloffTime = gov.config.votingCoolOffTime
        // YesVotePercentage (type 0) is the only threshold the DAO bootstraps with.
        const threshold = gov.config.communityVoteThreshold
        approvePct = threshold && threshold.type === 0 && typeof threshold.value === 'number' ? threshold.value : null
        timingCache = { key: settings.treasuryGovernance, at: Date.now(), votingTime, cooloffTime, approvePct }
      }
    } catch (err) {
      console.warn('[dao] could not read governance config', err)
    }
  }

  return {
    ...base,
    enabled: true,
    reason: undefined,
    treasury: { native: t.treasuryNative.toBase58(), usdc: t.treasuryUsdc.toBase58() },
    escrow: { native: t.escrowNative.toBase58(), usdc: t.escrowUsdc.toBase58() },
    feePayer: new PublicKey(feePayerKey(settings).publicKey).toBase58(),
    votingTime,
    cooloffTime,
    approvePct
  }
})
