// POST /api/widgets/apps/resolve { lineageId }
//
// Which deployment an installed copy of this lineage talks to, and whether it is
// live. The SQL function `widget_app_canonical` is the authority (the marketplace
// originator's deployment when one exists, else the oldest); this route is its
// client for the frontend bridge. Answers `{ deploymentId: null, live: false }`
// rather than an empty body when there is none, so the bridge has one shape.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { appStringField, readAppBody } from '../../../utils/widgetApps/appRoutes'
import { loadCanonicalDeployment } from '../../../utils/widgetApps/deployments'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  await requireUserId(event, 'Sign in to use this app')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const supabase = serverSupabaseServiceRole<Database>(event)
  const row = await loadCanonicalDeployment(supabase, lineageId)
  if (!row || row.status === 'removed') return { deploymentId: null, live: false }
  return { deploymentId: row.id, live: row.status === 'active' }
})
