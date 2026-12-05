// POST /api/widgets/apps/approve { lineageId }
//
// The owner's yes to what an automatic deploy held back (see holds.ts): scheduled AI jobs
// start, and routes open to the tier they asked for. No upload: a route's tier is enforced
// here on the platform, from the stored manifest, not by the deployed script.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appStringField, readAppBody, requireOwnDeployment } from '../../../utils/widgetApps/appRoutes'
import { appTable, forgetDeployment, type DeploymentRow, type JobRow } from '../../../utils/widgetApps/deployments'
import { JOB_APPROVAL_PAUSE, openHeldRoutes, type HeldManifest } from '../../../utils/widgetApps/holds'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to approve an app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await requireOwnDeployment(supabase, lineageId, userId)
  const nowIso = new Date().toISOString()

  const { error } = await appTable<DeploymentRow>(supabase, 'widget_app_deployments')
    .update({ manifest: openHeldRoutes(deployment.manifest as HeldManifest), updated_at: nowIso })
    .eq('id', deployment.id)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not update the app' })

  const { error: jobsError } = await appTable<JobRow>(supabase, 'widget_app_jobs')
    .update({ enabled: true, pause_reason: null, consecutive_failures: 0, next_run_at: nowIso })
    .eq('deployment_id', deployment.id)
    .eq('pause_reason', JOB_APPROVAL_PAUSE)
  if (jobsError) throw createError({ statusCode: 500, statusMessage: 'Could not start the app\'s jobs' })

  forgetDeployment(deployment.id)
  return { ok: true }
})
