// POST /api/widgets/apps/pause { lineageId, paused: boolean }
//
// Pause or resume the caller's own deployment. Paused = the script stays uploaded
// (so a resume is instant) but the sweep skips its jobs and every call answers
// `notDeployed`. Resuming clears the failure streak and re-enables jobs the sweep
// auto-paused — the author is saying "try again", on all of it.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appStringField, readAppBody, requireAppUser, requireOwnDeployment } from '../../../utils/widgetApps/appRoutes'
import { appTable, forgetDeployment, type DeploymentRow, type JobRow } from '../../../utils/widgetApps/deployments'

export default defineEventHandler(async (event) => {
  const userId = await requireAppUser(event, 'pause an app')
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
    await appTable<JobRow>(supabase, 'widget_app_jobs')
      .update({ enabled: true, pause_reason: null, consecutive_failures: 0, next_run_at: nowIso })
      .eq('deployment_id', deployment.id)
      .eq('enabled', false)
  }
  forgetDeployment(deployment.id)
  return { ok: true, status: paused ? 'paused' : 'active' }
})
