// The host's keep-alive (every 30 s). `live: false` means the session is over — ended
// elsewhere, or past the 4 h cap — and the host's tab stops publishing.

import { requestClient, requireUserId } from '../../../../utils/requestUser'
import { liveRpcError, readJsonBody, roomIdParam } from '../../../../utils/roomLive'
import { isUuid } from '#shared/utils/uuid'

export default defineEventHandler(async (event) => {
  await requireUserId(event, 'not_signed_in')
  roomIdParam(event)
  const body = await readJsonBody(event)
  if (!isUuid(body.sessionId)) throw createError({ statusCode: 400, statusMessage: 'invalid_session' })
  const client = await requestClient(event)
  const { data, error } = await client.rpc('heartbeat_room_live', { p_session_id: body.sessionId })
  if (error) liveRpcError(error)
  return { live: data === true }
})
