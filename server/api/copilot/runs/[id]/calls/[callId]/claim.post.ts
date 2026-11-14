// Phase one of a consequential browser call: the tab has the user's yes and is about to
// act (send the DM, post, delete…). The claim succeeds only while the run is still
// running and still waiting on this call, and only once — so a "yes" that arrives after
// a timeout, a Stop, or a second device's answer never makes anything happen.
//
// The tab acts only on { ok: true }. See server/utils/copilotBrowserCalls.ts.

import { requestUserId } from '../../../../../../utils/requestUser'
import { serviceRoleClient } from '../../../../../../utils/supabaseService'
import { browserCallsTableMissing } from '../../../../../../utils/copilotBrowserCalls'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const id = getRouterParam(event, 'id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad run id' })
  const callId = decodeURIComponent(getRouterParam(event, 'callId') ?? '')
  if (!callId || callId.length > 200) throw createError({ statusCode: 400, statusMessage: 'Bad call id' })

  const db = serviceRoleClient()
  const { data: run, error } = await db.from('copilot_runs').select('id, status, cancelled_at').eq('id', id).eq('user_id', userId).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the run' })
  if (!run) throw createError({ statusCode: 404, statusMessage: 'No such run' })
  if (run.status !== 'running' || run.cancelled_at) return { ok: false, reason: 'not-running' }

  const { data, error: claimError } = await db
    .from('copilot_run_calls')
    .update({ claimed_at: new Date().toISOString() })
    .eq('run_id', id)
    .eq('call_id', callId)
    .eq('user_id', userId)
    .is('claimed_at', null)
    .is('answered_at', null)
    .select('call_id')
  if (claimError) {
    throw createError({ statusCode: 503, statusMessage: browserCallsTableMissing(claimError) ? 'Not available yet' : 'Could not claim the call' })
  }
  return data?.length ? { ok: true } : { ok: false, reason: 'not-waiting' }
})
