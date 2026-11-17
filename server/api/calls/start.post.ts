// Start a DM call (1:1 or a DM group) — or rejoin the open one. The RPC runs as the caller and
// decides everything (can_dm / group membership / one open call per pair); this maps its
// errors. The caller then asks for a join token at /api/calls/:id/token.

import { requestClient, requestUserId } from '../../utils/requestUser'
import { liveKitConfig } from '../../utils/livekit'
import { callRpcError } from '../../utils/calls'
import { ringCalleesByPush } from '../../utils/callPush'
import { isUuid, readJsonBody } from '../../utils/roomLive'

export default defineEventHandler(async (event) => {
  if (!liveKitConfig(event)) throw createError({ statusCode: 503, statusMessage: 'calls_unavailable' })
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })

  const body = await readJsonBody(event)
  const peerId = isUuid(body.peerId) ? body.peerId : null
  const groupId = isUuid(body.groupId) ? body.groupId : null
  if (Boolean(peerId) === Boolean(groupId)) throw createError({ statusCode: 400, statusMessage: 'invalid_target' })
  const media = body.media === 'video' ? 'video' : 'audio'

  const client = await requestClient(event)
  const { data, error } = await client.rpc('start_call', { p_peer: peerId, p_group: groupId, p_media: media })
  if (error) callRpcError(error)
  ringCalleesByPush(event, data, userId)
  return data
})
