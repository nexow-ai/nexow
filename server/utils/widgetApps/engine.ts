// The engine boundary for widget app backends.
//
// Everything above this line (deploy route, jobs sweep, public API route) speaks
// in deployments, module lists and internal Requests; everything below it is one
// of two ways to actually run the prelude:
//
//   wfp   Workers for Platforms — each deployment is a user Worker in a dispatch
//         namespace, invoked through the `DISPATCHER` binding. Production/staging.
//         (wfpEngine.ts; the Cloudflare account/token/namespace come from
//         runtimeConfig, with the Workers env bag and process.env as fallbacks.)
//   node  worker_threads running the SAME prelude from a temp dir. `nuxt dev` has
//         no Workers bindings, and vitest needs something that runs in-process, so
//         this is how backends execute anywhere Cloudflare is not.
//
// Selection is by what the environment offers, with one env override for ops:
// NEXOW_WIDGET_APPS_ENGINE=node|wfp|off. `off` makes every caller throw a legible
// error instead of silently doing nothing — a kill switch, not a feature flag.

import type { AppManifest } from '~/widgets/apps/manifest'
import { nodeEngine } from './nodeEngine'
import { resolveWfpNames, wfpEngine, type WfpConfig, type WfpEnv } from './wfpEngine'

/** The slice of a `widget_app_deployments` row an engine needs. Kept minimal so the
 *  node engine (and its tests) never depend on the table's full shape. */
export interface EngineDeployment {
  id: string
  /** `w-<id>`: the script name in the dispatch namespace / the temp dir name. */
  scriptName: string
  manifest: AppManifest
}

export interface EngineModule {
  /** Path inside the upload, e.g. `backend/index.js`. Relative, no `..`. */
  path: string
  code: string
}

export interface DeployInput {
  deployment: EngineDeployment
  modules: EngineModule[]
  /** Declared secret values, bound as `secret_text` (wfp) / passed as env (node). */
  secrets: Record<string, string>
  /** Free-form script tags (`deployer:<uuid>`, `lineage:<id>`, `plan:<tier>`). */
  tags?: string[]
}

export interface InvokeLimits {
  cpuMs: number
  subRequests: number
}

export interface InvokeInput {
  deployment: EngineDeployment
  /** `https://w.internal/<kind>/<name>` with `x-wa-token` / `x-wa-deadline` headers. */
  request: Request
  limits: InvokeLimits
  /** Hostnames the backend may reach; the manifest's `permissions.egress`. */
  egressHosts: string[]
}

export type DeployResult = { ok: true } | { ok: false; error: string }

export interface WidgetAppEngine {
  deploy(input: DeployInput): Promise<DeployResult>
  /** Resolves the prelude's JSON envelope as a Response (HTTP 200 always; see
   *  prelude/index.mjs). Never rejects for handler failures. */
  invoke(input: InvokeInput): Promise<Response>
  remove(deployment: EngineDeployment): Promise<void>
}

export type EngineChoice = 'node' | 'wfp' | 'off'

/** Which engine the environment calls for. Exported so routes can report it. */
export function chooseEngine(env?: Record<string, unknown> | null): EngineChoice {
  const override = (process.env.NEXOW_WIDGET_APPS_ENGINE || '').trim().toLowerCase()
  if (override === 'off' || override === 'node' || override === 'wfp') return override
  if (env && env.DISPATCHER) return 'wfp'
  // On Cloudflare without a DISPATCHER binding (Workers for Platforms not set up yet)
  // the node engine is NOT a fallback: it needs worker_threads and a filesystem, and
  // would fail every deploy with a misleading module error. Report the engine as off
  // instead, so callers say "not configured" and the legacy bot/agent sweeps keep
  // running the automations that could not be moved yet.
  return onCloudflareWorkers() ? 'off' : 'node'
}

/** The documented Workers runtime marker. Node (dev, vitest, the Bun image) has a
 *  different user agent or none. */
export function onCloudflareWorkers(): boolean {
  return typeof navigator !== 'undefined' && (navigator as { userAgent?: string }).userAgent === 'Cloudflare-Workers'
}

/**
 * The engine for this runtime. Pass the Cloudflare env bag when you have one
 * (`event.context.cloudflare.env` on a request, `globalThis.__env__` in a task);
 * without a `DISPATCHER` binding the node engine is returned.
 */
export function widgetAppEngine(env?: Record<string, unknown> | null): WidgetAppEngine {
  const choice = chooseEngine(env)
  if (choice === 'off') {
    throw new Error(onCloudflareWorkers() && !(env && env.DISPATCHER)
      ? 'widget apps are not configured on this deployment (no DISPATCHER binding — create the dispatch namespace)'
      : 'widget apps engine is off')
  }
  if (choice === 'wfp') return wfpEngine(env as WfpEnv | null | undefined, readWfpConfig(env))
  return nodeEngine()
}

interface WfpRuntimeConfig {
  cfAccountId?: string
  cfApiToken?: string
  widgetAppsNamespace?: string
  widgetAppsServiceName?: string
}

/**
 * The Cloudflare side of the configuration. On Workers, wrangler secrets live in
 * the env bag (`NUXT_CF_API_TOKEN` as bound) and Nuxt also maps them onto
 * runtimeConfig; read the bag first (the secretBox.ts order), then runtimeConfig
 * (unavailable outside a Nitro context — node tests), then process.env.
 */
export function readWfpConfig(env?: Record<string, unknown> | null): WfpConfig {
  let rc: WfpRuntimeConfig = {}
  try {
    rc = useRuntimeConfig() as unknown as WfpRuntimeConfig
  } catch {
    // useRuntimeConfig is unavailable outside a Nitro/Nuxt context (e.g. node tests)
  }
  const read = (envName: string, rcKey: keyof WfpRuntimeConfig): string => {
    const fromBag = env?.[envName]
    if (typeof fromBag === 'string' && fromBag) return fromBag
    const fromRc = rc[rcKey]
    if (typeof fromRc === 'string' && fromRc) return fromRc
    return process.env[envName] || ''
  }
  const names = resolveWfpNames({
    namespace: read('NUXT_WIDGET_APPS_NAMESPACE', 'widgetAppsNamespace'),
    serviceName: read('NUXT_WIDGET_APPS_SERVICE_NAME', 'widgetAppsServiceName')
  })
  return {
    accountId: read('NUXT_CF_ACCOUNT_ID', 'cfAccountId'),
    apiToken: read('NUXT_CF_API_TOKEN', 'cfApiToken'),
    ...names
  }
}
