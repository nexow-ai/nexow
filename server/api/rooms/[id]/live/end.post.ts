// End a live session (host only), then close its LiveKit room so every viewer drops at once.
// Also the target of the host tab's `pagehide` beacon (plain-text JSON body, cookies only).
// Called again with `recordingUrl` once the recording's upload lands: that only stamps the
// session's `live` message.

import { requestClient, requestUserId } from '../../../../utils/requestUser'
import { deleteLiveKitRoom, liveKitConfig, liveKitRoomName } from '../../../../utils/livekit'
import { isUuid, liveRpcError, readJsonBody, roomIdParam } from '../../../../utils/roomLive'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const roomId = roomIdParam(event)
  const body = await readJsonBody(event)
  if (!isUuid(body.sessionId)) throw createError({ statusCode: 400, statusMessage: 'invalid_session' })
  const recordingUrl = typeof body.recordingUrl === 'string' && body.recordingUrl ? body.recordingUrl : null
  const peak = typeof body.peakViewers === 'number' && Number.isFinite(body.peakViewers)
    ? Math.max(0, Math.min(100_000, Math.round(body.peakViewers)))
    : null

  const client = await requestClient(event)
  const { data, error } = await client.rpc('end_room_live', {
    p_session_id: body.sessionId,
    p_recording_url: recordingUrl,
    p_peak_viewers: peak
  })
  if (error) liveRpcError(error)
  if (data !== true) throw createError({ statusCode: 403, statusMessage: 'not_host' })

  // The stream itself: close the LiveKit room (best-effort; it closes itself once empty).
  const cfg = liveKitConfig(event)
  if (cfg && !recordingUrl) {
    const closing = deleteLiveKitRoom(liveKitRoomName(roomId, body.sessionId), cfg)
    if (event.waitUntil) event.waitUntil(closing)
    else await closing
  }
  return { ended: true }
})
