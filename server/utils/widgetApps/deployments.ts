// Deployments as the server sees them: the row shape of `widget_app_deployments`
// (migration 0166), a tiny untyped-table accessor (the generated Database type is
// hand-maintained and lags new tables — the widgetApi executors cast the same way),
// a per-isolate read cache, and the ONE way to invoke a backend: mint an invocation
// token, build the internal Request, hand it to the engine, parse the envelope.
//
// Every caller — the public route, `/api/widgets/apps/call`, the jobs sweep, an AI
// agent's tool call — goes through `invokeDeployment` so the token, the deadline
// header, the plan limits and the envelope parsing cannot drift between them.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { MAX_JOB_TIMEOUT_MS, agentOfJob, type AppManifest } from '~/widgets/apps/manifest'
import { widgetAppLimits, type WidgetAppLimits } from '~/widgets/apps/plans'
import type { AppearanceTier } from '~/billing/entitlements'
import { widgetAppEngine, type EngineDeployment, type WidgetAppEngine } from './engine'
import {
  invocationId,
  invocationExpiry,
  mintInvocationToken,
  signingKeyMaterial,
  type InvocationBudget,
  type InvocationPayload,
  type InvocationRole,
  type InvocationTrigger
} from './invocationToken'

export type DeploymentStatus = 'deploying' | 'active' | 'failed' | 'paused' | 'removed'
export type DeploymentPauseReason = 'user' | 'failing' | 'credits' | 'plan' | 'privacy' | 'migrated'

/** `widget_app_deployments` — see supabase/migrations/0166_widget_apps.sql. */
export interface DeploymentRow {
  id: string
  lineage_id: string
  deployer_id: string
  widget_id: string | null
  slug: string
  manifest: AppManifest
  version_id: string | null
  tree_hash: string | null
  script_name: string
  status: DeploymentStatus
  status_error: string | null
  plan_key: string | null
  limits: Partial<WidgetAppLimits> | null
  enabled: boolean
  pause_reason: DeploymentPauseReason | null
  consecutive_failures: number
  lease_until: string | null
  attempts: number
  last_run_at: string | null
  last_ok_at: string | null
  last_status: string | null
  last_error: string | null
  created_at: string
  updated_at: string
  deployed_at: string | null
}

/** `widget_app_jobs` — one row per declared job. */
export interface JobRow {
  deployment_id: string
  name: string
  schedule: string
  interval_ms: number
  enabled: boolean
  next_run_at: string | null
  lease_until: string | null
  attempts: number
  consecutive_failures: number
  pause_reason: string | null
  last_run_at: string | null
  last_ok_at: string | null
  last_status: string | null
  last_error: string | null
}

export type RunTrigger = InvocationTrigger
export type RunStatus = 'ok' | 'error' | 'timeout'

/** What the prelude answers (server/widgetApps/prelude/index.mjs). */
export interface InvocationEnvelope {
  ok: boolean
  status?: number
  result?: unknown
  error?: { message: string; stack?: string; code?: string }
  logs: Array<{ level: string; message: string; time: number }>
  usage: { waCalls: number; httpCalls?: number; wallMs: number }
}

type AnyClient = SupabaseClient<Database>

/** A query builder for a table the generated types do not know yet. The cast is
 *  confined here so every caller's reads and writes stay type-checked against the
 *  row interfaces above. */
export function appTable<Row extends object>(supabase: AnyClient, table: string) {
  return (supabase as unknown as { from: (t: string) => unknown }).from(table) as unknown as {
    select: (cols?: string, options?: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean }) => any // eslint-disable-line @typescript-eslint/no-explicit-any
    insert: (row: Partial<Row> | Partial<Row>[]) => any // eslint-disable-line @typescript-eslint/no-explicit-any
    update: (patch: Partial<Row>) => any // eslint-disable-line @typescript-eslint/no-explicit-any
    upsert: (row: Partial<Row> | Partial<Row>[], opts?: { onConflict?: string }) => any // eslint-disable-line @typescript-eslint/no-explicit-any
    delete: () => any // eslint-disable-line @typescript-eslint/no-explicit-any
  }
}

export function appRpc(supabase: AnyClient, fn: string, args: Record<string, unknown>) {
  return (supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>
  }).rpc(fn, args)
}

