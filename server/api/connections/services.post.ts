// Read-only proxy for the keyed monitoring and analytics services (Grafana,
// Prometheus, Datadog, Sentry, PagerDuty, PostHog, Amplitude, Metabase). One
// route for all of them, picked by `service` — the same shape as google.post.ts:
// one file per venue would add eight entries to Nitro's typed-route union,
// which is already at TypeScript's recursion limit. Hosts, auth and the
// GET/POST allow-list live in server/utils/serviceRest.ts.

import { handleServiceRest, type ServiceRestBody } from '../../utils/serviceRest'

export default defineEventHandler(async (event) => {
  const body = await readBody<ServiceRestBody & { service?: string }>(event)
  return handleServiceRest(String(body?.service ?? ''), body)
})
