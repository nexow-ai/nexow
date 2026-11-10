// POST /_wa/db — `ctx.db.*` for a widget backend: insert / get / find / update /
// delete / count over ONE declared collection of the calling deployment.
//
// Body: `{ op, collection, data | id | query | patch | where }` (the shape ctx.mjs
// sends). The gate (waAuth) has already established that `collection` is declared
// in the manifest and is not a reserved `_` collection; this route only has to
// bound the document and the query, and map the row-cap refusal to a code.
//
// `update` is get + shallow merge + put rather than a SQL-side merge so the row cap
// and the document bound are enforced on the merged result the same way they are
// on an insert — one write path, one set of limits.
//
// A successful write pings the Data tab (see pingRowsChanged): widget_app_rows is not in
// the realtime publication, on purpose.

import { defineEventHandler } from 'h3'
import { deploymentLimits } from '../../utils/widgetApps/deployments'
import { pingRowsChanged } from '../../utils/widgetApps/realtimePublish'
import {
  countAppRows,
  deleteAppRow,
  findAppRows,
  getAppRow,
  parseAppRowQuery,
  parseAppRowWhere,
  putAppRow,
  requireRowDoc,
  requireRowId
} from '../../utils/widgetApps/rows'
import { WaRefusal, defineWaRoute } from '../../utils/widgetApps/waAuth'

export default defineEventHandler(defineWaRoute('db', async ({ body, deployment, payload, supabase }, event) => {
  const collection = String(body.collection)
  const rowCap = deploymentLimits(deployment).rows
  const base = { deploymentId: deployment.id, collection }

  switch (body.op) {
    case 'insert': {
      const data = requireRowDoc(body.data)
      // A caller-supplied id makes an insert an upsert by that key (idempotent
      // writes from a job that re-runs); otherwise the platform mints one.
      const id = typeof data.id === 'string' && data.id ? requireRowId(data.id) : crypto.randomUUID()
      const row = await putAppRow(supabase, { ...base, id, data, createdBy: payload.c, rowCap })
      pingRowsChanged(deployment.id, event)
      return row
    }
    case 'get':
      return getAppRow(supabase, deployment.id, collection, requireRowId(body.id))
    case 'find':
      return findAppRows(supabase, deployment.id, collection, parseAppRowQuery(body.query))
    case 'update': {
      const id = requireRowId(body.id)
      const patch = requireRowDoc(body.patch, 'patch')
      const current = await getAppRow(supabase, deployment.id, collection, id)
      if (!current) throw new WaRefusal(200, `no row "${id}" in "${collection}"`, 'notFound')
      const merged = requireRowDoc({ ...current, ...patch, id })
      const row = await putAppRow(supabase, { ...base, id, data: merged, createdBy: payload.c, rowCap })
      pingRowsChanged(deployment.id, event)
      return row
    }
    case 'delete': {
      const deleted = await deleteAppRow(supabase, deployment.id, collection, requireRowId(body.id))
      if (deleted) pingRowsChanged(deployment.id, event)
      return { deleted }
    }
    case 'count':
      return countAppRows(supabase, deployment.id, collection, parseAppRowWhere(body.where))
    default:
      throw new WaRefusal(200, `unknown db op "${String(body.op)}"`, 'badRequest')
  }
}))
