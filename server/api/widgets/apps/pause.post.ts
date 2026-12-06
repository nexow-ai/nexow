// POST /api/widgets/apps/pause { lineageId, paused: boolean }
//
// Pause or resume the caller's own deployment. Paused = the script stays uploaded
// (so a resume is instant) but the sweep skips its jobs and every call answers
// `notDeployed`. Resuming clears the failure streak and re-enables jobs the sweep
// auto-paused — the author is saying "try again", on all of it.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appStringField, readAppBody, requireOwnDeployment } from '../../../utils/widgetApps/appRoutes'
import { appTable, forgetDeployment, type DeploymentRow, type JobRow } from '../../../utils/widgetApps/deployments'
import { JOB_APPROVAL_PAUSE } from '../../../utils/widgetApps/holds'
import { logDeploymentLifecycle } from '../../../utils/widgetActivity'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to pause an app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  if (typeof body.paused !== 'boolean') throw createError({ statusCode: 400, statusMessage: 'paused must be a boolean' })
  const paused = body.paused

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await requireOwnDeployment(supabase, lineageId, userId)
  if (deployment.status !== 'active' && deployment.status !== 'paused') {
    throw createError({ statusCode: 409, statusMessage: 'This app is not deployed' })
  }
  const nowIso = new Date().toISOString()
  const deployments = appTable<DeploymentRow>(supabase, 'widget_app_deployments')
  const { error } = await deployments
    .update(
      paused
        ? { status: 'paused', pause_reason: 'user', updated_at: nowIso }
        : { status: 'active', pause_reason: null, consecutive_failures: 0, status_error: null, updated_at: nowIso }
    )
    .eq('id', deployment.id)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not update the app' })
  if (!paused) {
    // Not what is waiting for the owner's approval: resuming an app is not saying yes to that.
    const { data: paused_ } = await appTable<JobRow>(supabase, 'widget_app_jobs')
      .select('name, pause_reason')
      .eq('deployment_id', deployment.id)
      .eq('enabled', false)
    const resumable = ((paused_ ?? []) as Pick<JobRow, 'name' | 'pause_reason'>[]).filter((j) => j.pause_reason !== JOB_APPROVAL_PAUSE).map((j) => j.name)
    if (resumable.length) {
      await appTable<JobRow>(supabase, 'widget_app_jobs')
        .update({ enabled: true, pause_reason: null, consecutive_failures: 0, next_run_at: nowIso })
        .eq('deployment_id', deployment.id)
        .in('name', resumable)
    }
  }
  forgetDeployment(deployment.id)
  logDeploymentLifecycle(deployment, paused ? 'pause' : 'resume', 'ok', null, event, paused ? { reason: 'user' } : undefined)
  return { ok: true, status: paused ? 'paused' : 'active' }
})
