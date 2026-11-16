// Answer a call you were invited to — the RPC runs as the caller and authorizes; this maps its errors.

import { requestClient, requestUserId } from '../../../utils/requestUser'
import { callIdParam, callRpcError } from '../../../utils/calls'
import { readJsonBody } from '../../../utils/roomLive'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const callId = callIdParam(event)
  const body = await readJsonBody(event)
  const client = await requestClient(event)
  const { data, error } = await client.rpc('answer_call', { p_call: callId, p_video: body.video === true })
  if (error) callRpcError(error)
  return data
})
