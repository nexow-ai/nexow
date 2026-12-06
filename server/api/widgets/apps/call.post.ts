// POST /api/widgets/apps/call { lineageId, target, name, input }
//
// `ctx.backend.call(name, input)` from a widget's frontend. The host made this
// request with the viewer's session, so the caller is always a signed-in account;
// the route's `auth` tier then decides whether THIS account may call it.
//
// The frontend contract resolves `null` for environmental states (nothing deployed,
// tier not met): those are `{ ok:true, result:null, reason }`, so a widget on a
// canvas whose backend is paused renders its empty state instead of an error
// toast. A route that does not exist in the manifest is a PROGRAM error — the
// author's frontend and backend disagree — answered `{ ok: false, error }` so the
// call rejects with that message and the Logs tab shows it.
//
// Only failed api runs are persisted (`recordRun` on error): a successful call is
// the common case and a run row per click would drown the timeline.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appAuthSatisfied, appCloudflareEnv, appRoleOf, appStringField, appTargetField, appUsernameOf, readAppBody, resolveAppDeployment } from '../../../utils/widgetApps/appRoutes'
import { invokeDeployment, recordRun, runStatusOf } from '../../../utils/widgetApps/deployments'
import { activityInvocationDetails, logWidgetActivity, type WidgetActivityInput } from '../../../utils/widgetActivity'
import { bumpAppUsage } from '../../../utils/widgetApps/usage'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to call this app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const target = appTargetField(body)
  const name = appStringField(body, 'name', 64)
  const input = body.input === undefined ? null : body.input

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await resolveAppDeployment(supabase, lineageId, target, userId)
  if (!deployment || deployment.status !== 'active') return { ok: true, result: null, reason: 'notDeployed' }

  // One row per call in the widget's Stats tab, filed under the DEPLOYER: an installer's
  // calls to the author's backend are the author's traffic.
  const logCall = (status: 'ok' | 'error' | 'timeout' | 'refused', extra: Partial<WidgetActivityInput> = {}) =>
    logWidgetActivity({
      userId: deployment.deployer_id,
      widgetId: deployment.widget_id,
      lineageId: deployment.lineage_id,
      deploymentId: deployment.id,
      category: 'backend',
      kind: 'call',
      name,
      status,
      ...extra
    }, { event })

  const route = deployment.manifest.api?.[name]
  // A program error, answered in the contract shape: the sandbox bridge reads
  // `{ ok: false, error }` and rejects ctx.backend.call with that message, while an
  // HTTP error page reads as "backend unreachable" and hides the typo from the author.
  if (!route) {
    logCall('error', { summary: `unknown route '${name}'`, caller: { id: userId } })
    return { ok: false, error: `unknown route '${name}' — declare it in app.json api` }
  }

  const role = await appRoleOf(supabase, deployment.id, userId)
  if (!appAuthSatisfied(route.auth, role)) {
    logCall('refused', { summary: 'forbidden', caller: { id: userId, role }, details: { auth: route.auth } })
    return { ok: true, result: null, reason: 'forbidden' }
  }

  const username = await appUsernameOf(supabase, userId)
  const caller = { id: userId, username, role }
  // A public GET reads `req.query`, so the same handler answers both this call and a
  // plain HTTP request. `body` stays for handlers already reading the input there.
  const query = route.method === 'GET' && input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const startedAt = new Date().toISOString()
  const { envelope, durationMs, token } = await invokeDeployment({
    supabase,
    env: appCloudflareEnv(event),
    deployment,
    kind: 'api',
    name,
    trigger: 'api',
    caller,
    call: { method: route.method, route: name, query, body: input, caller },
    input
  })
  void bumpAppUsage(supabase, deployment.id, 'api', envelope)
  logCall(runStatusOf(envelope), {
    invocationId: token.j,
    durationMs,
    waCalls: envelope.usage.waCalls,
    caller,
    summary: envelope.ok ? null : envelope.error?.message ?? 'error',
    details: activityInvocationDetails({ method: route.method, input }, envelope)
  })
  if (envelope.ok) return { ok: true, result: envelope.result ?? null }

  await recordRun(supabase, {
    id: token.j,
    deployment_id: deployment.id,
    deployer_id: deployment.deployer_id,
    trigger: 'api',
    name,
    status: runStatusOf(envelope),
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    duration_ms: durationMs,
    wa_calls: envelope.usage.waCalls,
    logs: envelope.logs,
    error: envelope.error?.message ?? 'error',
    caller_id: userId
  })
  return { ok: false, error: envelope.error?.message ?? 'error' }
})
