// POST /api/dao/nxw/build — { wallet, amount, pay? } → a mint transaction for the
// buyer's wallet to sign: their payment to the DAO treasury and `amount` NXW to them,
// pre-signed by the mint authority. The DAO pays the fee (POST /api/dao/nxw/submit).
//
// pay 'usdc' (the default): `amount` USDC to the treasury's USDC account → { usdc }.
// pay 'sol': lamports at the live SOL/USD price to the treasury's native account →
// { lamports, priceSol } (503 price_unavailable when no price feed answers).

import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { buildNxwMint } from '../../../utils/dao/nxw'

export default defineEventHandler(async (event) => {
  const { settings } = await daoRoute(event)
  const body = await readBody<{ wallet?: unknown; amount?: unknown; pay?: unknown }>(event)
  const wallet = typeof body?.wallet === 'string' ? body.wallet.trim() : ''
  if (!wallet) daoError(400, 'invalid', 'wallet')
  const pay = body?.pay == null ? 'usdc' : body.pay
  if (pay !== 'usdc' && pay !== 'sol') daoError(400, 'invalid', 'pay')
  return buildNxwMint(settings, wallet, Number(body?.amount), pay)
})
