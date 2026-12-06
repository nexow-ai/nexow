// POST /api/widgets/apps/deploy { widgetId, versionId? }
//
// Deploy the caller's own backend for a widget. The server reads the tree from
// user_docs itself — the body names a widget and (optionally) a version, never
// code. The deployments row is the lock (see deployService.ts), so a second click
// while an upload is in flight answers 409 rather than uploading twice.
//
// Author-facing refusals (invalid manifest, missing handler, quota) come back as a
// 200 `{ ok:false, reason, message, issues? }` so the workbench can render them
// beside the editor; only "not yours / not found" and the lock are HTTP errors.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appCloudflareEnv, appStringField, readAppBody } from '../../../utils/widgetApps/appRoutes'
import { chooseEngine } from '../../../utils/widgetApps/engine'
import { deployWidgetApp } from '../../../utils/widgetApps/deployService'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to deploy an app')
  const body = await readAppBody(event)
  const widgetId = appStringField(body, 'widgetId')
  const versionId = typeof body.versionId === 'string' && body.versionId.trim() ? body.versionId.trim().slice(0, 200) : null

  // A deploy nobody pressed a button for (a commit). It holds what needs the owner's yes, and
  // on a deployment that cannot run backends says so without leaving a failed row behind.
  const auto = body.auto === true
  const env = appCloudflareEnv(event)
  if (auto && chooseEngine(env) === 'off') {
    return { ok: false, reason: 'engineOff', message: 'Backend hosting is not available on this deployment yet.' }
  }

  const supabase = serverSupabaseServiceRole<Database>(event)
  const result = await deployWidgetApp({
    event,
    supabase,
    env,
    userId,
    widgetId,
    versionId,
    ...(auto ? { holdRisky: true, autoSlug: true } : {})
  })
  if (result.ok) return { ok: true, deployment: result.deployment }
  if (result.reason === 'notFound' || result.reason === 'noVersion' || result.reason === 'deployInProgress') {
    throw createError({ statusCode: result.status, statusMessage: result.message, data: { reason: result.reason } })
  }
  return {
    ok: false,
    reason: result.reason,
    message: result.message,
    ...(result.issues ? { issues: result.issues } : {}),
    ...(result.deployment ? { deployment: result.deployment } : {})
  }
})
