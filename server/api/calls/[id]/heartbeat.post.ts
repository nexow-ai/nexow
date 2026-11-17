// Joined participants ping every 30 s; a quiet call is closed by calls:tick — the RPC runs as the caller and authorizes; this maps its errors.

import { requestClient, requestUserId } from '../../../utils/requestUser'
import { callIdParam, callRpcError } from '../../../utils/calls'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const callId = callIdParam(event)

  const client = await requestClient(event)
  const { data, error } = await client.rpc('heartbeat_call', { p_call: callId })
  if (error) callRpcError(error)
  return { live: data === true }
})
