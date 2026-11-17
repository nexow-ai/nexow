// Join a call's LiveKit room. call_status runs as the caller and answers nothing to someone
// who isn't on the call. Only a JOINED participant gets a token (answer_call first), and only
// while the call is open. Everyone publishes mic + camera + screen; the data channel is on
// for Kwami's mode messages.

import { requestClient, requestUserId } from '../../../utils/requestUser'
import { liveKitCallName, liveKitConfig, liveKitToken } from '../../../utils/livekit'
import { callIdParam, callRpcError } from '../../../utils/calls'

const TOKEN_TTL_S = 4 * 60 * 60

export default defineEventHandler(async (event) => {
  const cfg = liveKitConfig(event)
  if (!cfg) throw createError({ statusCode: 503, statusMessage: 'calls_unavailable' })
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const callId = callIdParam(event)

  const client = await requestClient(event)
  const { data, error } = await client.rpc('call_status', { p_call: callId })
  if (error) callRpcError(error)
  const row = Array.isArray(data) ? data[0] : null
  if (!row) throw createError({ statusCode: 404, statusMessage: 'call_not_found' })
  if (row.my_state !== 'joined') throw createError({ statusCode: 403, statusMessage: 'not_participant' })
  if (row.status !== 'ringing' && row.status !== 'active') throw createError({ statusCode: 409, statusMessage: 'call_ended' })

  const token = await liveKitToken({
    identity: userId,
    room: liveKitCallName(callId),
    canPublish: true,
    canPublishData: true,
    ttlSeconds: TOKEN_TTL_S
  }, cfg)
  return {
    callId,
    kind: row.kind,
    media: row.media,
    status: row.status,
    kwamiMode: row.kwami_mode,
    url: cfg.url,
    token
  }
})
