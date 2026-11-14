// POST /api/dao/pool/contribute — give credits to the DAO pool.
// Body: { amount, key } — `key` is a client-generated idempotency key, so a retried
// request (double tap, flaky network) contributes once.

import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { isMissingTable } from '../../../utils/dao/db'

export default defineEventHandler(async (event): Promise<{ poolBalance: number }> => {
  const { db, userId } = await daoRoute(event)
  const body = (await readBody<{ amount?: unknown; key?: unknown }>(event)) ?? {}
  const amount = Number(body.amount)
  const key = typeof body.key === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(body.key) ? body.key : ''
  if (!Number.isInteger(amount) || amount <= 0 || amount > 10_000_000 || !key) daoError(400, 'invalid')
  const { data, error } = await db.rpc('dao_contribute_credits', { p_user_id: userId, p_amount: amount, p_key: `${userId}:${key}` })
  if (error) {
    if (isMissingTable(error) || error.code === '42883') daoError(503, 'dao_not_migrated')
    if (/insufficient_credits/.test(error.message)) daoError(402, 'insufficient_credits')
    console.error('[dao] contribution failed', error)
    throw createError({ statusCode: 500, statusMessage: 'Could not contribute' })
  }
  return { poolBalance: Number(data ?? 0) }
})
