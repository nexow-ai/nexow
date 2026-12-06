// POST /api/widgets/apps/undeploy { lineageId }
//
// Take the caller's own deployment of a lineage down. The row lingers as
// `removed` for a day so the sweep's reaper can retry the script DELETE if the
// engine call here failed — an orphan script is the one outcome to avoid.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appCloudflareEnv, appStringField, readAppBody } from '../../../utils/widgetApps/appRoutes'
import { undeployWidgetApp } from '../../../utils/widgetApps/deployService'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to undeploy an app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const supabase = serverSupabaseServiceRole<Database>(event)
  const result = await undeployWidgetApp({ event, supabase, env: appCloudflareEnv(event), userId, lineageId })
  return result.ok ? { ok: true } : { ok: false, reason: result.reason }
})
