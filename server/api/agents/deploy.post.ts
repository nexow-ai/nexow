// Deploy (or re-deploy) an agent: validate the snapshot the client built from the
// live doc, enforce the per-plan deployment quota, and upsert the
// agent_deployments row via the service role (the table is owner-read-only).
//
// The snapshot — not the live builder doc — is what scheduled runs execute, so
// re-deploying is the explicit "push my edits live" action. Quota only gates NEW
// deployments; updating an existing one is always allowed.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { AGENT_QUOTAS, DEFAULT_AGENT_QUOTA, validateAgentDeploySpec } from '../../../app/agents/deployContract'
import type { Json } from '../../../app/types/database.types'

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to deploy agents' })
  const userId = authUserId(user)

  const body = await readBody<{ spec?: unknown, paused?: boolean }>(event)
  const validated = validateAgentDeploySpec(body?.spec)
  if (!validated.ok) {
    throw createError({ statusCode: 400, statusMessage: `Invalid agent spec: ${validated.error}` })
  }
  const spec = validated.spec
  // Privacy-mode deactivation restores deployments PAUSED — nothing runs (or
  // spends) until the user explicitly resumes.
  const paused = body?.paused === true

  const db = serviceRoleClient()

  // The PK is the client-minted agent id: make sure an existing row is OURS before
  // upserting over it (an id collision across users must not become a takeover).
  const { data: existing, error: readError } = await db
    .from('agent_deployments')
    .select('id, user_id')
    .eq('id', spec.agentId)
    .maybeSingle()
  if (readError) throw createError({ statusCode: 500, statusMessage: 'Could not read deployments' })
  if (existing && existing.user_id !== userId) {
    throw createError({ statusCode: 403, statusMessage: 'This agent id is not yours' })
  }

  // Quota — new deployments only.
  if (!existing) {
    const [{ data: account }, { count }] = await Promise.all([
      db.from('credit_accounts').select('plan_key').eq('user_id', userId).maybeSingle(),
      db.from('agent_deployments').select('id', { count: 'exact', head: true }).eq('user_id', userId)
    ])
    const planKey = account?.plan_key ?? 'free'
    const limit = AGENT_QUOTAS[planKey] ?? DEFAULT_AGENT_QUOTA
    if ((count ?? 0) >= limit) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Deployed agent limit reached for your plan',
        data: { error: 'agent_quota', limit }
      })
    }
  }

  const { error } = await db.from('agent_deployments').upsert(
    {
      id: spec.agentId,
      user_id: userId,
      snapshot: spec as unknown as Json,
      enabled: !paused,
      pause_reason: paused ? 'user' : null,
      // First run promptly (next sweep minute); manual cadence waits for run-now.
      next_run_at: paused || spec.cadence === 'manual' ? null : new Date().toISOString(),
      attempts: 0,
      manual_requested: false,
      lease_until: null,
      deployed_at: new Date().toISOString()
    },
    { onConflict: 'id' }
  )
  if (error) throw createError({ statusCode: 500, statusMessage: `Deploy failed: ${error.message}` })

  return { deployed: true }
})
