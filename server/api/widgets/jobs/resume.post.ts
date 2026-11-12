// Retry a failed (or stopped) widget build by CONTINUING it.
//
// A build that fails keeps everything it did on its job row: the conversation so far (every
// completed round, reasoning included), every file it wrote, its timeline and its spend
// (see runBuildJob's failure checkpoint). The chat's Retry used to throw all of that away
// and send the request again from nothing — after an hour-long build, the whole hour. This
// parks the row for a retry FROM ITS CHECKPOINT instead, told to carry on rather than start
// over, and the caller follows it like any continued build (it claims the next slice through
// /api/widgets/jobs/:id/continue; the sweep takes it if the tab goes away).
//
// Body: { turnId }. Answers:
//   { status: 'resumed' | 'active', jobId, events, createdAt } — follow / drive this job
//   { status: 'missing' | 'byok' | 'done' }                    — nothing to continue: resend

import { requestUserId } from '../../../utils/requestUser'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { resumeBuildJob } from '../../../utils/widgetBuildJobs'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const body = await readBody<{ turnId?: unknown } | null>(event).catch(() => null)
  const turnId = typeof body?.turnId === 'string' ? body.turnId : ''
  if (!turnId || turnId.length > 200) throw createError({ statusCode: 400, statusMessage: 'Bad turn id' })
  try {
    // Scoped to the caller: a turn id that is someone else's simply finds nothing.
    return await resumeBuildJob(serviceRoleClient(), userId, turnId)
  } catch (err) {
    console.error('[widget-build] resume failed', turnId, err)
    throw createError({ statusCode: 500, statusMessage: 'Could not resume the build' })
  }
})
