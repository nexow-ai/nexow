// Shared pieces of the `/api/widgets/apps/*` routes.
//
// Every route in that folder answers the same questions before doing its own work:
// who is calling (401 when nobody), what the body says (a JSON object, validated by
// hand — these routes carry secrets and inputs, so no field is trusted by shape),
// which deployment a `{ lineageId, target }` pair addresses, and what the caller's
// role on it is. Keeping them here means the tier semantics — `member` means an
// ACTIVE membership, `owner` means the deployer and nobody else — are written once.
//
// Nitro auto-imports every export under server/utils by name, so the names here
// are prefixed `app…` to stay unique across server/**.

import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { RouteAuth } from '~/widgets/apps/manifest'
import { requestUserId } from '../requestUser'
import {
  appRpc,
  loadCanonicalDeployment,
  loadDeploymentFor,
  type DeploymentRow
} from './deployments'
import type { InvocationRole } from './invocationToken'

type Db = SupabaseClient<Database>

export type AppTarget = 'canonical' | 'own'

/** Upper bound on any id-ish string a body may carry (lineage ids, names, slugs). */
export const APP_ID_MAX = 200

/** The caller, or a 401. The message names the action so the client's toast can. */
export async function requireAppUser(event: H3Event, action = 'use widget apps'): Promise<string> {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: `Sign in to ${action}` })
  return userId
}

/** The body as a plain JSON object, or a 400. Arrays and scalars are refused: every
 *  route here reads named fields, and `body.lineageId` on an array is `undefined`
 *  in a way that would read as "missing" rather than "malformed". */
export async function readAppBody(event: H3Event): Promise<Record<string, unknown>> {
  const body = await readBody<unknown>(event).catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createError({ statusCode: 400, statusMessage: 'The request body must be a JSON object' })
  }
  return body as Record<string, unknown>
}

/** A required short string field, trimmed, or a 400 naming the field. */
export function appStringField(body: Record<string, unknown>, field: string, max = APP_ID_MAX): string {
  const raw = body[field]
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value || value.length > max) {
    throw createError({ statusCode: 400, statusMessage: `${field} is required` })
  }
  return value
}

/** `target` defaults to the canonical deployment (what an installed copy talks to). */
export function appTargetField(body: Record<string, unknown>): AppTarget {
  const raw = body.target
  if (raw === undefined || raw === null || raw === 'canonical') return 'canonical'
  if (raw === 'own') return 'own'
  throw createError({ statusCode: 400, statusMessage: "target must be 'canonical' or 'own'" })
}

/** The Cloudflare env bag on a request, when there is one (the engine selector
 *  reads `DISPATCHER` off it). */
export function appCloudflareEnv(event: H3Event): Record<string, unknown> | null {
  const ctx = (event.context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare
  return ctx?.env ?? null
}

/** The deployment a `{ lineageId, target }` pair addresses for this caller, or null
 *  when there is none. `own` is the caller's own row whatever its status (the
 *  workbench wants to see 'failed'); `canonical` is the SQL function's answer. */
export async function resolveAppDeployment(
  supabase: Db,
  lineageId: string,
  target: AppTarget,
  userId: string
): Promise<DeploymentRow | null> {
  return target === 'own'
    ? loadDeploymentFor(supabase, lineageId, userId)
    : loadCanonicalDeployment(supabase, lineageId)
}

/** The caller's own deployment of a lineage, or a 404. Routes that mutate a
 *  deployment (secrets, pause, run-job, data) are deployer-only by construction:
 *  there is no other row they could address. */
export async function requireOwnDeployment(supabase: Db, lineageId: string, userId: string): Promise<DeploymentRow> {
  const row = await loadDeploymentFor(supabase, lineageId, userId)
  if (!row || row.status === 'removed') {
    throw createError({ statusCode: 404, statusMessage: 'You have not deployed this app' })
  }
  return row
}

const ROLES: ReadonlySet<string> = new Set<InvocationRole>(['anon', 'user', 'member', 'admin', 'owner'])

/**
 * The viewer's role on a deployment, as the database sees it (`widget_app_role`):
 * owner for the deployer, admin/member for an ACTIVE membership, user for any
 * other signed-in account, anon otherwise. A failed RPC degrades to the weakest
 * role the viewer can be proven to hold — never upward.
 */
export async function appRoleOf(supabase: Db, deploymentId: string, viewerId: string | null): Promise<InvocationRole> {
  const floor: InvocationRole = viewerId ? 'user' : 'anon'
  const { data, error } = await appRpc(supabase, 'widget_app_role', { p_deployment: deploymentId, p_viewer: viewerId })
  if (error || typeof data !== 'string' || !ROLES.has(data)) return floor
  const role = data as InvocationRole
  // The RPC cannot hand an anonymous viewer a membership, but the floor is kept
  // as the invariant here too: a signed-in viewer is at least `user`.
  if (viewerId && role === 'anon') return 'user'
  return role
}

/** Does a role satisfy a route's `auth` tier? Ordered: owner ⊃ admin ⊃ member ⊃ user ⊃ anon. */
export function appAuthSatisfied(auth: RouteAuth, role: InvocationRole): boolean {
  switch (auth) {
    case 'public': return true
    case 'user': return role !== 'anon'
    case 'member': return role === 'member' || role === 'admin' || role === 'owner'
    case 'owner': return role === 'owner'
    default: return false
  }
}

/** The caller's username, for the `caller` object a backend handler sees. Best-effort:
 *  a missing profile is `null`, never an error. */
export async function appUsernameOf(supabase: Db, userId: string): Promise<string | null> {
  const { data } = await supabase.from('profiles').select('username').eq('id', userId).maybeSingle()
  return data?.username ?? null
}
