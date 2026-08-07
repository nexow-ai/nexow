// "Report a problem" — a user flagging a problem with one Copilot chat turn
// (server/api/copilot/report.post.ts, see supabase/migrations/0130).
//
// The free-text message is always required. The optional debug payload (that
// turn's preceding user prompt, reply text/reasoning, and a compact event
// timeline) is assembled entirely client-side — conversations live in
// IndexedDB (app/copilot/copilotDb), so this route has no independent way to
// read them — and only validates size before storing whatever the client opted
// into. `includeDebug` is re-checked here rather than trusted: a false flag
// drops any debug object the client still sent.

import { serverSupabaseUser } from '#supabase/server'
import type { Json } from '~/types/database.types'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { validateCopilotReportBody } from '../../utils/requestGuards'

interface DebugPayload {
  prompt?: string | null
  response?: string | null
  thinking?: string | null
  events?: string | null
}

interface ReportBody {
  conversationId?: string
  messageId?: string
  message?: string
  includeDebug?: boolean
  debug?: DebugPayload | null
}

const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to report a problem' })
  const userId = authUserId(user)

  const body = await readBody<ReportBody>(event)
  const conversationId = strOrNull(body?.conversationId)
  const messageId = strOrNull(body?.messageId)
  const message = (body?.message ?? '').trim()
  if (!conversationId) throw createError({ statusCode: 400, statusMessage: 'Missing conversationId' })
  if (!messageId) throw createError({ statusCode: 400, statusMessage: 'Missing messageId' })
  if (!message) throw createError({ statusCode: 400, statusMessage: 'Missing message' })

  const violation = validateCopilotReportBody(body)
  if (violation) throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })

  const includeDebug = body?.includeDebug === true
  const debugPayload = includeDebug && body?.debug ? body.debug : null

  const supabase = serviceRoleClient()
  const { data, error } = await supabase
    .from('copilot_turn_reports')
    .insert({
      reporter_id: userId,
      conversation_id: conversationId,
      message_id: messageId,
      message,
      include_debug: includeDebug,
      debug_payload: debugPayload as unknown as Json
    })
    .select('id')
    .single()
  if (error || !data) throw createError({ statusCode: 500, statusMessage: 'Could not send your report' })

  return { ok: true, id: data.id }
})
