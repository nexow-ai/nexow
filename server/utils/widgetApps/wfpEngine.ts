// The Workers for Platforms engine: every widget app deployment is a user Worker
// in a dispatch namespace, uploaded through the Cloudflare REST API and invoked
// through the `DISPATCHER` binding of THIS Worker (wrangler.jsonc).
//
// What goes up per deployment (one multipart PUT):
//   metadata            main_module = prelude.mjs, compatibility_date, NO nodejs_compat
//                       (Web APIs only — a `node:*` import is refused by Cloudflare at
//                       upload time and that refusal lands on the deployment row, which
//                       is exactly the legible failure we want), bindings:
//                         NEXOW            service binding → this Worker (`_wa/*` routes)
//                         WA_DEPLOYMENT_ID plain_text
//                         WA_MANIFEST      plain_text, the app.json the prelude reads grants from
//                         <SECRET>…        secret_text, one per declared secret
//                       and the script tags (`deployer:<uuid>`, `lineage:<id>`, `plan:<tier>`)
//   prelude.mjs ctx.mjs the prelude sources (server/widgetApps/prelude/{index,ctx}.mjs),
//                       inlined at build time through the `#nexow-widget-apps-prelude`
//                       virtual module — Workers have no filesystem and `?raw` is not a
//                       Nitro loader (see nuxt.config.ts). nodeHost.mjs is node-only and
//                       is deliberately NOT uploaded.
//   processors.mjs      the `@nexow/processors` library (generated from
//                       app/widgets/apps/processors.ts), inlined the same way; backend
//                       imports of the bare specifier are rewritten to it
//                       (platformImports.ts) — no bare-specifier resolution is relied on.
//   backend/**          the author's modules at their own paths, so the prelude's
//                       `import('./backend/index.js')` and the author's relative imports
//                       resolve unchanged.
//
// `deploy` never throws for a Cloudflare-side refusal: the first error message of
// the API envelope comes back as `{ ok: false, error }` — it is stored on the row
// and shown to the author. `invoke` never rejects either: dispatcher failures
// ("Worker not found", limits exceeded) become the prelude's own envelope shape
// so every caller persists one thing. `remove` treats 404 as done.
//
// Egress: the dispatcher hands the outbound Worker (workers/widget-apps-outbound)
// the declared hosts as a comma-separated parameter; service bindings bypass it,
// so `env.NEXOW` is unaffected.

import { ctx as PRELUDE_CTX, index as PRELUDE_INDEX, processors as PRELUDE_PROCESSORS } from '#nexow-widget-apps-prelude'
import type { DeployInput, DeployResult, EngineDeployment, InvokeInput, WidgetAppEngine } from './engine'
import { linkPlatformImports, PLATFORM_PROCESSORS_MODULE } from './platformImports'

export const CF_API_BASE = 'https://api.cloudflare.com/client/v4'
/** User Workers pin the same date as the platform Worker (wrangler.jsonc). */
export const COMPATIBILITY_DATE = '2025-07-15'
export const PRELUDE_MAIN_MODULE = 'prelude.mjs'
export const PRELUDE_CTX_MODULE = 'ctx.mjs'
export const MODULE_CONTENT_TYPE = 'application/javascript+module'
/** Bound on one Cloudflare API round-trip (upload or delete). */
export const CF_API_TIMEOUT_MS = 30_000

export const DEFAULT_NAMESPACE = 'nexow-widgets'
export const DEFAULT_SERVICE_NAME = 'nexow'

/** Module paths the engine accepts: under `backend/`, portable characters, no `..`
 *  (mirrors the node engine's rule; the prefix also keeps authors off the prelude's
 *  own module names). */
const SAFE_MODULE_PATH = /^backend\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:js|mjs|json)$/
/** Declared secret names (the manifest validator's rule, repeated here as a belt). */
const SAFE_SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const SAFE_SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

const JSON_HEADERS = { 'content-type': 'application/json' }
const ERROR_TEXT_CHARS = 2000

