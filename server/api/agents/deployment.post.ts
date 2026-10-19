// Operations on an existing agent deployment: pause / resume / run-now / undeploy.
// All writes go through the service role (the table is owner-read-only); ownership
// is checked explicitly per call.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { validateAgentDeploySpec } from '../../../app/agents/deployContract'

type Op = 'pause' | 'resume' | 'undeploy' | 'run-now'
const OPS: Op[] = ['pause', 'resume', 'undeploy', 'run-now']

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to manage agent deployments' })
  const userId = authUserId(user)

  const body = await readBody<{ agentId?: string, op?: string }>(event)
  const agentId = typeof body?.agentId === 'string' ? body.agentId.trim() : ''
  const op = OPS.includes(body?.op as Op) ? (body!.op as Op) : null
  if (!agentId || !op) {
    throw createError({ statusCode: 400, statusMessage: 'agentId and op (pause|resume|undeploy|run-now) are required' })
  }

  const db = serviceRoleClient()
  const { data: row, error: readError } = await db
    .from('agent_deployments')
    .select('*')
    .eq('id', agentId)
    .eq('user_id', userId)
    .maybeSingle()
  if (readError) throw createError({ statusCode: 500, statusMessage: 'Could not read the deployment' })
  if (!row) throw createError({ statusCode: 404, statusMessage: 'This agent is not deployed' })

  if (op === 'undeploy') {
    const { error } = await db.from('agent_deployments').delete().eq('id', agentId).eq('user_id', userId)
    if (error) throw createError({ statusCode: 500, statusMessage: `Undeploy failed: ${error.message}` })
    return { ok: true }
  }

  if (op === 'pause') {
    const { error } = await db
      .from('agent_deployments')
      .update({ enabled: false, pause_reason: 'user', manual_requested: false })
      .eq('id', agentId)
    if (error) throw createError({ statusCode: 500, statusMessage: `Pause failed: ${error.message}` })
    return { ok: true }
  }

  // resume / run-now need the cadence from the stored snapshot.
  const validated = validateAgentDeploySpec(row.snapshot)
  const cadence = validated.ok ? validated.spec.cadence : 'manual'

  if (op === 'resume') {
    const { error } = await db
      .from('agent_deployments')
      .update({
        enabled: true,
        pause_reason: null,
        attempts: 0,
        lease_until: null,
        // A resumed schedule fires promptly; manual cadence keeps waiting for run-now.
        next_run_at: cadence === 'manual' ? null : new Date().toISOString()
      })
      .eq('id', agentId)
    if (error) throw createError({ statusCode: 500, statusMessage: `Resume failed: ${error.message}` })
    return { ok: true }
  }

  // run-now
  // Migrated: the widget app runs in its place now; a legacy run would spend
  // credits on a loop the user no longer sees. Point the caller at the widget.
  if (row.migrated_to) {
    throw createError({
      statusCode: 409,
      statusMessage: 'This agent was converted to a widget app — run it from there',
      data: { reason: 'migrated', widgetId: row.migrated_to }
    })
  }
  if (!row.enabled) {
    throw createError({ statusCode: 400, statusMessage: 'Resume this agent before running it' })
  }
  const { error } = await db
    .from('agent_deployments')
    .update({ next_run_at: new Date().toISOString(), manual_requested: true })
    .eq('id', agentId)
  if (error) throw createError({ statusCode: 500, statusMessage: `Run-now failed: ${error.message}` })
  return { ok: true }
})
