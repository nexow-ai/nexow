// POST /_wa/connection — `ctx.connections.<method>(connectionId, params)`.
//
// Body: `{ method, connectionId, params }`. The gate has established that
// `connectionId` is declared in the manifest's permissions.connections; this route
// opens the DEPLOYER's credential for the duration of one call and dispatches the
// method through the existing read-only executors (see connectionCall.ts).
//
// The per-deployment budget is cluster-wide (sharedRateLimit) on purpose: a backend
// can be driven by a public API route, and this is the call that spends the
// author's venue quota. The in-process fallback holds when the shared store is
// unreachable.

import { defineEventHandler } from 'h3'
import type { RateLimitState } from '../../utils/rateLimit'
import { RATE_BUCKET, hitSharedRateLimit } from '../../utils/sharedRateLimit'
import { callDeployerConnection, isConnectionMethod, openDeployerConnection } from '../../utils/widgetApps/connectionCall'
import { WaRefusal, defineWaRoute } from '../../utils/widgetApps/waAuth'

/** Venue calls per deployment per hour. Generous for a job polling a few symbols
 *  every minute; a backend that needs more is scraping. */
const CONNECTION_LIMIT = 600
const CONNECTION_WINDOW_MS = 3_600_000
const fallback = new Map<string, RateLimitState>()

export default defineEventHandler(defineWaRoute('connection', async ({ body, deployment, userId, supabase }, event) => {
  const method = typeof body.method === 'string' ? body.method : ''
  if (!isConnectionMethod(method)) {
    throw new WaRefusal(200, `'${method || '(none)'}' is not a method a backend may call on a connection`, 'badRequest')
  }
  const params = body.params && typeof body.params === 'object' && !Array.isArray(body.params)
    ? (body.params as Record<string, unknown>)
    : {}

  const budget = await hitSharedRateLimit(supabase, RATE_BUCKET.widgetAppConnection, deployment.id, CONNECTION_LIMIT, CONNECTION_WINDOW_MS, fallback)
  if (!budget.allowed) {
    throw new WaRefusal(429, `connection budget exhausted for this deployment — retry in ${budget.retryAfter}s`, 'rateLimited')
  }

  const conn = await openDeployerConnection(supabase, userId, String(body.connectionId), event)
  return callDeployerConnection({ conn, method, params, deploymentId: deployment.id })
}))