// ── read cache ───────────────────────────────────────────────────────────────

const DEPLOYMENT_CACHE_MS = 30_000
/** A row caught mid-transition (deploying, paused, failed) is trusted only briefly.
 *  forgetDeployment clears the isolate that ran the deploy, not the others: one that
 *  read the row while it was still deploying — the build's own dry run calls the
 *  backend — kept answering the public route 404 for up to 30 s after it went live,
 *  which is the first thing the builder's outcome card probes. */
const TRANSITIONAL_CACHE_MS = 2_000
const cache = new Map<string, { row: DeploymentRow; at: number }>()

/** Forget a cached row (after a deploy/undeploy/pause so the next `_wa` call sees it). */
export function forgetDeployment(id: string): void {
  cache.delete(id)
}

export function __resetDeploymentCache(): void {
  cache.clear()
}

export async function loadDeployment(supabase: AnyClient, id: string, opts: { fresh?: boolean } = {}): Promise<DeploymentRow | null> {
  const hit = cache.get(id)
  const ttl = hit?.row.status === 'active' ? DEPLOYMENT_CACHE_MS : TRANSITIONAL_CACHE_MS
  if (!opts.fresh && hit && Date.now() - hit.at < ttl) return hit.row
  const { data, error } = await appTable<DeploymentRow>(supabase, 'widget_app_deployments')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  if (error || !data) return null
  const row = data as DeploymentRow
  cache.set(id, { row, at: Date.now() })
  return row
}

export async function loadDeploymentFor(
  supabase: AnyClient,
  lineageId: string,
  deployerId: string,
  opts: { strict?: boolean } = {}
): Promise<DeploymentRow | null> {
  const { data, error } = await appTable<DeploymentRow>(supabase, 'widget_app_deployments')
    .select('*')
    .eq('lineage_id', lineageId)
    .eq('deployer_id', deployerId)
    .maybeSingle()
  // `strict`: a failed read is an error, not "no deployment". The status route needs the
  // difference — answering null there tells the Backend tab "not deployed" and offers a
  // Deploy button for an app that is live.
  if (error && opts.strict) throw new Error(error.message)
  if (error || !data) return null
  return data as DeploymentRow
}

/** The canonical deployment of a lineage (the marketplace originator's, else the
 *  oldest) — the SQL function is the authority; this is its client. */
export async function loadCanonicalDeployment(supabase: AnyClient, lineageId: string): Promise<DeploymentRow | null> {
  const { data, error } = await appRpc(supabase, 'widget_app_canonical', { p_lineage: lineageId })
  if (error || typeof data !== 'string' || !data) return null
  return loadDeployment(supabase, data)
}

/**
 * Did the deployer accept the trade & risk warning for the widget this deployment serves —
 * and what is that widget called? Read from their widget head (`WidgetRecord.autoTrade`,
 * `meta.title`), the one place the browser's "don't ask again" and the agents' Approve
 * both write. Never cached: a revoke must stop the very next order. A failed read is a no.
 */
export async function widgetTradeConsent(
  supabase: AnyClient,
  deployment: Pick<DeploymentRow, 'deployer_id' | 'widget_id'>
): Promise<{ allowed: boolean; title: string | null }> {
  if (!deployment.widget_id) return { allowed: false, title: null }
  const { data, error } = await appTable<{ at: unknown; title: unknown }>(supabase, 'user_docs')
    .select('at:data->autoTrade->at, title:data->meta->>title')
    .eq('user_id', deployment.deployer_id)
    .eq('collection', 'widget')
    .eq('doc_id', deployment.widget_id)
    .eq('deleted', false)
    .maybeSingle()
  const row = (error ? null : data) as { at?: unknown; title?: unknown } | null
  return {
    allowed: typeof row?.at === 'number',
    title: typeof row?.title === 'string' && row.title.trim() ? row.title.trim() : null
  }
}

/** The owner's model pick per declared agent (WidgetRecord.agentModels). Never cached,
 *  like the trade consent: a change applies to the very next run. A failed read is {}. */
