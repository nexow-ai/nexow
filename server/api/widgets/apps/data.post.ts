// POST /api/widgets/apps/data { lineageId, op: 'put' | 'delete', collection, id, data? }
//
// The Data tab's edit path: the DEPLOYER editing rows of their own deployment by
// hand. Writes go through the same service-role RPCs the backend's `ctx.db` uses
// (`widget_app_rows_put` / `_delete`), so the row cap and the tombstone discipline
// are enforced in one place. The `_state` collection (ctx.state) is reserved and
// not editable here: a hand-edited state blob is how a backend wakes up to a shape
// it never wrote.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { NAME_RE, RESERVED_COLLECTION_PREFIX } from '~/widgets/apps/manifest'
import { appStringField, readAppBody, requireOwnDeployment } from '../../../utils/widgetApps/appRoutes'
import { deploymentLimits } from '../../../utils/widgetApps/deployments'
import { ROW_ID_MAX_CHARS, ROW_MAX_BYTES, deleteAppRow, putAppRow } from '../../../utils/widgetApps/rows'
import { WaRefusal } from '../../../utils/widgetApps/waAuth'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to edit app data')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const op = body.op
  if (op !== 'put' && op !== 'delete') throw createError({ statusCode: 400, statusMessage: "op must be 'put' or 'delete'" })
  const collection = appStringField(body, 'collection', 64)
  if (!NAME_RE.test(collection) || collection.startsWith(RESERVED_COLLECTION_PREFIX)) {
    throw createError({ statusCode: 400, statusMessage: 'That collection cannot be edited here' })
  }
  const id = appStringField(body, 'id', ROW_ID_MAX_CHARS)

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await requireOwnDeployment(supabase, lineageId, userId)
  if (!deployment.manifest.collections?.[collection]) {
    throw createError({ statusCode: 404, statusMessage: `app.json declares no collection named ${collection}` })
  }

  // The same helpers `ctx.db` goes through (server/utils/widgetApps/rows.ts), so
  // a hand edit and a backend write obey one row cap and one tombstone rule.
  if (op === 'delete') {
    try {
      return { ok: await deleteAppRow(supabase, deployment.id, collection, id) }
    } catch (err) {
      throw createError({ statusCode: 500, statusMessage: err instanceof Error ? err.message : 'Could not delete the row' })
    }
  }

  const data = body.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw createError({ statusCode: 400, statusMessage: 'data must be a JSON object' })
  }
  if (JSON.stringify(data).length > ROW_MAX_BYTES) {
    throw createError({ statusCode: 413, statusMessage: `That row is too large (${ROW_MAX_BYTES / 1024} KB limit)` })
  }
  try {
    const row = await putAppRow(supabase, {
      deploymentId: deployment.id,
      collection,
      id,
      data: data as Record<string, unknown>,
      createdBy: userId,
      rowCap: deploymentLimits(deployment).rows
    })
    return { ok: true, row }
  } catch (err) {
    if (err instanceof WaRefusal && err.code === 'rowCap') return { ok: false, error: 'rowCap' }
    throw createError({ statusCode: 500, statusMessage: err instanceof Error ? err.message : 'Could not store the row' })
  }
})
