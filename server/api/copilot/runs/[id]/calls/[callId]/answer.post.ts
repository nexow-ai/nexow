// The tab's answer to a browser call of a Copilot server run (see
// server/utils/copilotBrowserCalls.ts): the result of running the tool through the
// app's own executor. First answer wins — the update is conditional on the slot still
// being open, so a second device (or a late answer after the server gave up) changes
// nothing.

import type { Json } from '~/types/database.types'
import { requestUserId } from '../../../../../../utils/requestUser'
import { serviceRoleClient } from '../../../../../../utils/supabaseService'
import { browserCallsTableMissing, parseBrowserCallResult } from '../../../../../../utils/copilotBrowserCalls'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const id = getRouterParam(event, 'id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad run id' })
  const callId = decodeURIComponent(getRouterParam(event, 'callId') ?? '')
  if (!callId || callId.length > 200) throw createError({ statusCode: 400, statusMessage: 'Bad call id' })
  const parsed = parseBrowserCallResult(await readBody(event))
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: parsed.message })

  const db = serviceRoleClient()
  const { data, error } = await db
    .from('copilot_run_calls')
    .update({ result: parsed.result as unknown as Json, answered_at: new Date().toISOString() })
    .eq('run_id', id)
    .eq('call_id', callId)
    .eq('user_id', userId)
    .is('answered_at', null)
    .select('call_id')
  if (error) {
    throw createError({ statusCode: 503, statusMessage: browserCallsTableMissing(error) ? 'Not available yet' : 'Could not record the answer' })
  }
  return { ok: true, first: !!data?.length }
})
