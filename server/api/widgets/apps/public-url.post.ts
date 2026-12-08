// POST /api/widgets/apps/public-url { lineageId, own? }
//
// The path an app's public routes are served under — `/<deployer username>/apps/<slug>` — for
// the deployment this copy talks to (its own with `own: true`, else the canonical one). The
// bridge prefixes the host's origin and hands it to ctx.app.target().publicUrl.
//
// A widget runs on a sandbox origin, so a link it built from location.origin pointed at the
// sandbox host: seen on x-dev, a "share this API" widget offered a URL that answered nothing.
// `{ path: null }` when there is no deployment or its deployer has no username yet.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appStringField, appUsernameOf, readAppBody } from '../../../utils/widgetApps/appRoutes'
import { loadCanonicalDeployment, loadDeploymentFor } from '../../../utils/widgetApps/deployments'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use this app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const supabase = serverSupabaseServiceRole<Database>(event)
  const row = body.own === true
    ? await loadDeploymentFor(supabase, lineageId, userId)
    : await loadCanonicalDeployment(supabase, lineageId)
  if (!row || row.status === 'removed') return { path: null }
  const username = await appUsernameOf(supabase, row.deployer_id)
  return { path: username ? `/${encodeURIComponent(username)}/apps/${encodeURIComponent(row.slug)}` : null }
})
