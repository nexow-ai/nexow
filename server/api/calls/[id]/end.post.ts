// End a call for everyone (1:1: either side; group: the initiator) — the RPC runs as the caller and authorizes; this maps its errors.

import { requestClient, requestUserId } from '../../../utils/requestUser'
import { liveKitCallName, liveKitConfig, deleteLiveKitRoom } from '../../../utils/livekit'
import { callIdParam, callRpcError } from '../../../utils/calls'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const callId = callIdParam(event)

  const client = await requestClient(event)
  const { data, error } = await client.rpc('end_call', { p_call: callId })
  if (error) callRpcError(error)
  // Everyone drops at once, Kwami included. Best-effort: the room also closes itself once empty.
  const cfg = liveKitConfig(event)
  if (cfg && data === true) {
    const work = deleteLiveKitRoom(liveKitCallName(callId), cfg)
    if (typeof event.waitUntil === 'function') event.waitUntil(work)
    else await work
  }
  return { ok: data === true }
})
