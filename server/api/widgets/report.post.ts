// "Report this build" — a user flagging a problem with one widget-chat build
// turn (server/api/widgets/report.post.ts, see supabase/migrations/0125).
//
// The free-text message is always required. The optional debug payload (that
// turn's prompt, generated code, reply text/reasoning, and recent runtime logs)
// is assembled entirely client-side — this route has no independent way to read
// a build's code (widgets live in user_docs, see 0039) or its logs (device-local
// only, never replicated, see app/widgets/db's getVersionLogs) — so it only
// validates size and stores whatever the client opted into. `includeDebug` is
// re-checked here rather than trusted: a false flag drops any debug object the
// client still sent.

import { serverSupabaseUser } from '#supabase/server'
import type { Json } from '~/types/database.types'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { validateWidgetReportBody } from '../../utils/requestGuards'

interface DebugPayload {
  prompt?: string | null
  code?: string | null
  response?: string | null
  thinking?: string | null
  logs?: { level: string; message: string; time: number }[] | null
}

interface ReportBody {
  widgetId?: string
  messageId?: string | null
  turnId?: string | null
  versionId?: string | null
  message?: string
  includeDebug?: boolean
  debug?: DebugPayload | null
}

const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to report a build' })
  const userId = authUserId(user)

  const body = await readBody<ReportBody>(event)
  const widgetId = strOrNull(body?.widgetId)
  const message = (body?.message ?? '').trim()
  if (!widgetId) throw createError({ statusCode: 400, statusMessage: 'Missing widgetId' })
  if (!message) throw createError({ statusCode: 400, statusMessage: 'Missing message' })

  const violation = validateWidgetReportBody(body)
  if (violation) throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })

  const includeDebug = body?.includeDebug === true
  const debugPayload = includeDebug && body?.debug ? body.debug : null

  const supabase = serviceRoleClient()
  const { data, error } = await supabase
    .from('widget_build_reports')
    .insert({
      reporter_id: userId,
      widget_id: widgetId,
      message_id: strOrNull(body?.messageId),
      turn_id: strOrNull(body?.turnId),
      version_id: strOrNull(body?.versionId),
      message,
      include_debug: includeDebug,
      debug_payload: debugPayload as unknown as Json
    })
    .select('id')
    .single()
  if (error || !data) throw createError({ statusCode: 500, statusMessage: 'Could not send your report' })

  return { ok: true, id: data.id }
})
