// The gate every `_wa/<op>` route goes through, and the one envelope they answer.
//
// A widget backend holds exactly one credential: the invocation token Nitro minted
// for this run (invocationToken.ts). The prelude forwards it verbatim on every call
// back here, and THIS module is where it becomes authority: verify the signature,
// load the deployment it names, check that the deployment is live, then check the
// MANIFEST GRANT for the op being asked — the manifest is the contract the author
// published and the reviewer read, so a backend can do nothing the manifest does not
// say. Only then does a route run, acting under the deployer's account.
//
// Refusals are deliberately uniform. The token failing for ANY reason is a 401 with
// no detail (a forged, expired and tampered token must look the same from outside);
// a deployment that is missing, paused or removed is a 404; a grant the manifest
// does not carry is a 403 with code 'forbidden'; and a per-invocation budget blown
// is a 429 with code 'budget'. Everything else — including handler-level failures
// a route wants to report — is HTTP 200 with `ok:false`, because the prelude
// (server/widgetApps/prelude/ctx.mjs) reads only the JSON envelope: `ok`, `result`,
// `error.message`, `error.code`. The HTTP status exists for operators and logs.
//
// The per-`jti` call counter is in-memory and per isolate. That is fine BY DESIGN:
// it is the soft ceiling that keeps a runaway handler from hammering Nitro within
// one run; the dispatcher's `subRequests` limit is the hard cap that holds whatever
// the topology. Entries expire with the token they count for.

import type { H3Event } from 'h3'
import { getRequestHeader, readRawBody, setResponseStatus } from 'h3'
import { serverSupabaseServiceRole } from '#supabase/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { AppManifest } from '~/widgets/apps/manifest'
import { loadDeployment, type DeploymentRow } from './deployments'
import { signingKeyMaterial, verifyInvocationToken, type InvocationPayload } from './invocationToken'

/** Every op the prelude can ask for; the route file under server/routes/_wa/ is named after it. */
export type WaOp =
  | 'http-read'
  | 'db'
  | 'state'
  | 'connection'
  | 'ai/chat'
  | 'ai/agent'
  | 'notify'
  | 'emit'
  | 'glance'
  | 'realtime'
  | 'members'
  | 'wallet/intent'
  | 'wallet/verify'

/** Largest `_wa` request body. A db insert is the biggest legitimate payload and the
 *  row DSL caps a document far below this; anything larger is a backend using the
 *  platform as a file channel. */
export const WA_MAX_BODY_BYTES = 256 * 1024

export type WaBody = Record<string, unknown>

/** A refusal the envelope can carry: status for the wire, code for the backend. */
export class WaRefusal extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message)
    this.name = 'WaRefusal'
  }
}

export interface WaInvocation {
  deployment: DeploymentRow
  manifest: AppManifest
  payload: InvocationPayload
  supabase: SupabaseClient<Database>
  /** The account every route acts under: the deployer's. */
  userId: string
  body: WaBody
}

// ── per-jti call counter ─────────────────────────────────────────────────────

interface Counter {
  count: number
  exp: number
}

const counters = new Map<string, Counter>()
const COUNTER_PRUNE_AT = 2000

export function __resetWaCallCounters(): void {
  counters.clear()
}

/** Count one call against the token's budget. Returns false once `calls` is spent. */
function countCall(payload: InvocationPayload, now: number): boolean {
  if (counters.size > COUNTER_PRUNE_AT) {
    for (const [jti, c] of counters) if (c.exp <= now) counters.delete(jti)
  }
  const current = counters.get(payload.j) ?? { count: 0, exp: payload.exp }
  current.count += 1
  counters.set(payload.j, current)
  return current.count <= payload.b.calls
}

// ── envelope ─────────────────────────────────────────────────────────────────

export interface WaEnvelope {
  ok: boolean
  result?: unknown
  error?: { message: string; code?: string }
}

/** The success envelope. Always HTTP 200. */
export function waReply(event: H3Event, result: unknown): WaEnvelope {
  setResponseStatus(event, 200)
  return { ok: true, result: result === undefined ? null : result }
}

