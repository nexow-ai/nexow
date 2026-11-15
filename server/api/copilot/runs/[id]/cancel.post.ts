// Stop a durable Copilot run — from ANY of the owner's devices.
//
// The row is the shared truth: marking it cancelled here is what the attached
// route's cancel() reads to tell a Stop from a dropped connection, what the runner
// checks at every round boundary, and what keeps the sweep from ever resuming it.
// A run nobody is executing right now (queued, or a dead worker's) is settled here
// with what its checkpoint holds, so the conversation shows a finished answer.

import { requestUserId } from '../../../../utils/requestUser'
import { serviceRoleClient } from '../../../../utils/supabaseService'
import { cancelDetachedCopilotRun } from '../../../../utils/copilotRunner'
import { cancelCopilotBuildJobs } from '../../../../utils/copilotBuildCancellation'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const id = getRouterParam(event, 'id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad run id' })

  const db = serviceRoleClient()
  const { data: run, error } = await db.from('copilot_runs').select('*').eq('id', id).eq('user_id', userId).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the run' })
  if (!run) throw createError({ statusCode: 404, statusMessage: 'No such run' })
  if (run.status === 'done' || run.status === 'error') return { ok: true, status: run.status }
  try { await cancelCopilotBuildJobs(db,userId,id) }
  catch { throw createError({statusCode:503,statusMessage:'Could not cancel the widget builds. Try Stop again.'}) }
  if (run.status === 'cancelled') return { ok: true, status: run.status }

  const now = new Date().toISOString()
  const liveLease = !!run.lease_until && Date.parse(run.lease_until) > Date.now()
  if (run.status === 'running' && liveLease) {
    // A worker is on it: flag the row, the attempt settles itself at its next check.
    const { error: cancelError } = await db.from('copilot_runs').update({ cancelled_at: now }).eq('id', id).is('cancelled_at', null)
    if (cancelError) throw createError({ statusCode: 503, statusMessage: 'Could not cancel the run' })
    return { ok: true, status: 'cancelling' }
  }
  // Nobody is executing it — settle it here.
  await cancelDetachedCopilotRun(db, run)
  return { ok: true, status: 'cancelled' }
})
