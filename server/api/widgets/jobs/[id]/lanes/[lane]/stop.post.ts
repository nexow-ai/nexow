// Stop ONE agent of a widget build's team — from any of the owner's devices.
//
// The build itself carries on: the runner (the attached route, a continued slice, or the
// widgets:build sweep) polls crew_lane_stops and aborts just this lane, which reports
// what it wrote and is not re-delegated unless the owner asks.

import { requestUserId } from '../../../../../../utils/requestUser'
import { serviceRoleClient } from '../../../../../../utils/supabaseService'
import { requestLaneStop } from '../../../../../../utils/crewLaneStops'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const id = getRouterParam(event, 'id') ?? ''
  const lane = decodeURIComponent(getRouterParam(event, 'lane') ?? '')
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad job id' })
  // Builder lane ids: `<tool_use id>~<n>`, `plan~<n>`, or a lone run_agent's tool_use id.
  if (!/^[A-Za-z0-9_-]{1,120}(~\d{1,2})?$/.test(lane)) throw createError({ statusCode: 400, statusMessage: 'Bad lane id' })

  const db = serviceRoleClient()
  const { data: job, error } = await db.from('widget_build_jobs').select('id, status').eq('id', id).eq('user_id', userId).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the build' })
  if (!job) throw createError({ statusCode: 404, statusMessage: 'No such build' })
  if (job.status !== 'running' && job.status !== 'queued') return { ok: true, status: job.status }

  await requestLaneStop(db, { userId, runKind: 'build', runId: id, laneId: lane })
  return { ok: true, status: 'stopping' }
})