/** The failure envelope. `status` is for the wire (200 for anything the backend
 *  caused; 401/403/404/429/503 for the gate), `code` is what `err.code` reads as
 *  inside the backend. */
export function waError(event: H3Event, status: number, message: string, code?: string): WaEnvelope {
  setResponseStatus(event, status)
  return { ok: false, error: { message, ...(code ? { code } : {}) } }
}

// ── body ─────────────────────────────────────────────────────────────────────

/** Read and parse the JSON body with the size cap applied BEFORE parsing. A
 *  malformed or oversized body is the backend's fault, so it is a 200 refusal. */
export async function readWaBody(event: H3Event): Promise<WaBody> {
  const declared = Number(getRequestHeader(event, 'content-length') ?? '0')
  if (declared > WA_MAX_BODY_BYTES) throw new WaRefusal(200, 'request body too large', 'bodyTooLarge')
  const raw = await readRawBody(event, 'utf8').catch(() => '')
  if (!raw) return {}
  if (raw.length > WA_MAX_BODY_BYTES) throw new WaRefusal(200, 'request body too large', 'bodyTooLarge')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new WaRefusal(200, 'request body is not JSON', 'badRequest')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new WaRefusal(200, 'request body must be a JSON object', 'badRequest')
  }
  return parsed as WaBody
}

// ── grants ───────────────────────────────────────────────────────────────────

function forbidden(message: string): WaRefusal {
  return new WaRefusal(403, message, 'forbidden')
}

const MEMBER_WRITE_OPS = new Set(['setRole', 'setStatus'])

/**
 * The manifest grant for one op, given the body it came with. Throws a 403 when the
 * manifest does not carry it. The checks are the server-side twin of the local
 * refusals in ctx.mjs — the prelude's are a courtesy to the author, these are the
 * boundary — and every message names the manifest field so the fix is legible.
 */
export function checkManifestGrant(op: WaOp, manifest: AppManifest, payload: InvocationPayload, body: WaBody): void {
  const permissions = manifest.permissions ?? {}
  if (payload.t === 'glance') {
    const read = op === 'http-read'
      || (op === 'db' && ['find','get','count'].includes(String(body.op)))
      || (op === 'state' && body.op === 'get')
      || (op === 'connection' && body.method === 'history')
    if (!read || payload.b.ai !== 0) throw forbidden('native glance invocations are read-only and cannot use AI, money, messages or mutations')
    if (!manifest.nativeGlance || manifest.nativeGlance.route !== payload.n || manifest.api?.[payload.n]?.method !== 'GET') throw forbidden('native glance route is not enabled')
  } else if (op === 'http-read') throw forbidden('http-read is only available to native glance invocations')
  switch (op) {
    case 'http-read':
      return
    case 'db': {
      const collection = body.collection
      if (typeof collection !== 'string' || !collection) throw forbidden('collection is required')
      // `_state` and any other reserved collection is the host's; ctx.state is the
      // only door to it, so a `db.find('_state')` from a backend is refused here.
      if (collection.startsWith('_')) throw forbidden(`collection "${collection}" is reserved`)
      if (!manifest.collections || !Object.prototype.hasOwnProperty.call(manifest.collections, collection)) {
        throw forbidden(`collection "${collection}" is not declared in app.json "collections"`)
      }
      return
    }
    case 'state':
      // Always granted: the reserved collection exists for every deployment. The
      // route hard-codes STATE_COLLECTION and never reads a collection from the body.
      return
    case 'connection': {
      const id = body.connectionId
      if (typeof id !== 'string' || !id || !(permissions.connections ?? []).includes(id)) {
        throw forbidden(`connection "${String(id ?? '')}" is not declared in app.json permissions.connections`)
      }
      return
    }
    case 'ai/chat':
    case 'ai/agent': {
      if (!permissions.ai) throw forbidden(`${op} requires app.json permissions.ai`)
      // The token says whether THIS invocation may spend credits (a tool call made
      // by an agent loop re-mints with depth+1; two levels down is the floor).
      if (payload.b.ai !== 1) throw forbidden('this invocation has no AI budget')
      if (payload.b.depth >= 2) throw forbidden('AI calls may not nest deeper than two levels')
      return
    }
    case 'notify':
      if (!permissions.notify) throw forbidden('notify requires app.json permissions.notify: true')
      return
    case 'emit':
      return
    // The deployer's own home screen widget summary: no permission to declare,
    // it writes nothing but the glance of the widget this deployment serves.
    case 'glance':
      return
    case 'realtime': {
      const channel = body.channel
      // The stored manifest declares the host's own `_` channels; a backend may not use them.
      if (typeof channel === 'string' && channel.startsWith('_')) throw forbidden(`channel "${channel}" is reserved`)
      const spec = typeof channel === 'string' && manifest.channels && Object.prototype.hasOwnProperty.call(manifest.channels, channel)
        ? manifest.channels[channel]
        : null
      if (!spec) throw forbidden(`channel "${String(channel ?? '')}" is not declared in app.json "channels"`)
      if (spec.publish !== 'backend' && spec.publish !== 'members') {
        throw forbidden(`channel "${String(channel)}" does not allow backend publishing`)
      }
      return
    }
    case 'members': {
      if (!MEMBER_WRITE_OPS.has(String(body.op))) return
      // Membership writes change who may call the app: only an owner/admin caller,
      // or the app's own unattended runs (jobs, lifecycle events), may make them.
      const trusted = payload.r === 'owner' || payload.r === 'admin' || payload.t === 'job' || payload.t === 'event'
      if (!trusted) throw forbidden('members.setRole / setStatus need an owner or admin caller, or a job/event trigger')
      return
    }
    case 'wallet/intent':
    case 'wallet/verify':
      if (!permissions.wallet || typeof permissions.wallet.receive !== 'string') {
        throw forbidden(`${op} requires app.json permissions.wallet`)
      }
      return
  }
}

