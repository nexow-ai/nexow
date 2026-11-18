// Bring Kwami into a call (talk / notes / silent), change its mode, or send it away (off).
// set_call_kwami runs as the caller (joined participants only) and records who invited it —
// the person whose credits Kwami spends and whose authority its orders run with. Then the
// LiveKit side: dispatch the named agent on the first invite, otherwise tell the running
// agent over the data channel. Both are best-effort; the call row is the source of truth and
// the agent also reads it.

import { requestClient, requestUserId } from '../../../utils/requestUser'
import { dispatchLiveKitAgent, liveKitCallName, liveKitConfig, sendLiveKitData } from '../../../utils/livekit'
import { readEventEnv } from '../../../utils/runtimeEnv'
import { callIdParam, callRpcError, KWAMI_AGENT_DEFAULT, KWAMI_DATA_TOPIC } from '../../../utils/calls'
import { readJsonBody } from '../../../utils/roomLive'

export default defineEventHandler(async (event) => {
  const cfg = liveKitConfig(event)
  if (!cfg) throw createError({ statusCode: 503, statusMessage: 'calls_unavailable' })
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const callId = callIdParam(event)
  const body = await readJsonBody(event)
  const mode = typeof body.mode === 'string' ? body.mode : ''
  if (!['off', 'talk', 'notes', 'silent'].includes(mode)) throw createError({ statusCode: 400, statusMessage: 'invalid_mode' })

  // The inviter's UI language, so Kwami greets in it. Only a short code ever travels.
  const locale = typeof body.locale === 'string' && /^[a-z]{2}(?:[-_][A-Za-z]{2,4})?$/.test(body.locale) ? body.locale.slice(0, 2).toLowerCase() : 'en'

  const client = await requestClient(event)
  const before = await client.rpc('call_status', { p_call: callId })
  const previous = Array.isArray(before.data) ? before.data[0]?.kwami_mode : undefined

  const { data, error } = await client.rpc('set_call_kwami', { p_call: callId, p_mode: mode })
  if (error) callRpcError(error)

  const room = liveKitCallName(callId)
  const agent = (readEventEnv(event, 'NUXT_LIVEKIT_KWAMI_AGENT') ?? '').trim() || KWAMI_AGENT_DEFAULT
  const work = (previous === 'off' || !previous) && mode !== 'off'
    ? dispatchLiveKitAgent(room, agent, JSON.stringify({ callId, mode, invokerId: userId, locale }), cfg)
    : sendLiveKitData(room, KWAMI_DATA_TOPIC, { mode, invokerId: userId, locale }, cfg)
  if (typeof event.waitUntil === 'function') event.waitUntil(work)
  else await work
  return data
})
