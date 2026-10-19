// Shared plumbing for the `_wa/*` route suites: a deployment row factory, a token
// minter, and a real H3Event carrying the token header.
//
// The suites mock `#supabase/server` and `h3`'s body reader themselves (vi.mock is
// hoisted per file, so it cannot live here); what CAN be shared is the pure part.
// Routes read the signing key from process.env (signingKeyMaterial's node
// fallback) — `installSigningKey()` sets it and clears the per-isolate caches so a
// test never sees another test's deployment row or jti counter.

import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createEvent, type H3Event } from 'h3'
import type { DeploymentRow } from '~~/server/utils/widgetApps/deployments'
import { __resetDeploymentCache } from '~~/server/utils/widgetApps/deployments'
import { invocationExpiry, mintInvocationToken, type InvocationPayload } from '~~/server/utils/widgetApps/invocationToken'
import { __resetWaCallCounters } from '~~/server/utils/widgetApps/waAuth'
import type { AppManifest } from '~/widgets/apps/manifest'

export const SIGNING_KEY = 'wa-test-signing-key'
export const DEPLOYER = '11111111-1111-4111-8111-111111111111'
export const MEMBER = '22222222-2222-4222-8222-222222222222'
export const DEPLOYMENT_ID = '33333333-3333-4333-8333-333333333333'

export function installSigningKey(): void {
  process.env.NUXT_WIDGET_APPS_SIGNING_KEY = SIGNING_KEY
  __resetDeploymentCache()
  __resetWaCallCounters()
}

export function manifest(partial: Partial<AppManifest> = {}): AppManifest {
  return {
    version: 1,
    slug: 'demo',
    name: 'Demo app',
    collections: { orders: { read: 'backend' } },
    channels: { ticks: { subscribe: 'public', publish: 'backend' }, chat: { subscribe: 'members', publish: 'members' } },
    tools: { lookup: { description: 'Look a thing up', input: { symbol: 'string' } } },
    permissions: {
      egress: [],
      connections: ['conn-1'],
      ai: { maxRounds: 3 },
      notify: true,
      wallet: { receive: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' }
    },
    ...partial
  }
}

export function deploymentRow(partial: Partial<DeploymentRow> = {}): DeploymentRow {
  return {
    id: DEPLOYMENT_ID,
    lineage_id: 'lin-1',
    deployer_id: DEPLOYER,
    widget_id: 'widget-1',
    slug: 'demo',
    manifest: manifest(),
    version_id: 'v1',
    tree_hash: null,
    script_name: `w-${DEPLOYMENT_ID}`,
    status: 'active',
    status_error: null,
    plan_key: 'supporter',
    limits: { rows: 3, subRequests: 4 },
    enabled: true,
    pause_reason: null,
    consecutive_failures: 0,
    lease_until: null,
    attempts: 0,
    last_run_at: null,
    last_ok_at: null,
    last_status: null,
    last_error: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deployed_at: null,
    ...partial
  }
}

export function payloadFor(partial: Partial<InvocationPayload> = {}): InvocationPayload {
  return {
    v: 1,
    d: DEPLOYMENT_ID,
    t: 'api',
    n: 'hello',
    c: MEMBER,
    r: 'member',
    exp: invocationExpiry(),
    j: crypto.randomUUID(),
    b: { calls: 4, ai: 1, depth: 0 },
    ...partial
  }
}

export async function mintToken(partial: Partial<InvocationPayload> = {}, key = SIGNING_KEY): Promise<string> {
  return mintInvocationToken(payloadFor(partial), key)
}

export interface MadeEvent {
  event: H3Event
  res: ServerResponse
}

/** A real event (every h3 helper works) with the token header set. */
export function makeWaEvent(token: string | null, headers: Record<string, string> = {}): MadeEvent {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/_wa/x'
  if (token !== null) req.headers['x-wa-token'] = token
  for (const [k, v] of Object.entries(headers)) req.headers[k.toLowerCase()] = v
  const res = new ServerResponse(req)
  return { event: createEvent(req, res), res }
}
