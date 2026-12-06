// POST /api/widgets/apps/runJob { lineageId, name }
//
// "Run now" from the workbench. Takes the same lease the sweep takes (claimAppJob
// without `requireDue`: a paused or not-yet-due job is exactly what an author
// wants to test) and runs through the same runJobNow, so a manual run records and
// settles exactly like a scheduled one. Pressed while the scheduler is mid-run on
// the job it answers 409 rather than running it twice.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appCloudflareEnv, appStringField, readAppBody, requireOwnDeployment } from '../../../utils/widgetApps/appRoutes'
import { appTable, type JobRow } from '../../../utils/widgetApps/deployments'
import { claimAppJob, releaseAppJob, runJobNow } from '../../../utils/widgetApps/jobRunner'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to run app jobs')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const name = appStringField(body, 'name', 64)

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await requireOwnDeployment(supabase, lineageId, userId)
  if (deployment.status !== 'active' && deployment.status !== 'paused') {
    throw createError({ statusCode: 409, statusMessage: 'This app is not deployed' })
  }
  const { data } = await appTable<JobRow>(supabase, 'widget_app_jobs')
    .select('*')
    .eq('deployment_id', deployment.id)
    .eq('name', name)
    .maybeSingle()
  const job = data as JobRow | null
  if (!job) throw createError({ statusCode: 404, statusMessage: 'No such job' })

  const attempts = await claimAppJob(supabase, job, { nowIso: new Date().toISOString() })
  if (attempts === null) {
    throw createError({ statusCode: 409, statusMessage: 'This job is already running — try again in a moment' })
  }
  try {
    const result = await runJobNow({ supabase, env: appCloudflareEnv(event), deployment, job: { ...job, attempts }, event })
    return { ok: result.status === 'ok', status: result.status, durationMs: result.durationMs, logs: result.logs, error: result.error }
  } catch (err) {
    await releaseAppJob(supabase, job)
    throw err
  }
})
