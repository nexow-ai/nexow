// POST /api/dao/nxw/faucet — devnet only: { wallet } → 100 test USDC, so a tester
// can try minting NXW. Refused on mainnet.

import { daoError, daoRoute } from '../../../utils/dao/route'
import { nxwFaucet } from '../../../utils/dao/nxw'

export default defineEventHandler(async (event) => {
  const { settings } = await daoRoute(event)
  const body = await readBody<{ wallet?: unknown }>(event)
  const wallet = typeof body?.wallet === 'string' ? body.wallet.trim() : ''
  if (!wallet) daoError(400, 'invalid', 'wallet')
  return { signature: await nxwFaucet(settings, wallet) }
})
