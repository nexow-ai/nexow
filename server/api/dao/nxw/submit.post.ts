// POST /api/dao/nxw/submit — { transaction } (base64, signed by the buyer) → the
// server checks it is the mint it built, adds the fee payer's signature, broadcasts
// and waits for confirmation. Returns the signature.

import { daoRoute } from '../../../utils/dao/route'
import { submitNxwMint } from '../../../utils/dao/nxw'

export default defineEventHandler(async (event) => {
  const { settings } = await daoRoute(event)
  const body = await readBody<{ transaction?: unknown }>(event)
  return { signature: await submitNxwMint(settings, body?.transaction) }
})
