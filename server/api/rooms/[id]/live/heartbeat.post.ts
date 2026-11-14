// The host's keep-alive (every 30 s). `live: false` means the session is over — ended
// elsewhere, or past the 4 h cap — and the host's tab stops publishing.

import { requestClient, requestUserId } from '../../../../utils/requestUser'
import { isUuid, liveRpcError, readJsonBody, roomIdParam } from '../../../../utils/roomLive'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  roomIdParam(event)
  const body = await readJsonBody(event)
  if (!isUuid(body.sessionId)) throw createError({ statusCode: 400, statusMessage: 'invalid_session' })
  const client = await requestClient(event)
  const { data, error } = await client.rpc('heartbeat_room_live', { p_session_id: body.sessionId })
  if (error) liveRpcError(error)
  return { live: data === true }
})
