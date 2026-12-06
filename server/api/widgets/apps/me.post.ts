// POST /api/widgets/apps/me { lineageId, target }
//
// `ctx.app.me()`: the caller's membership of the target deployment, joined to
// their public profile — or null when they are not a member. The deployer always
// has an `owner` row (deploy writes it), so "am I the owner" is answered here too.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appStringField, appTargetField, readAppBody, resolveAppDeployment } from '../../../utils/widgetApps/appRoutes'
import { appTable } from '../../../utils/widgetApps/deployments'
import type { MemberRow } from '../../../utils/widgetApps/deployService'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use this app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const target = appTargetField(body)
  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await resolveAppDeployment(supabase, lineageId, target, userId)
  if (!deployment || deployment.status === 'removed') return { member: null }

  const { data: member } = await appTable<MemberRow>(supabase, 'widget_app_members')
    .select('role, status, joined_at')
    .eq('deployment_id', deployment.id)
    .eq('user_id', userId)
    .maybeSingle()
  if (!member) return { member: null }
  const row = member as Pick<MemberRow, 'role' | 'status' | 'joined_at'>
  const { data: profile } = await supabase.from('profiles').select('username, display_name, avatar_url').eq('id', userId).maybeSingle()
  return {
    member: {
      id: userId,
      username: profile?.username ?? null,
      name: profile?.display_name ?? null,
      avatarUrl: profile?.avatar_url ?? null,
      role: row.role,
      status: row.status,
      joinedAt: row.joined_at ?? null
    }
  }
})