export async function widgetAgentModels(
  supabase: AnyClient,
  deployment: Pick<DeploymentRow, 'deployer_id' | 'widget_id'>
): Promise<Record<string, string>> {
  if (!deployment.widget_id) return {}
  const { data, error } = await appTable<{ models: unknown }>(supabase, 'user_docs')
    .select('models:data->agentModels')
    .eq('user_id', deployment.deployer_id)
    .eq('collection', 'widget')
    .eq('doc_id', deployment.widget_id)
    .eq('deleted', false)
    .maybeSingle()
  const models = (error ? null : (data as { models?: unknown } | null)?.models) ?? {}
  return typeof models === 'object' && !Array.isArray(models) ? models as Record<string, string> : {}
}

// ── limits ───────────────────────────────────────────────────────────────────

/** The limits snapshotted on the row, falling back to the plan registry per field so a
 *  row written by an older build never yields `undefined` where a number is compared. */
export function deploymentLimits(row: Pick<DeploymentRow, 'limits' | 'plan_key'>): WidgetAppLimits {
  const tier = (row.plan_key === 'supporter' || row.plan_key === 'sponsor' ? row.plan_key : 'free') as AppearanceTier
  const base = widgetAppLimits(tier)
  return { ...base, ...(row.limits ?? {}) }
}

export function engineDeployment(row: Pick<DeploymentRow, 'id' | 'script_name' | 'manifest'>): EngineDeployment {
  return { id: row.id, scriptName: row.script_name, manifest: row.manifest }
}

// ── invocation ───────────────────────────────────────────────────────────────

/** The internal host the prelude routes on. Never resolves anywhere. */
export const INTERNAL_HOST = 'https://w.internal'
/** api / event / tool invocations: the widget-API step budget, not raisable. */
export const WA_STEP_BUDGET_MS = 20_000

export interface InvokeDeploymentInput {
  supabase: AnyClient
  /** The Cloudflare env bag when there is one (request: `event.context.cloudflare.env`;
   *  task: `globalThis.__env__`). Absent → the node engine. */
  env?: Record<string, unknown> | null
  deployment: DeploymentRow
  kind: 'api' | 'job' | 'event' | 'tool' | 'describe'
  name: string
  trigger: InvocationTrigger
  caller: { id: string | null; username?: string | null; role: InvocationRole }
  /** The `call` object the prelude hands an api handler (`{ method, route, query, body, caller }`). */
  call?: Record<string, unknown>
  input?: unknown
  budget?: Partial<InvocationBudget>
  /** Override the wall clock (jobs read their manifest timeout; everything else WA_STEP_BUDGET_MS). */
  deadlineMs?: number
  keyMaterial?: string
  engine?: WidgetAppEngine
}

export interface InvokeDeploymentResult {
  envelope: InvocationEnvelope
  durationMs: number
  token: InvocationPayload
}

const FALLBACK_ENVELOPE = (message: string): InvocationEnvelope => ({
  ok: false,
  error: { message },
  logs: [],
  usage: { waCalls: 0, wallMs: 0 }
})

/**
 * Run one handler of a deployment and return the prelude's envelope.
 *
 * Never rejects for anything the backend did: a thrown handler, a timeout, an
 * unparseable answer all come back as `ok: false` so callers persist one shape.
 * It DOES throw when the server itself is misconfigured (no signing key, engine
 * off) — those are operator errors a 500 should surface, not a run to log.
 */
