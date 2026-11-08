// POST /_wa/glance — `ctx.glance.set(payload)` / `ctx.glance.clear()` from a
// deployed backend: the summary the DEPLOYER's native home screen widget shows
// for the widget this deployment serves. Same validation and storage as the
// frontend's POST /api/widgets/glance (server/utils/widgetGlance.ts). From a
// job, this is how a widget whose data comes from the network (prices,
// markets, weather) stays current on the home screen with nobody opening it.

import { defineEventHandler } from 'h3'
import { WaRefusal, defineWaRoute } from '../../utils/widgetApps/waAuth'
import { writeWidgetGlance } from '../../utils/widgetGlance'

export default defineEventHandler(defineWaRoute('glance', async ({ body, deployment, supabase }) => {
  if (!deployment.widget_id) {
    throw new WaRefusal(200, 'this deployment serves no widget of yours to show a glance for', 'badRequest')
  }
  try {
    const result = await writeWidgetGlance(supabase, deployment.deployer_id, deployment.widget_id, body.glance ?? null)
    return { changed: result.changed }
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode
    const message = (err as { statusMessage?: string }).statusMessage ?? String(err)
    throw new WaRefusal(200, message, status === 400 ? 'badRequest' : status === 404 ? 'notFound' : 'dbError')
  }
}))
