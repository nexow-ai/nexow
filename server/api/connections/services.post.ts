// Read-only proxy for the keyed monitoring and analytics services (Grafana,
// Prometheus, Datadog, Sentry, PagerDuty, PostHog, Amplitude, Metabase). One
// route for all of them, picked by `service` — the same shape as google.post.ts:
// one file per venue would add eight entries to Nitro's typed-route union,
// which is already at TypeScript's recursion limit. Hosts, auth and the
// GET/POST allow-list live in server/utils/serviceRest.ts.
//
// GitHub alone also carries `op`: a change the user confirmed, or its MCP server
// (server/utils/github.ts).

import { handleGithub, type GithubRequest } from '../../utils/github'
import { handleServiceRest, type ServiceRestBody } from '../../utils/serviceRest'

export default defineEventHandler(async (event) => {
  const body = await readBody<ServiceRestBody & { service?: string }>(event)
  if (body?.service === 'github' && (body as GithubRequest).op) return handleGithub(body as GithubRequest)
  return handleServiceRest(String(body?.service ?? ''), body)
})
