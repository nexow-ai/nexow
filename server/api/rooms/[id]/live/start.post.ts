// Go live: the room's OWNER opens a session (start_room_live checks ownership as the caller,
// through RLS-aware auth — the DB, not this route, decides) and gets a token that may
// PUBLISH into the session's LiveKit room. See supabase/migrations/0205_chat_room_live.sql.

import { requestClient, requestUserId } from '../../../../utils/requestUser'
import { liveKitConfig, liveKitRoomName, liveKitToken } from '../../../../utils/livekit'
import { liveRpcError, readJsonBody, roomIdParam } from '../../../../utils/roomLive'

/** The host's token outlives any session (the RPC caps sessions at 4 h). */
const HOST_TOKEN_TTL_S = 5 * 60 * 60

export default defineEventHandler(async (event) => {
  const cfg = liveKitConfig(event)
  if (!cfg) throw createError({ statusCode: 503, statusMessage: 'live_unavailable' })
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const roomId = roomIdParam(event)

  const body = await readJsonBody(event)
  const raw = (body.sources ?? {}) as Record<string, unknown>
  const sources = { camera: raw.camera === true, screen: raw.screen === true, mic: raw.mic === true }
  if (!sources.camera && !sources.screen) throw createError({ statusCode: 400, statusMessage: 'invalid_sources' })

  const client = await requestClient(event)
  const { data, error } = await client.rpc('start_room_live', {
    p_room_id: roomId,
    p_sources: sources,
    p_recording: body.record === true
  })
  if (error || typeof data !== 'string') liveRpcError(error)

  const sessionId = data as string
  const token = await liveKitToken({
    identity: userId,
    room: liveKitRoomName(roomId, sessionId),
    canPublish: true,
    ttlSeconds: HOST_TOKEN_TTL_S
  }, cfg)
  return { sessionId, url: cfg.url, token }
})
