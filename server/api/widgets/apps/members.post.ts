// POST /api/widgets/apps/members { lineageId, target, op?, userId?, role?, status?, limit? }
//
//   op 'list' (default)  `ctx.app.members()` — the ACTIVE members, public profile
//                        shape only (id, username, name, avatar, role, joinedAt).
//   op 'setRole'         deployer only: member ↔ admin.
//   op 'setStatus'       deployer only: active / pending / banned.
//
// The deployer can never demote or ban themselves: their `owner` row is what makes
// every other check on the deployment true, and a UI mis-click must not be able to
// lock an author out of their own app.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appStringField, appTargetField, readAppBody, resolveAppDeployment } from '../../../utils/widgetApps/appRoutes'
import { appTable } from '../../../utils/widgetApps/deployments'
import type { MemberRow } from '../../../utils/widgetApps/deployService'
import { requireUserId } from '../../../utils/requestUser'

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const SETTABLE_ROLES = new Set<MemberRow['role']>(['member', 'admin'])
const SETTABLE_STATUSES = new Set<MemberRow['status']>(['active', 'pending', 'banned'])

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use this app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const target = appTargetField(body)
  const op = body.op === undefined ? 'list' : body.op
  if (op !== 'list' && op !== 'setRole' && op !== 'setStatus') {
    throw createError({ statusCode: 400, statusMessage: "op must be 'list', 'setRole' or 'setStatus'" })
  }

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await resolveAppDeployment(supabase, lineageId, target, userId)
  if (!deployment || deployment.status === 'removed') return { ok: true, members: [] }
  const members = appTable<MemberRow>(supabase, 'widget_app_members')

  if (op === 'list') {
    const requested = typeof body.limit === 'number' && Number.isFinite(body.limit) ? Math.floor(body.limit) : DEFAULT_LIMIT
    const limit = Math.min(MAX_LIMIT, Math.max(1, requested))
    const { data, error } = await members
      .select('user_id, role, status, joined_at')
      .eq('deployment_id', deployment.id)
      .eq('status', 'active')
      .order('joined_at', { ascending: true })
      .limit(limit)
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read members' })
    const rows = (data ?? []) as MemberRow[]
    const ids = rows.map((r) => r.user_id)
    const profiles = new Map<string, { username: string | null; display_name: string | null; avatar_url: string | null }>()
    if (ids.length) {
      const { data: profileRows } = await supabase.from('profiles').select('id, username, display_name, avatar_url').in('id', ids)
      for (const p of profileRows ?? []) profiles.set(p.id, p)
    }
    return {
      ok: true,
      members: rows.map((r) => {
        const p = profiles.get(r.user_id)
        return {
          id: r.user_id,
          username: p?.username ?? null,
          name: p?.display_name ?? null,
          avatarUrl: p?.avatar_url ?? null,
          role: r.role,
          joinedAt: r.joined_at ?? null
        }
      })
    }
  }

  // ---- owner ops --------------------------------------------------------------
  if (deployment.deployer_id !== userId) throw createError({ statusCode: 403, statusMessage: 'Only the deployer can manage members' })
  const subject = appStringField(body, 'userId')
  if (subject === userId) throw createError({ statusCode: 400, statusMessage: 'You cannot change your own membership' })
  const patch: Partial<MemberRow> = { updated_at: new Date().toISOString() }
  if (op === 'setRole') {
    const role = body.role
    if (typeof role !== 'string' || !SETTABLE_ROLES.has(role as MemberRow['role'])) {
      throw createError({ statusCode: 400, statusMessage: "role must be 'member' or 'admin'" })
    }
    patch.role = role as MemberRow['role']
  } else {
    const status = body.status
    if (typeof status !== 'string' || !SETTABLE_STATUSES.has(status as MemberRow['status'])) {
      throw createError({ statusCode: 400, statusMessage: "status must be 'active', 'pending' or 'banned'" })
    }
    patch.status = status as MemberRow['status']
  }
  const { data, error } = await members
    .update(patch)
    .eq('deployment_id', deployment.id)
    .eq('user_id', subject)
    .neq('role', 'owner')
    .select('user_id, role, status')
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not update the member' })
  const updated = (data as MemberRow[] | null)?.[0]
  if (!updated) throw createError({ statusCode: 404, statusMessage: 'No such member' })
  return { ok: true, member: { id: updated.user_id, role: updated.role, status: updated.status } }
})