// ── the gate ─────────────────────────────────────────────────────────────────

/**
 * Verify the invocation token on `event`, load its deployment, check the manifest
 * grant for `op` against `body`, and count the call. Throws WaRefusal; returns
 * everything a route needs to act under the deployer's account.
 */
export async function requireInvocation(event: H3Event, op: WaOp, body: WaBody): Promise<WaInvocation> {
  const keyMaterial = signingKeyMaterial(event)
  if (!keyMaterial) throw new WaRefusal(503, 'widget apps are not configured on this server', 'unavailable')

  const token = getRequestHeader(event, 'x-wa-token') ?? ''
  const verified = await verifyInvocationToken(token, keyMaterial)
  // ONE message for every failure mode; the reason goes to the log, never the wire.
  if (!verified.ok) {
    console.warn('[widget-apps] invocation token refused', op, verified.reason)
    throw new WaRefusal(401, 'invalid invocation token', 'unauthorized')
  }
  const payload = verified.payload

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await loadDeployment(supabase, payload.d)
  if (!deployment || deployment.status !== 'active') throw new WaRefusal(404, 'deployment not found', 'notFound')

  checkManifestGrant(op, deployment.manifest, payload, body)

  if (!countCall(payload, Date.now())) {
    throw new WaRefusal(429, `call budget exhausted: this invocation may make at most ${payload.b.calls} Nexow calls`, 'budget')
  }

  return { deployment, manifest: deployment.manifest, payload, supabase, userId: deployment.deployer_id, body }
}

/**
 * The shape of every `_wa` route: read the body, pass the gate, run the handler,
 * answer the envelope. A WaRefusal keeps its status and code; any other throw is
 * the handler's own failure and comes back as a 200 `ok:false` so the backend
 * reads a message instead of a transport error.
 */
export function defineWaRoute(op: WaOp, handler: (ctx: WaInvocation, event: H3Event) => Promise<unknown>) {
  return async (event: H3Event): Promise<WaEnvelope> => {
    try {
      const body = await readWaBody(event)
      const ctx = await requireInvocation(event, op, body)
      return waReply(event, await handler(ctx, event))
    } catch (err) {
      if (err instanceof WaRefusal) return waError(event, err.status, err.message, err.code)
      const message = err instanceof Error ? err.message : String(err)
      return waError(event, 200, message.slice(0, 500))
    }
  }
}
