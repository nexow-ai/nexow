// POST /_wa/emit — `ctx.emit(topic, payload)`: a signal onto the deployer's widget
// bus. The row in widget_app_signals IS the delivery (the client replicates the
// table and dispatches onto the bus); nothing else is pushed. Topics are verbatim
// so a converted bot keeps `bot:<id>` and its subscribers keep working.

import { defineEventHandler } from 'h3'
import { EVENT_RE } from '~/widgets/apps/manifest'
import { appTable } from '../../utils/widgetApps/deployments'
import { WaRefusal, defineWaRoute } from '../../utils/widgetApps/waAuth'

/** Signals are pointers, not payloads (the agent emit_signal cap). */
export const EMIT_MAX_PAYLOAD_CHARS = 2000

interface SignalInsert {
  deployment_id: string
  user_id: string
  topic: string
  payload: unknown
  delivery: 'notify' | 'bus'
}

export default defineEventHandler(defineWaRoute('emit', async ({ body, deployment, userId, supabase }) => {
  const topic = typeof body.topic === 'string' ? body.topic : ''
  if (!EVENT_RE.test(topic)) throw new WaRefusal(200, 'topic must be 1–64 characters of letters, digits, ".", ":", "_" or "-"', 'badRequest')
  const payload = body.payload === undefined ? null : body.payload
  let encoded: string
  try {
    encoded = JSON.stringify(payload)
  } catch {
    throw new WaRefusal(200, 'payload is not JSON-serialisable', 'badRequest')
  }
  if (encoded.length > EMIT_MAX_PAYLOAD_CHARS) {
    throw new WaRefusal(200, `payload exceeds ${EMIT_MAX_PAYLOAD_CHARS} characters — emit a pointer, not a report`, 'payloadTooLarge')
  }
  const { error } = await appTable<SignalInsert>(supabase, 'widget_app_signals').insert({
    deployment_id: deployment.id,
    user_id: userId,
    topic,
    payload,
    delivery: 'bus'
  })
  if (error) throw new WaRefusal(200, `signal insert failed: ${error.message}`, 'dbError')
  return { topic }
}))