/** The slice of `fetch` this engine uses (the server tsconfig has no DOM lib typing
 *  for `globalThis.fetch`, so the global is read through this shape). */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface WfpConfig {
  /** Cloudflare account id (NUXT_CF_ACCOUNT_ID). */
  accountId: string
  /** API token scoped to the dispatch namespace (NUXT_CF_API_TOKEN). */
  apiToken: string
  /** Dispatch namespace the scripts live in (`nexow-widgets[-stg|-dev]`). */
  namespace: string
  /** This Worker's name — the target of each user Worker's `NEXOW` service binding. */
  serviceName: string
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: FetchLike
  timeoutMs?: number
}

/** The slice of the dispatch namespace binding this engine uses (workers-types is
 *  not a dependency of the server tree; the shape is Cloudflare's documented one). */
export interface DispatchNamespaceBinding {
  get(
    name: string,
    args?: Record<string, unknown>,
    options?: {
      limits?: { cpuMs?: number; subRequests?: number }
      outbound?: Record<string, unknown>
    }
  ): { fetch(request: Request): Promise<Response> }
}

export interface WfpEnv {
  DISPATCHER?: DispatchNamespaceBinding
  [key: string]: unknown
}

/**
 * Namespace and service name resolve from each other: the Worker names are
 * `nexow`, `nexow-stg`, `nexow-dev` and the namespaces `nexow-widgets`,
 * `nexow-widgets-stg`, `nexow-widgets-dev`, so one of the two is enough to
 * place a deployment in the right environment. Neither set → production names.
 */
export function resolveWfpNames(i: { namespace?: string | null; serviceName?: string | null }): { namespace: string; serviceName: string } {
  const namespace = (i.namespace ?? '').trim()
  const serviceName = (i.serviceName ?? '').trim()
  if (namespace && serviceName) return { namespace, serviceName }
  if (namespace) {
    const suffix = namespace.startsWith(DEFAULT_NAMESPACE) ? namespace.slice(DEFAULT_NAMESPACE.length) : ''
    return { namespace, serviceName: DEFAULT_SERVICE_NAME + suffix }
  }
  if (serviceName) {
    const suffix = serviceName.startsWith(DEFAULT_SERVICE_NAME) ? serviceName.slice(DEFAULT_SERVICE_NAME.length) : ''
    return { namespace: DEFAULT_NAMESPACE + suffix, serviceName }
  }
  return { namespace: DEFAULT_NAMESPACE, serviceName: DEFAULT_SERVICE_NAME }
}

export interface WfpBinding {
  type: 'service' | 'plain_text' | 'secret_text'
  name: string
  service?: string
  text?: string
}

export interface WfpMetadata {
  main_module: string
  compatibility_date: string
  compatibility_flags: string[]
  bindings: WfpBinding[]
  tags: string[]
}

/** The `metadata` part of the upload. Pure, so tests can assert it without the wire. */
export function buildMetadata(i: { deployment: EngineDeployment; serviceName: string; secrets: Record<string, string>; tags?: string[] }): WfpMetadata {
  return {
    main_module: PRELUDE_MAIN_MODULE,
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: [],
    bindings: [
      { type: 'service', name: 'NEXOW', service: i.serviceName },
      { type: 'plain_text', name: 'WA_DEPLOYMENT_ID', text: i.deployment.id },
      { type: 'plain_text', name: 'WA_MANIFEST', text: JSON.stringify(i.deployment.manifest ?? {}) },
      ...Object.entries(i.secrets).map(([name, text]): WfpBinding => ({ type: 'secret_text', name, text }))
    ],
    tags: Array.isArray(i.tags) ? i.tags.slice() : []
  }
}

/** `…/accounts/{account}/workers/dispatch/namespaces/{ns}/scripts/{script}` */
export function scriptUrl(config: Pick<WfpConfig, 'accountId' | 'namespace'>, scriptName: string): string {
  return `${CF_API_BASE}/accounts/${encodeURIComponent(config.accountId)}/workers/dispatch/namespaces/${encodeURIComponent(config.namespace)}/scripts/${encodeURIComponent(scriptName)}`
}

