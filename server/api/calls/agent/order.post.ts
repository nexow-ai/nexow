// "Kwami, do X" — an order spoken (or typed) in a call. The agent forwards the words and WHO
// said them; this runs one Copilot turn AS THAT PERSON: their authority, their account, their
// credits, the same order-confirm gating as the Copilot panel (trades are off in calls
// entirely). Never the call's owner and never the agent's own — a participant can't borrow
// someone else's permissions by talking to Kwami. The turn lands in the speaker's Copilot
// history too (conversation `kwami-call-{call}-{speaker}`), so the work is auditable there.
//
// Runs inline (the agent is waiting on a voice reply) and returns the reply text for Kwami to
// say — or, in silent mode, for the agent to show only to the speaker.

import { randomUUID } from 'node:crypto'
import { DEFAULT_COPILOT_MODEL } from '../../../../app/copilot/copilotContract'
import type { CopilotRunFrame, CopilotRunPayload } from '../../../../app/copilot/copilotRun'
import type { CopilotMessage } from '../../../../app/copilot/copilotTypes'
import { createCopilotRun, executeCopilotRun } from '../../../utils/copilotRunner'
import { requireAgent, agentCallId, isJoined, loadAgentCall } from '../../../utils/callAgent'
import { readJsonBody } from '../../../utils/roomLive'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { isUuid } from '#shared/utils/uuid'

const ORDER_MAX_CHARS = 1000
const CONTEXT_SEGMENTS = 20

export default defineEventHandler(async (event) => {
  requireAgent(event)
  const body = await readJsonBody(event)
  const callId = agentCallId(body.callId)
  const speakerId = isUuid(body.speakerId) ? body.speakerId : ''
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, ORDER_MAX_CHARS) : ''
  if (!speakerId || !text) throw createError({ statusCode: 400, statusMessage: 'invalid_order' })

  const db = serviceRoleClient()
  const call = await loadAgentCall(db, callId)
  // Only someone actually on the call can give Kwami an order.
  if (!(await isJoined(db, callId, speakerId))) throw createError({ statusCode: 403, statusMessage: 'not_participant' })

  // Privacy mode keeps the account's data off our servers: a run couldn't see any of it.
  const { data: profile } = await db.from('profiles').select('storage_mode, display_name, username').eq('id', speakerId).maybeSingle()
  if (profile?.storage_mode === 'local') return { reply: '', status: 'private_mode' as const }

  // What was just said in the call, so "add that as a task" has a "that".
  const { data: recent } = await db.from('call_transcript_segments')
    .select('speaker_id, is_kwami, text').eq('call_id', callId).order('id', { ascending: false }).limit(CONTEXT_SEGMENTS)
  const lines = (recent ?? []).reverse().map((s) => `${s.is_kwami ? 'Nexow' : s.speaker_id === speakerId ? 'You' : 'Someone'}: ${s.text}`)
  const content = (lines.length ? `<call_context>\n${lines.join('\n')}\n</call_context>\n\n` : '') + text

  const turnId = randomUUID()
  const message: CopilotMessage = { id: turnId, role: 'user', parts: [{ type: 'text', text }], via: 'voice', createdAt: Date.now() }
  const payload: CopilotRunPayload = {
    model: DEFAULT_COPILOT_MODEL,
    reasoningLevel: 'balanced',
    webSearch: false,
    // No trading by voice in a shared call; no browser tools (no tab answers them).
    scope: { connectors: true, widgets: true, trading: false },
    history: [{ role: 'user', content }],
    userText: text,
    userMessage: message,
    spoken: { persona: 'Nexow' }
  }

  const run = await createCopilotRun(db, { userId: speakerId, conversationId: `kwami-call-${callId}-${speakerId}`.slice(0, 128), turnId, payload })
  if (!run) throw createError({ statusCode: 503, statusMessage: 'order_unavailable' })

  let reply = ''
  let failed: string | null = null
  const collect = (frame: CopilotRunFrame) => {
    if (frame.type === 'event' && frame.ev.kind === 'text-delta') reply += frame.ev.delta
    else if (frame.type === '__error') failed = frame.code
  }
  const outcome = await executeCopilotRun(db, { ...run, status: 'running' }, { attached: collect, route: '/api/calls/agent/order', isAttached: () => true })
    .catch((err) => {
      console.error('[calls] order run failed', run.id, err)
      return null
    })

  void call
  if (!outcome || outcome.status === 'error' || failed) return { reply: reply.trim(), status: failed ?? 'error' }
  return { reply: reply.trim(), status: outcome.status }
})
