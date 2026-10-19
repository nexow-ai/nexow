// The tab's answer to a run_js call a server-side build loop parked on its job row.
//
// The loop announced the call on the wire and in `pending_tool`; the tab that has the
// widget open ran it in the widget's REPL frame and posts the serialized result here.
// First answer wins (two devices may both be open); the loop polls the row and clears
// it once read (server/utils/widgetBrowserTool.ts).

import { serverSupabaseUser } from '#supabase/server'
import type { Json } from '~/types/database.types'
import { RUN_JS_RESULT_MAX_CHARS, isPendingBrowserTool, type PendingBrowserTool } from '../../../../../app/codegen/replTool'
import { authUserId } from '../../../../utils/authUserId'
import { serviceRoleClient } from '../../../../utils/supabaseService'

interface ToolResultBody {
  toolUseId?: unknown
  result?: unknown
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)
  const id = getRouterParam(event, 'id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad job id' })
  const body = await readBody<ToolResultBody>(event)
  const toolUseId = typeof body?.toolUseId === 'string' ? body.toolUseId.slice(0, 200) : ''
  if (!toolUseId) throw createError({ statusCode: 400, statusMessage: 'Missing toolUseId' })
  const result = typeof body?.result === 'string' ? body.result.slice(0, RUN_JS_RESULT_MAX_CHARS) : ''

  const db = serviceRoleClient()
  const { data: job, error } = await db
    .from('widget_build_jobs')
    .select('id, user_id, pending_tool')
    .eq('id', id)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the build' })
  // Not found and not yours answer the same: the row's existence is the owner's business.
  if (!job || job.user_id !== userId) throw createError({ statusCode: 404, statusMessage: 'No such build' })
  // Narrowed from unknown: the column's Json union would narrow to intersections with primitives.
  const pending: unknown = job.pending_tool
  if (!isPendingBrowserTool(pending) || pending.toolUseId !== toolUseId) return { ok: false, reason: 'not-pending' }
  if (typeof pending.result === 'string') return { ok: true, first: false }

  const answered: PendingBrowserTool = { ...pending, result, answeredAt: Date.now() }
  const { error: writeError } = await db
    .from('widget_build_jobs')
    .update({ pending_tool: answered as unknown as Json })
    .eq('id', id)
  if (writeError) throw createError({ statusCode: 500, statusMessage: 'Could not record the answer' })
  return { ok: true, first: true }
})
