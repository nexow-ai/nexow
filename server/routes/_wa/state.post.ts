// POST /_wa/state — `ctx.state.get(key)` / `ctx.state.set(key, value)`.
//
// One JSON value per (deployment, key) in the reserved `_state` collection; the
// prelude defaults the key to the running handler's name so a job's state is its
// own. The collection is hard-coded here and refused by the db route, which is
// what makes it reserved: there is no body field that could point this at a
// declared collection, and no db op that reaches `_state`.
//
// Values are stored wrapped (`{ value }`) because a state value may be a scalar or
// null and the row document must stay a JSON object.

import { defineEventHandler } from 'h3'
import { STATE_COLLECTION } from '~/widgets/apps/manifest'
import { deploymentLimits } from '../../utils/widgetApps/deployments'
import { ROW_MAX_BYTES, getAppRow, putAppRow } from '../../utils/widgetApps/rows'
import { WaRefusal, defineWaRoute } from '../../utils/widgetApps/waAuth'

const KEY_MAX_CHARS = 128

function requireStateKey(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > KEY_MAX_CHARS) {
    throw new WaRefusal(200, `state key must be a string of 1–${KEY_MAX_CHARS} characters`, 'badRequest')
  }
  return value
}

export default defineEventHandler(defineWaRoute('state', async ({ body, deployment, supabase }) => {
  const key = requireStateKey(body.key)
  switch (body.op) {
    case 'get': {
      const row = await getAppRow(supabase, deployment.id, STATE_COLLECTION, key)
      return row && 'value' in row ? row.value : null
    }
    case 'set': {
      const value = body.value === undefined ? null : body.value
      let size: number
      try {
        size = JSON.stringify(value).length
      } catch {
        throw new WaRefusal(200, 'state value is not JSON-serialisable', 'badRequest')
      }
      if (size > ROW_MAX_BYTES) throw new WaRefusal(200, `state value exceeds ${ROW_MAX_BYTES} bytes`, 'rowTooLarge')
      await putAppRow(supabase, {
        deploymentId: deployment.id,
        collection: STATE_COLLECTION,
        id: key,
        data: { value },
        createdBy: null,
        rowCap: deploymentLimits(deployment).rows
      })
      return { key }
    }
    default:
      throw new WaRefusal(200, `unknown state op "${String(body.op)}"`, 'badRequest')
  }
}))
