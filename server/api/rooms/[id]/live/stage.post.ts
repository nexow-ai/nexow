// Off the stage, now: the host takes a co-host off (or a co-host steps down). The RPC runs as
// the caller — it's the host check — and marks the stage row; LiveKit then drops that
// participant's publishing connection so it stops at once (their client rejoins as a viewer).
// See 0211's chat_room_live_stage.

import { requestClient, requestUserId } from '../../../../utils/requestUser'
import { liveKitConfig, liveKitRoomName, removeLiveKitParticipant } from '../../../../utils/livekit'
import { isUuid, liveRpcError, readJsonBody, roomIdParam } from '../../../../utils/roomLive'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const roomId = roomIdParam(event)
  const body = await readJsonBody(event)
  if (!isUuid(body.sessionId)) throw createError({ statusCode: 400, statusMessage: 'invalid_session' })
  const profileId = isUuid(body.profileId) ? body.profileId : userId

  const client = await requestClient(event)
  const { data, error } = await client.rpc('remove_from_live_stage', { p_session: body.sessionId, p_profile: profileId })
  if (error) liveRpcError(error)

  const cfg = liveKitConfig(event)
  if (cfg) {
    const dropping = removeLiveKitParticipant(liveKitRoomName(roomId, body.sessionId), profileId, cfg)
    if (event.waitUntil) event.waitUntil(dropping)
    else await dropping
  }
  return { state: data }
})
