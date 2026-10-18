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
import { appStringField, readAppBody, requireAppUser, requireOwnDeployment } from '../../../utils/widgetApps/appRoutes'
import { appRpc, deploymentLimits } from '../../../utils/widgetApps/deployments'

const MAX_ROW_ID = 120
const MAX_ROW_CHARS = 16 * 1024

export default defineEventHandler(async (event) => {
  const userId = await requireAppUser(event, 'edit app data')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const op = body.op
  if (op !== 'put' && op !== 'delete') throw createError({ statusCode: 400, statusMessage: "op must be 'put' or 'delete'" })
  const collection = appStringField(body, 'collection', 64)
  if (!NAME_RE.test(collection) || collection.startsWith(RESERVED_COLLECTION_PREFIX)) {
    throw createError({ statusCode: 400, statusMessage: 'That collection cannot be edited here' })
  }
  const id = appStringField(body, 'id', MAX_ROW_ID)

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await requireOwnDeployment(supabase, lineageId, userId)
  if (!deployment.manifest.collections?.[collection]) {
    throw createError({ statusCode: 404, statusMessage: `app.json declares no collection named ${collection}` })
  }

  if (op === 'delete') {
    const { data, error } = await appRpc(supabase, 'widget_app_rows_delete', {
      p_deployment: deployment.id,
      p_collection: collection,
      p_id: id
    })
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not delete the row' })
    return { ok: data !== false }
  }

  const data = body.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw createError({ statusCode: 400, statusMessage: 'data must be a JSON object' })
  }
  if (JSON.stringify(data).length > MAX_ROW_CHARS) {
    throw createError({ statusCode: 413, statusMessage: 'That row is too large (16 KB limit)' })
  }
  const { data: row, error } = await appRpc(supabase, 'widget_app_rows_put', {
    p_deployment: deployment.id,
    p_collection: collection,
    p_id: id,
    p_data: data,
    p_created_by: userId,
    p_row_cap: deploymentLimits(deployment).rows
  })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not store the row' })
  if (row === null || row === undefined) return { ok: false, error: 'rowCap' }
  return { ok: true, row }
})
