// Join a room's live session. Anyone who can READ the room may watch: room_live_status runs
// as the caller and answers nothing to someone who can't (and closes a session whose host
// went quiet). Viewers get a subscribe-only token; the host (a reload, a second tab) gets a
// publishing one back.

import { requestClient, requestUserId } from '../../../../utils/requestUser'
import { liveKitConfig, liveKitRoomName, liveKitToken } from '../../../../utils/livekit'
import { liveRpcError, roomIdParam } from '../../../../utils/roomLive'

const VIEWER_TOKEN_TTL_S = 2 * 60 * 60
const HOST_TOKEN_TTL_S = 5 * 60 * 60

export default defineEventHandler(async (event) => {
  const cfg = liveKitConfig(event)
  if (!cfg) throw createError({ statusCode: 503, statusMessage: 'live_unavailable' })
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const roomId = roomIdParam(event)

  const client = await requestClient(event)
  const { data, error } = await client.rpc('room_live_status', { p_room_id: roomId })
  if (error) liveRpcError(error)
  const row = Array.isArray(data) ? data[0] : null
  if (!row) throw createError({ statusCode: 409, statusMessage: 'not_live' })

  const isHost = row.host_id === userId
  const token = await liveKitToken({
    identity: userId,
    room: liveKitRoomName(roomId, row.session_id),
    canPublish: isHost,
    // Viewers are invisible to each other (and the count comes from the server).
    hidden: !isHost,
    ttlSeconds: isHost ? HOST_TOKEN_TTL_S : VIEWER_TOKEN_TTL_S
  }, cfg)
  return {
    sessionId: row.session_id,
    hostId: row.host_id,
    startedAt: row.started_at,
    sources: row.sources,
    recording: row.recording,
    url: cfg.url,
    token,
    role: isHost ? 'host' : 'viewer'
  }
})