interface CfEnvelope {
  success?: boolean
  errors?: Array<{ code?: number | string; message?: string }>
  result?: unknown
}

/** Legible first error of a Cloudflare API envelope, with the numeric code when
 *  there is one (the author sees this string on the deployment row). */
export function cfErrorMessage(status: number, body: CfEnvelope | null, rawText?: string): string {
  const first = body?.errors?.find((e) => e && typeof e.message === 'string' && e.message)
  if (first) {
    const message = String(first.message).slice(0, ERROR_TEXT_CHARS)
    return first.code !== undefined && first.code !== null && first.code !== '' ? `${message} (Cloudflare error ${first.code})` : message
  }
  const tail = rawText ? `: ${rawText.replace(/\s+/g, ' ').trim().slice(0, 300)}` : ''
  return `Cloudflare API answered HTTP ${status}${tail}`
}

function envelope(message: string, code?: string): Response {
  return new Response(
    JSON.stringify({ ok: false, error: code ? { message, code } : { message }, logs: [], usage: { waCalls: 0, wallMs: 0 } }),
    { status: 200, headers: JSON_HEADERS }
  )
}

function describeFailure(err: unknown): string {
  if (err && typeof err === 'object' && (err as { name?: string }).name === 'TimeoutError') return `Cloudflare API timed out after ${CF_API_TIMEOUT_MS / 1000} s`
  if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') return 'Cloudflare API request was aborted'
  return err instanceof Error ? err.message : String(err)
}

/** Reject anything the upload would carry that the manifest contract forbids, BEFORE
 *  spending a round-trip. Returns the first problem or null. */
export function validateDeployInput(i: DeployInput): string | null {
  if (!SAFE_SCRIPT_NAME.test(i.deployment.scriptName)) return `script name "${i.deployment.scriptName}" is not allowed`
  if (!Array.isArray(i.modules) || i.modules.length === 0) return 'no backend modules to deploy (backend/index.js is required)'
  const seen = new Set<string>()
  for (const m of i.modules) {
    if (!SAFE_MODULE_PATH.test(m.path)) return `module path "${m.path}" is not allowed (backend/**/*.js only, no "..")`
    if (seen.has(m.path)) return `module path "${m.path}" appears twice`
    seen.add(m.path)
    if (typeof m.code !== 'string') return `module "${m.path}" has no source`
  }
  if (!seen.has('backend/index.js')) return 'backend/index.js is missing'
  for (const [name, value] of Object.entries(i.secrets ?? {})) {
    if (!SAFE_SECRET_NAME.test(name) || name === 'NEXOW' || name.startsWith('WA_')) return `secret name "${name}" is not allowed`
    if (typeof value !== 'string') return `secret "${name}" has no value`
  }
  return null
}