export async function invokeDeployment(i: InvokeDeploymentInput): Promise<InvokeDeploymentResult> {
  const keyMaterial = i.keyMaterial ?? signingKeyMaterial()
  if (!keyMaterial) throw new Error('widget apps are not configured (set NUXT_WIDGET_APPS_SIGNING_KEY)')
  const engine = i.engine ?? widgetAppEngine(i.env ?? null)
  const glance = i.trigger === 'glance'
  const baseLimits = deploymentLimits(i.deployment)
  const limits = glance ? {...baseLimits,cpuMs:Math.min(baseLimits.cpuMs,20),subRequests:Math.min(baseLimits.subRequests,8)} : baseLimits
  const manifest = i.deployment.manifest
  // `false` is falsy, so a plain truthiness test is the whole check.
  const ai = manifest.permissions?.ai ? 1 : 0
  const now = Date.now()
  const payload: InvocationPayload = {
    v: 1,
    d: i.deployment.id,
    t: i.trigger,
    n: i.name,
    c: i.caller.id,
    r: i.caller.role,
    exp: invocationExpiry(now),
    j: invocationId(),
    b: { calls: limits.subRequests, ai, depth: 0, ...(i.budget ?? {}), ...(glance ? {ai:0 as const,calls:limits.subRequests,depth:0} : {}) }
  }
  const token = await mintInvocationToken(payload, keyMaterial, now)
  const deadlineMs = glance ? 3000 : i.deadlineMs
    ?? (i.kind === 'job'
      // A declared agent's job (`agent:<key>`) is one agent run: give it the agent's clock.
      ? (agentOfJob(i.name) !== null ? MAX_JOB_TIMEOUT_MS : Math.min(manifest.jobs?.[i.name]?.timeoutMs ?? 30_000, MAX_JOB_TIMEOUT_MS))
      : WA_STEP_BUDGET_MS)
  const deadlineAt = now + deadlineMs
  const request = new Request(`${INTERNAL_HOST}/${i.kind}/${encodeURIComponent(i.name)}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-wa-token': token,
      'x-wa-deadline': String(deadlineAt)
    },
    body: JSON.stringify({
      call: i.call ?? { method: 'POST', route: i.name, query: {}, body: null, caller: i.caller.id ? { id: i.caller.id, username: i.caller.username ?? null, role: i.caller.role } : null },
      input: i.input ?? null
    })
  })
  const started = Date.now()
  let envelope: InvocationEnvelope
  try {
    // The engine's own deadline is a grace past the prelude's, so a CPU-bound loop
    // is still killed; here we only bound how long WE wait for the Response.
    const response = await engine.invoke({
      deployment: engineDeployment(i.deployment),
      request,
      limits: { cpuMs: limits.cpuMs, subRequests: limits.subRequests },
      // Existing outbound Workers already deny raw fetch with an empty allow-list.
      // Read-only source HTTP is mediated by the signed _wa/http-read route instead.
      egressHosts: glance ? [] : manifest.permissions?.egress ?? []
    })
    const text = await response.text()
    try {
      const parsed = JSON.parse(text) as Partial<InvocationEnvelope>
      envelope = {
        ok: parsed.ok === true,
        ...(typeof parsed.status === 'number' ? { status: parsed.status } : {}),
        ...('result' in parsed ? { result: parsed.result } : {}),
        ...(parsed.error ? { error: { message: String(parsed.error.message ?? 'error'), ...(parsed.error.code ? { code: String(parsed.error.code) } : {}) } } : {}),
        logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, 200) : [],
        usage: { waCalls: Number(parsed.usage?.waCalls ?? 0) || 0, wallMs: Number(parsed.usage?.wallMs ?? 0) || 0 }
      }
    } catch {
      envelope = FALLBACK_ENVELOPE(`backend answered ${response.status} with a non-JSON body`)
    }
  } catch (err) {
    envelope = FALLBACK_ENVELOPE(err instanceof Error ? err.message : String(err))
  }
  return { envelope, durationMs: Date.now() - started, token: payload }
}

// ── runs ─────────────────────────────────────────────────────────────────────

export interface RunInsert {
  /** The invocation id (`token.j`), so a widget activity row finds this run's logs.
   *  Omitted → the column default mints one. */
  id?: string
  deployment_id: string
  deployer_id: string
  /** `agent` = a declared agent's run (agentRun.ts), which has no invocation of its own. */
  trigger: RunTrigger | 'agent'
  name: string
  status: RunStatus
  started_at: string
  finished_at: string
  duration_ms: number
  wa_calls: number
  logs: InvocationEnvelope['logs']
  error: string | null
  caller_id: string | null
  /** An AI run's report, timeline, token usage and model (agent runs only). */
  summary?: string | null
  events?: unknown
  usage?: unknown
  model?: string | null
}

export function runStatusOf(envelope: InvocationEnvelope): RunStatus {
  if (envelope.ok) return 'ok'
  return envelope.error?.message === 'timeout' ? 'timeout' : 'error'
}

/** Persist one run row. Best-effort: a failed insert is logged, never thrown — the
 *  invocation already happened and the caller's own answer must not depend on it. */
export async function recordRun(supabase: AnyClient, run: RunInsert): Promise<void> {
  const { error } = await appTable<RunInsert>(supabase, 'widget_app_runs').insert(run)
  if (error) console.warn('[widget-apps] run insert failed', run.deployment_id, run.name, error.message)
}
