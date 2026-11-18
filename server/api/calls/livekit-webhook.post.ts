// LiveKit → Nexow webhook. The only event acted on is `room_finished` for a call room: LiveKit
// closed the room (everyone left, or it was deleted), so the registry row closes too — keeping
// history right even when no client got to say goodbye. Authenticated by LiveKit's signed
// Authorization header (an HS256 JWT over the API secret, carrying the body's sha256), never by a
// user session; exempt from the request guards like the other machine endpoints.
//
// Always answers 200 for a well-signed event (even one we ignore, or a close that failed) so
// LiveKit doesn't retry forever; a bad signature is 401.

import { createHash } from 'node:crypto'
import { jwtVerify } from 'jose'
import { liveKitConfig } from '../../utils/livekit'
import { isUuid } from '../../utils/roomLive'
import { serviceRoleClient } from '../../utils/supabaseService'

const ROOM_PREFIX = 'nexow-call-'

export default defineEventHandler(async (event) => {
  const cfg = liveKitConfig(event)
  if (!cfg) throw createError({ statusCode: 503, statusMessage: 'calls_unavailable' })

  const raw = (await readRawBody(event, 'utf8')) ?? ''
  const auth = String(getHeader(event, 'authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!auth) throw createError({ statusCode: 401, statusMessage: 'bad_signature' })
  try {
    const { payload } = await jwtVerify(auth, new TextEncoder().encode(cfg.apiSecret), { issuer: cfg.apiKey })
    const sha = createHash('sha256').update(raw).digest('base64')
    if (payload.sha256 !== sha) throw new Error('body_mismatch')
  } catch {
    throw createError({ statusCode: 401, statusMessage: 'bad_signature' })
  }

  let body: { event?: string, room?: { name?: string } }
  try {
    body = JSON.parse(raw) as typeof body
  } catch {
    return { ok: true }
  }
  const room = body.room?.name ?? ''
  if (body.event !== 'room_finished' || !room.startsWith(ROOM_PREFIX)) return { ok: true }
  const callId = room.slice(ROOM_PREFIX.length)
  if (!isUuid(callId)) return { ok: true }

  const { error } = await serviceRoleClient().rpc('webhook_close_call', { p_call: callId, p_reason: 'room_finished' })
  // Migration not applied yet (PGRST202) or a transient failure: the heartbeat sweep closes it anyway.
  if (error) console.warn('[calls] webhook close failed', error.message)
  return { ok: true }
})
