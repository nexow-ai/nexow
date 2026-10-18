// POST /_wa/members — `ctx.members.{list,get,setRole,setStatus}` over the app's
// own membership (widget_app_members), with the member's public profile joined.
//
// Reads are open to every invocation (a route handler answering "who is here"
// is the common case). Writes change who may call the app, so the gate admits
// them only from an owner/admin caller or an unattended job/event trigger; this
// route additionally refuses to touch the deployer's own row (the owner is the
// deployer by construction, not by a role column a backend could edit) and never
// grants `owner` — there is one, and it is not assignable.

import { defineEventHandler } from 'h3'
import { appTable } from '../../utils/widgetApps/deployments'
import { WaRefusal, defineWaRoute } from '../../utils/widgetApps/waAuth'

const LIST_MAX = 200
const LIST_DEFAULT = 50
const ROLES = new Set(['admin', 'member'])
const STATUSES = new Set(['active', 'pending', 'banned', 'left'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface MemberRow {
  deployment_id: string
  user_id: string
  role: 'owner' | 'admin' | 'member'
  status: 'active' | 'pending' | 'banned' | 'left'
  created_at?: string
  updated_at?: string
}

interface ProfileRow {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

export interface AppMember {
  id: string
  username: string | null
  name: string | null
  avatarUrl: string | null
  role: MemberRow['role']
  status: MemberRow['status']
  joinedAt: string | null
}

function requireUserId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new WaRefusal(200, 'userId must be a user uuid', 'badRequest')
  return value
}

async function withProfiles(supabase: Parameters<typeof appTable>[0], rows: MemberRow[]): Promise<AppMember[]> {
  const ids = [...new Set(rows.map((r) => r.user_id))]
  const profiles = new Map<string, ProfileRow>()
  if (ids.length) {
    const { data } = await appTable<ProfileRow>(supabase, 'profiles')
      .select('id, username, display_name, avatar_url')
      .in('id', ids)
    for (const p of (data ?? []) as ProfileRow[]) profiles.set(p.id, p)
  }
  return rows.map((r) => {
    const p = profiles.get(r.user_id)
    return {
      id: r.user_id,
      username: p?.username ?? null,
      name: p?.display_name ?? null,
      avatarUrl: p?.avatar_url ?? null,
      role: r.role,
      status: r.status,
      joinedAt: r.created_at ?? null
    }
  })
}

export default defineEventHandler(defineWaRoute('members', async ({ body, deployment, userId: deployerId, supabase }) => {
  const members = () => appTable<MemberRow>(supabase, 'widget_app_members')

  switch (body.op) {
    case 'list': {
      const limitRaw = Number(body.limit ?? LIST_DEFAULT)
      const limit = Number.isFinite(limitRaw) ? Math.min(LIST_MAX, Math.max(1, Math.floor(limitRaw))) : LIST_DEFAULT
      let q = members().select('deployment_id, user_id, role, status, created_at').eq('deployment_id', deployment.id)
      if (typeof body.status === 'string' && STATUSES.has(body.status)) q = q.eq('status', body.status)
      if (typeof body.role === 'string' && (ROLES.has(body.role) || body.role === 'owner')) q = q.eq('role', body.role)
      const { data, error } = await q.order('created_at', { ascending: true }).limit(limit)
      if (error) throw new WaRefusal(200, `members.list failed: ${error.message}`, 'dbError')
      return withProfiles(supabase, (data ?? []) as MemberRow[])
    }
    case 'get': {
      const id = requireUserId(body.userId)
      const { data, error } = await members()
        .select('deployment_id, user_id, role, status, created_at')
        .eq('deployment_id', deployment.id)
        .eq('user_id', id)
        .maybeSingle()
      if (error) throw new WaRefusal(200, `members.get failed: ${error.message}`, 'dbError')
      if (!data) return null
      return (await withProfiles(supabase, [data as MemberRow]))[0] ?? null
    }
    case 'setRole':
    case 'setStatus': {
      const id = requireUserId(body.userId)
      if (id === deployerId) throw new WaRefusal(200, "the deployer's own membership cannot be changed by the backend", 'forbidden')
      const patch: Partial<MemberRow> = {}
      if (body.op === 'setRole') {
        if (typeof body.role !== 'string' || !ROLES.has(body.role)) throw new WaRefusal(200, 'role must be "admin" or "member"', 'badRequest')
        patch.role = body.role as MemberRow['role']
      } else {
        if (typeof body.status !== 'string' || !STATUSES.has(body.status)) throw new WaRefusal(200, 'status must be active, pending, banned or left', 'badRequest')
        patch.status = body.status as MemberRow['status']
      }
      const { data, error } = await members()
        .update(patch)
        .eq('deployment_id', deployment.id)
        .eq('user_id', id)
        .neq('role', 'owner')
        .select('deployment_id, user_id, role, status, created_at')
        .maybeSingle()
      if (error) throw new WaRefusal(200, `members.${body.op} failed: ${error.message}`, 'dbError')
      if (!data) throw new WaRefusal(200, `user ${id} is not a member of this app`, 'notFound')
      return (await withProfiles(supabase, [data as MemberRow]))[0] ?? null
    }
    default:
      throw new WaRefusal(200, `unknown members op "${String(body.op)}"`, 'badRequest')
  }
}))
