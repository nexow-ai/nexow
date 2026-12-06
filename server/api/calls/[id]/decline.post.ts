// Decline a ring — the RPC runs as the caller and authorizes; this maps its errors.

import { requestClient, requireUserId } from '../../../utils/requestUser'
import { callIdParam, callRpcError } from '../../../utils/calls'

export default defineEventHandler(async (event) => {
  await requireUserId(event, 'not_signed_in')
  const callId = callIdParam(event)

  const client = await requestClient(event)
  const { data, error } = await client.rpc('decline_call', { p_call: callId })
  if (error) callRpcError(error)
  return { ok: data === true }
})
