// What the checkout dialog needs to know about this deployment's chain: which
// cluster it settles on and which USDC mint counts. Public by design — both values
// are visible in every transaction anyway — but served from an endpoint rather than
// public runtimeConfig so an operator can move staging to devnet without a rebuild
// (ssr:false inlines runtimeConfig.public at BUILD time).
//
// The RPC URL is deliberately NOT here: browsers reach the chain through
// /api/marketplace/rpc, so a paid provider's endpoint never leaves the server.

import { solanaSettings } from '../../utils/solana'

export default defineEventHandler((event) => {
  const { cluster, usdcMint } = solanaSettings(event)
  return { cluster, usdcMint, currency: 'USDC' as const }
})
