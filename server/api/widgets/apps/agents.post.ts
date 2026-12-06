// POST /api/widgets/apps/agents { lineageId, agent, op: 'run' | 'clearMemory' }
//
// The Agents tab's actions on one declared agent (app.json `agents`), owner-only.
//
//   run          Run it now. A scheduled agent runs through its job (`agent:<key>`) under
//                the same lease the sweep takes, exactly like the Backend tab's Run now, so
//                a manual run can never overlap a scheduled one. An unscheduled agent is
//                invoked the same way, as a one-off job: the deployed prelude turns it into
//                the `/_wa/ai/agent` call that runs it and records its run.
//   clearMemory  Forget what it remembered (its `_agents` row).

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { AGENT_MEMORY_COLLECTION, NAME_RE, agentJobName } from '~/widgets/apps/manifest'
import { appCloudflareEnv, appStringField, readAppBody, requireOwnDeployment } from '../../../utils/widgetApps/appRoutes'
import { appTable, invokeDeployment, type JobRow } from '../../../utils/widgetApps/deployments'
import { claimAppJob, releaseAppJob, runJobNow } from '../../../utils/widgetApps/jobRunner'
import { deleteAppRow } from '../../../utils/widgetApps/rows'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to run app agents')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const agent = appStringField(body, 'agent', 48)
  if (!NAME_RE.test(agent)) throw createError({ statusCode: 400, statusMessage: 'Not an agent name' })
  const op = body.op

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await requireOwnDeployment(supabase, lineageId, userId)
  const spec = deployment.manifest.agents?.[agent]
  if (!spec) throw createError({ statusCode: 404, statusMessage: 'This app declares no such agent' })

  if (op === 'clearMemory') {
    await deleteAppRow(supabase, deployment.id, AGENT_MEMORY_COLLECTION, agent)
    return { ok: true }
  }
  if (op !== 'run') throw createError({ statusCode: 400, statusMessage: 'op must be run or clearMemory' })
  if (deployment.status !== 'active' && deployment.status !== 'paused') {
    throw createError({ statusCode: 409, statusMessage: 'This app is not deployed' })
  }

  const env = appCloudflareEnv(event)
  const name = agentJobName(agent)
  const { data } = await appTable<JobRow>(supabase, 'widget_app_jobs')
    .select('*')
    .eq('deployment_id', deployment.id)
    .eq('name', name)
    .maybeSingle()
  const job = data as JobRow | null
  if (job) {
    const attempts = await claimAppJob(supabase, job, { nowIso: new Date().toISOString() })
    if (attempts === null) throw createError({ statusCode: 409, statusMessage: 'This agent is already running — try again in a moment' })
    try {
      const result = await runJobNow({ supabase, env, deployment, job: { ...job, attempts }, event })
      return { ok: result.status === 'ok', status: result.status, durationMs: result.durationMs, error: result.error }
    } catch (err) {
      await releaseAppJob(supabase, job)
      throw err
    }
  }

  const { envelope, durationMs } = await invokeDeployment({
    supabase,
    env,
    deployment,
    kind: 'job',
    name,
    trigger: 'test',
    caller: { id: userId, role: 'owner' }
  })
  return {
    ok: envelope.ok,
    status: envelope.ok ? 'ok' : envelope.error?.message === 'timeout' ? 'timeout' : 'error',
    durationMs,
    error: envelope.ok ? null : envelope.error?.message ?? 'error'
  }
})
