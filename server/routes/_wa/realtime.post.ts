// POST /_wa/realtime — `ctx.realtime.publish(channel, event, payload)`.
//
// The gate has checked the channel is declared with a publish policy the backend
// may use. The wire topic is `widget-app:<deploymentId>:<channel>` — one private
// topic per channel, not per deployment, so a public channel and a members-only
// channel never share a subscription (the Part S reconciliation). The broadcast
// payload is the ENVELOPE the client's decodeAppEvent reads — `{ payload, from,
// at }` — with `from: null` because the backend, not a member, is speaking; a
// bare payload would still deliver but the subscriber would lose `at`.

import { defineEventHandler } from 'h3'
import { appEventEnvelope, publishToChannel, widgetAppRealtimeTopic } from '../../utils/widgetApps/realtimePublish'
import { WaRefusal, defineWaRoute } from '../../utils/widgetApps/waAuth'

export default defineEventHandler(defineWaRoute('realtime', async ({ body, deployment }, event) => {
  const channel = String(body.channel)
  const name = typeof body.event === 'string' ? body.event : ''
  const topic = widgetAppRealtimeTopic(deployment.id, channel)
  const r = await publishToChannel({ topic, event: name, payload: appEventEnvelope(body.payload ?? null) }, { event })
  if (!r.ok) {
    throw new WaRefusal(200, r.reason ?? `realtime publish failed (HTTP ${r.status})`, r.status === 0 && r.reason && !/unreachable|configured/.test(r.reason) ? 'badRequest' : 'unavailable')
  }
  return { topic, event: name }
}))