export function wfpEngine(env: WfpEnv | null | undefined, config: WfpConfig): WidgetAppEngine {
  const doFetch: FetchLike = config.fetch ?? ((input, init) => (globalThis as unknown as { fetch: FetchLike }).fetch(input, init))
  const timeoutMs = config.timeoutMs ?? CF_API_TIMEOUT_MS

  const configured = (): string | null => {
    if (!config.accountId || !config.apiToken) return 'Workers for Platforms is not configured (set NUXT_CF_ACCOUNT_ID and NUXT_CF_API_TOKEN)'
    if (!config.namespace) return 'Workers for Platforms is not configured (no dispatch namespace)'
    return null
  }

  /** One authenticated call to the Cloudflare API, bounded in time. Returns the parsed
   *  envelope (null when the body is not JSON) and the raw text for error messages. */
  const cfCall = async (method: 'PUT' | 'DELETE', url: string, body?: BodyInit): Promise<{ status: number; body: CfEnvelope | null; text: string }> => {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined
    const res = await doFetch(url, {
      method,
      headers: { authorization: `Bearer ${config.apiToken}` },
      body,
      signal
    })
    const text = await res.text()
    let parsed: CfEnvelope | null = null
    try {
      const value = JSON.parse(text)
      parsed = value && typeof value === 'object' ? value as CfEnvelope : null
    } catch {
      parsed = null
    }
    return { status: res.status, body: parsed, text }
  }

  const deploy = async (input: DeployInput): Promise<DeployResult> => {
    const unconfigured = configured()
    if (unconfigured) return { ok: false, error: unconfigured }
    const invalid = validateDeployInput(input)
    if (invalid) return { ok: false, error: invalid }

    const form = new FormData()
    const metadata = buildMetadata({ deployment: input.deployment, serviceName: config.serviceName, secrets: input.secrets ?? {}, tags: input.tags })
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json')
    const addModule = (path: string, source: string) => {
      form.append(path, new Blob([source], { type: MODULE_CONTENT_TYPE }), path)
    }
    addModule(PRELUDE_MAIN_MODULE, PRELUDE_INDEX)
    addModule(PRELUDE_CTX_MODULE, PRELUDE_CTX)
    addModule(PLATFORM_PROCESSORS_MODULE, PRELUDE_PROCESSORS)
    for (const m of linkPlatformImports(input.modules)) addModule(m.path, m.code)

    try {
      const { status, body, text } = await cfCall('PUT', scriptUrl(config, input.deployment.scriptName), form)
      if (status >= 200 && status < 300 && body?.success !== false) return { ok: true }
      return { ok: false, error: cfErrorMessage(status, body, text) }
    } catch (err) {
      return { ok: false, error: describeFailure(err) }
    }
  }

  const invoke = async (input: InvokeInput): Promise<Response> => {
    const dispatcher = env?.DISPATCHER
    if (!dispatcher || typeof dispatcher.get !== 'function') return envelope('DISPATCHER binding is missing', 'notConfigured')
    try {
      const stub = dispatcher.get(input.deployment.scriptName, {}, {
        limits: { cpuMs: input.limits.cpuMs, subRequests: input.limits.subRequests },
        outbound: { allowedHosts: input.egressHosts.join(','), deploymentId: input.deployment.id }
      })
      const response = await stub.fetch(input.request)
      if (response.status === 200) return response
      // The prelude ALWAYS answers 200; anything else is the platform speaking
      // (resource limits, a script that failed to start) — fold it into the envelope.
      let text = ''
      try { text = (await response.text()).slice(0, ERROR_TEXT_CHARS) } catch { /* unreadable body */ }
      if (/cpu/i.test(text)) return envelope('cpu limit exceeded', 'cpuLimit')
      return envelope(`platform answered HTTP ${response.status}${text ? `: ${text}` : ''}`, 'platform')
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (/worker not found/i.test(message)) return envelope('backend is not deployed', 'notDeployed')
      if (/cpu/i.test(message) && /limit|exceed/i.test(message)) return envelope('cpu limit exceeded', 'cpuLimit')
      if (/subrequest/i.test(message)) return envelope('subrequest limit exceeded', 'subRequests')
      return envelope(message)
    }
  }

  const remove = async (deployment: EngineDeployment): Promise<void> => {
    const unconfigured = configured()
    if (unconfigured) throw new Error(unconfigured)
    if (!SAFE_SCRIPT_NAME.test(deployment.scriptName)) throw new Error(`script name "${deployment.scriptName}" is not allowed`)
    let outcome: { status: number; body: CfEnvelope | null; text: string }
    try {
      outcome = await cfCall('DELETE', scriptUrl(config, deployment.scriptName))
    } catch (err) {
      throw new Error(`could not delete ${deployment.scriptName}: ${describeFailure(err)}`)
    }
    if (outcome.status === 404) return
    if (outcome.status >= 200 && outcome.status < 300 && outcome.body?.success !== false) return
    // A 404 may also arrive as a 200/4xx envelope with the "script not found" code.
    if (outcome.body?.errors?.some((e) => e.code === 10007 || /not found/i.test(String(e.message ?? '')))) return
    throw new Error(`could not delete ${deployment.scriptName}: ${cfErrorMessage(outcome.status, outcome.body, outcome.text)}`)
  }

  return { deploy, invoke, remove }
}
