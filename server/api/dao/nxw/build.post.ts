// POST /api/dao/nxw/build — { wallet, amount } → a mint transaction for the buyer's
// wallet to sign: their USDC to the DAO treasury and the same amount of NXW to them,
// pre-signed by the mint authority. The DAO pays the fee (POST /api/dao/nxw/submit).

import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { buildNxwMint } from '../../../utils/dao/nxw'

export default defineEventHandler(async (event) => {
  const { settings } = await daoRoute(event)
  const body = await readBody<{ wallet?: unknown; amount?: unknown }>(event)
  const wallet = typeof body?.wallet === 'string' ? body.wallet.trim() : ''
  if (!wallet) daoError(400, 'invalid', 'wallet')
  return buildNxwMint(settings, wallet, Number(body?.amount))
})
