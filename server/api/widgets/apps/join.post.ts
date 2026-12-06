// POST /api/widgets/apps/join { lineageId, target }
//
// `ctx.app.join()`. The membership rule (`membership.join`: open / approval /
// invite / closed) is enforced by the `widget_app_join` RPC, which runs as the
// CALLER — `auth.uid()` is who joins — so this route uses the RLS-as-caller
// client rather than the service role. The deployment is still resolved with the
// service role: that read is a lookup, not a grant.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { requestClient, requireUserId } from '../../../utils/requestUser'
import { appStringField, appTargetField, readAppBody, resolveAppDeployment } from '../../../utils/widgetApps/appRoutes'
import { appRpc } from '../../../utils/widgetApps/deployments'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to join this app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const target = appTargetField(body)
  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await resolveAppDeployment(supabase, lineageId, target, userId)
  if (!deployment || deployment.status !== 'active') return { ok: false, reason: 'notDeployed' }

  const asCaller = await requestClient(event)
  const { data, error } = await appRpc(asCaller, 'widget_app_join', { p_deployment: deployment.id })
  // The RPC raises exact strings ('notDeployed', 'banned', 'joinClosed') the client
  // maps to i18n; anything else is a database message and is reported as such.
  if (error) return { ok: false, reason: error.message }
  const answer = (data ?? null) as { role?: string; status?: string } | null
  if (!answer || typeof answer.role !== 'string') return { ok: false, reason: 'refused' }
  return { ok: true, role: answer.role, status: answer.status ?? 'active' }
})
