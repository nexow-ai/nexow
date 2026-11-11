// Stop ONE agent of a crew in a durable Copilot run — from any of the owner's devices.
//
// The rest of the crew and the run itself carry on: the runner polls crew_lane_stops
// and aborts just this lane, which then reports "stopped by the user" to the director.

import { requestUserId } from '../../../../../../utils/requestUser'
import { serviceRoleClient } from '../../../../../../utils/supabaseService'
import { requestLaneStop } from '../../../../../../utils/crewLaneStops'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const id = getRouterParam(event, 'id') ?? ''
  const lane = decodeURIComponent(getRouterParam(event, 'lane') ?? '')
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad run id' })
  // Lane ids are `<tool_use id>~<n>` (see ~/crew/crewTypes laneId).
  if (!/^[A-Za-z0-9_-]{1,120}~\d{1,2}$/.test(lane)) throw createError({ statusCode: 400, statusMessage: 'Bad lane id' })

  const db = serviceRoleClient()
  const { data: run, error } = await db.from('copilot_runs').select('id, status').eq('id', id).eq('user_id', userId).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the run' })
  if (!run) throw createError({ statusCode: 404, statusMessage: 'No such run' })
  if (run.status !== 'running' && run.status !== 'queued') return { ok: true, status: run.status }

  await requestLaneStop(db, { userId, runKind: 'copilot', runId: id, laneId: lane })
  return { ok: true, status: 'stopping' }
})
