// GET /api/dao/nxw — the NXW minting panel: whether minting is live here, the price
// (in USDC, and in SOL at the live SOL/USD), the cap, the supply now, the supply over
// time with the latest mints, and the biggest holders (from the chain). Public and
// read-only; the holders and the SOL price are best effort ([] / null, never a 500).

import { requireDao } from '../../../utils/dao/settings'
import { nxwHistory, nxwSupply } from '../../../utils/dao/nxw'
import { nxwHolders } from '../../../utils/dao/nxwHolders'
import { nxwPriceSol } from '../../../utils/dao/solPrice'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { NXW_DECIMALS, NXW_FAUCET_USDC, NXW_MAX_PER_MINT, NXW_OPEN_MINT_CAP, NXW_PRICE_USDC, supplyHistory } from '../../../../app/dao/nxw'
import type { DaoNxw } from '../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoNxw> => {
  const settings = requireDao(event)
  const base = {
    cluster: settings.solana.cluster,
    priceUsdc: NXW_PRICE_USDC,
    cap: NXW_OPEN_MINT_CAP,
    maxPerMint: NXW_MAX_PER_MINT,
    decimals: NXW_DECIMALS,
    faucetUsdc: settings.solana.cluster === 'devnet' ? NXW_FAUCET_USDC : 0
  }
  if (!settings.nxwMint) return { ...base, live: false, mint: null, supply: 0, history: [], recent: [], mintCount: 0, holders: [], priceSol: null }

  const [supply, events, holders, priceSol] = await Promise.all([
    nxwSupply(settings),
    nxwHistory(settings),
    nxwHolders(settings, serviceRoleClient),
    nxwPriceSol()
  ])
  return {
    ...base,
    live: true,
    mint: settings.nxwMint,
    supply,
    history: supplyHistory(events, supply),
    recent: [...events].reverse().slice(0, 8),
    mintCount: events.length,
    holders,
    priceSol
  }
})
