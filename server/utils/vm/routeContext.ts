// Shared guards for the /api/vms/* routes: authenticate, build the service deps, and
// enforce the three preconditions on a launch — the engine is on, the acceptable-use
// terms are accepted, and the account is within its tier's concurrent-VM and size caps.
// Mirrors server/utils/webEmbedAccess.ts (402 { error: 'plan_required', ... }) and
// requireAppUser.

import type { H3Event } from 'h3'
import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { requestUserId } from '../requestUser'
import { readAccountTier } from '../accountTier'
import { readVmConfig } from './config'
import type { VmServiceDeps } from './service'
import { maxConcurrentVms, vmSizeAllowed } from '~/billing/vmTiers'
import { VM_TERMS_VERSION } from '~/widgets/vm/terms'
import type { VmSize } from '~/widgets/vm/types'

export async function requireVmUser(event: H3Event, action: string): Promise<string> {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: `Sign in to ${action}` })
  return userId
}

/** The Cloudflare env bag on a request (undefined off Workers). */
export function vmEnvBag(event: H3Event): Record<string, unknown> | undefined {
  return (event.context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env
}

export function vmDeps(event: H3Event): VmServiceDeps {
  return { supabase: serverSupabaseServiceRole<Database>(event), env: vmEnvBag(event) }
}

/** 503 when the VM engine is switched off for this deployment. */
export function requireVmEngine(event: H3Event): void {
  if (!readVmConfig(vmEnvBag(event)).engineOn) {
    throw createError({ statusCode: 503, statusMessage: 'Virtual machines are not available on this deployment' })
  }
}

/** 403 { error: 'terms_required' } until the account has accepted the current VM terms. */
export async function requireVmTerms(deps: VmServiceDeps, userId: string): Promise<void> {
  const { data } = await deps.supabase
    .from('credit_accounts')
    .select('vm_terms_version')
    .eq('user_id', userId)
    .maybeSingle()
  if (!data || (data.vm_terms_version ?? 0) < VM_TERMS_VERSION) {
    throw createError({
      statusCode: 403,
      statusMessage: 'terms_required',
      data: { error: 'terms_required', version: VM_TERMS_VERSION }
    })
  }
}

/** 402 { error: 'plan_required' } when the account's tier can't launch this size, or is
 *  already at its concurrent-VM cap. */
export async function requireVmLaunchAllowed(deps: VmServiceDeps, userId: string, size: VmSize): Promise<void> {
  const tier = await readAccountTier(deps.supabase, userId)
  if (!vmSizeAllowed(tier, size)) {
    throw createError({
      statusCode: 402,
      statusMessage: 'plan_required',
      data: { error: 'plan_required', reason: 'size', tier, size }
    })
  }
  const { count, error } = await deps.supabase
    .from('virtual_machines')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .neq('status', 'removed')
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not check your PC count' })
  const cap = maxConcurrentVms(tier)
  if ((count ?? 0) >= cap) {
    throw createError({
      statusCode: 402,
      statusMessage: 'plan_required',
      data: { error: 'plan_required', reason: 'concurrent', tier, cap }
    })
  }
}
