// What the two `_wa/ai/*` routes share: the platform Anthropic client, model
// resolution against the manifest, the credit-exhaustion pause, request
// normalisation and the usage bump.
//
// A widget backend's AI call spends the DEPLOYER's credits through the platform
// key, exactly like a deployed agent run (agentRunner.ts): credit gate first, the
// call, settle. A 402 from the gate is not an error the backend can fix by
// retrying — the deployer is out of credits — so the deployment is paused with
// `pause_reason='credits'` the way agent deployments are, and the backend reads
// code 'credits'. Resuming is one click after a top-up.

import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { isNexowModel, normalizeModelId, parseModelRef, NEXOW_SOURCE, type ModelRef } from '~/ai/models'
import { BUILDER_PROVIDER_IDS, BUILDER_PROVIDERS, builderClientOptions, compatClient, isBuilderModelId, isBuilderProviderId, type BuilderProviderId } from '~/codegen/builderProviders'
import { DEFAULT_AI_MAX_ROUNDS, MAX_AI_MAX_ROUNDS, type AppManifest, type FieldType, type ToolSpec } from '~/widgets/apps/manifest'
import type { AnthropicLike, MessageParam, ToolDef } from '~/copilot/copilotAgentLoop'
import { appRpc, appTable, forgetDeployment, type DeploymentRow } from './deployments'
import { totalTokens, type TokenUsage } from '~/codegen/usage'
import { WaRefusal } from './waAuth'
import { AI_CHAT_ENDPOINTS, isAiChatProvider, isProviderModelId, type AiChatProvider } from '../aiProviderChat'
import { logDeploymentLifecycle } from '../widgetActivity'
import { listConnections, openUserConnection } from '../copilotUserData'
import { announceAppPause } from './jobRunner'
import { platformAiKey } from '../platformAi'

/** Output cap for one `ctx.ai.chat` call (the deployed-agent run cap). */
export const WA_CHAT_MAX_TOKENS = 4096
export const WA_CHAT_DEFAULT_TOKENS = 1024
/** Input the backend may hand the model per call (characters). */
export const WA_MAX_INPUT_CHARS = 200_000
export const WA_MAX_MESSAGES = 50
export const WA_SYSTEM_MAX_CHARS = 16_000
/** Wall clock for one agent loop. Longer than a single invocation's step budget
 *  (20 s) because a job may run up to 60 s, and the prelude aborts the fetch at
 *  its own deadline anyway — this bounds the spend when it does. */
export const WA_AGENT_TIMEOUT_MS = 60_000

/** The platform (OpenRouter) key, read the way every AI route reads it. */
export function widgetAppAnthropicKey(event: H3Event): string {
  return platformAiKey(event)
}

/**
 * The model a call runs on. The manifest may pin a list (`permissions.ai.models`);
 * a request outside it, or outside the platform's own list, is refused rather than
 * silently swapped — the author priced the app against a model.
 */
/** What ctx.ai runs on when the manifest pins no model. Deliberately NOT the builder's
 *  default: that one moves when a faster builder model ships, and a deployed app that never
 *  named a model would change model, price and output under its author with no deploy. */
export const APP_AI_DEFAULT_MODEL = 'anthropic/claude-haiku-5.5'

/**
 * The model an app's AI call runs: a Nexow catalog id (platform, credits) — legacy Claude
 * ids normalised — or `<venue>:<model>` on the deployer's OWN key for an
 * Anthropic-compatible provider declared in `permissions.ai.providers` (no credits).
 * `permissions.ai.models` narrows the catalog ids an app may name.
 */
export function resolveWidgetAppModel(manifest: AppManifest, requested: unknown): string {
  const ai = manifest.permissions?.ai
  const allowed = ai && Array.isArray(ai.models) && ai.models.length ? ai.models.map((m) => normalizeModelId(String(m))) : null
  if (requested === undefined || requested === null || requested === '') {
    return allowed?.find((m) => isNexowModel(m)) ?? APP_AI_DEFAULT_MODEL
  }
  if (typeof requested !== 'string') throw new WaRefusal(200, `model "${String(requested)}" is not available`, 'badRequest')
  const ref = parseModelRef(requested)
  if (ref.source !== NEXOW_SOURCE) {
    if (!isBuilderProviderId(ref.source) || !isBuilderModelId(ref.model)) {
      throw new WaRefusal(200, `model "${requested}" is not available (own keys: ${BUILDER_PROVIDER_IDS.map((p) => `${p}:<model>`).join(', ')})`, 'badRequest')
    }
    if (!(ai && Array.isArray(ai.providers) && ai.providers.includes(ref.source))) {
      throw new WaRefusal(200, `provider "${ref.source}" is not in app.json permissions.ai.providers`, 'forbidden')
    }
    return requested
  }
  if (!isNexowModel(ref.model)) throw new WaRefusal(200, `model "${requested}" is not available`, 'badRequest')
  if (allowed && !allowed.includes(ref.model)) {
    throw new WaRefusal(200, `model "${requested}" is not in app.json permissions.ai.models`, 'forbidden')
  }
  return ref.model
}

/**
 * The OWNER's pick for a declared agent (WidgetRecord.agentModels), as a model to run —
 * or undefined when unset or no longer valid. Unlike a model the app's code names, it is
 * not narrowed by permissions.ai: the owner pays (credits or their own key) and chose it.
 */
export function ownerAgentModel(ref: unknown): string | undefined {
  if (typeof ref !== 'string' || !ref) return undefined
  const { source, model } = parseModelRef(ref)
  if (source === NEXOW_SOURCE) return isNexowModel(model) ? model : undefined
  return isBuilderProviderId(source) && isBuilderModelId(model) ? ref : undefined
}

/** The SDK client for a `<venue>:<model>` ref, on the deployer's own key for that venue. */
export async function deployerModelClient(supabase: SupabaseClient<Database>, deployerId: string, ref: ModelRef): Promise<AnthropicLike> {
  const spec = BUILDER_PROVIDERS[ref.source as BuilderProviderId]
  const key = await openDeployerAiKey(supabase, deployerId, ref.source)
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  const inner = new Anthropic(builderClientOptions(spec, key) as ConstructorParameters<typeof Anthropic>[0])
  return compatClient(inner as never, spec, ref.model) as unknown as AnthropicLike
}

/**
 * `ctx.ai.chat({ provider })` — which of the deployer's OWN model keys the call
 * spends, or null for the platform Claude path. The provider must be one the app
 * declared in `permissions.ai.providers` — the same declare-before-use rule as
 * `permissions.connections`, so a key the app never named stays out of reach.
 */
export function resolveWidgetAppProvider(manifest: AppManifest, requested: unknown): AiChatProvider | null {
  if (requested === undefined || requested === null || requested === '') return null
  if (!isAiChatProvider(requested)) {
    throw new WaRefusal(200, `provider "${String(requested)}" is not an AI provider (use ${Object.keys(AI_CHAT_ENDPOINTS).join(', ')})`, 'badRequest')
  }
  const ai = manifest.permissions?.ai
  const declared = ai && Array.isArray(ai.providers) ? ai.providers : []
  if (!declared.includes(requested)) {
    throw new WaRefusal(200, `provider "${requested}" is not in app.json permissions.ai.providers`, 'forbidden')
  }
  return requested
}

/** A provider call names its model outright — model ids are the provider's own
 *  and change too often for a platform default to stay true. */
export function resolveProviderModel(provider: AiChatProvider, requested: unknown): string {
  if (!isProviderModelId(requested)) {
    throw new WaRefusal(200, `ctx.ai.chat({ provider: '${provider}' }) needs a model id from ${AI_CHAT_ENDPOINTS[provider].label}`, 'badRequest')
  }
  return requested
}

/**
 * The deployer's key for an AI-tab provider, read from the account vault the way
 * the server-side copilot opens a connection. A deployer may hold several keys for
 * one provider; the one the Connections panel treats as default is used. Privacy-mode accounts keep keys in the browser only, so there
 * is nothing a backend could spend — that refusal names the fix.
 */
function connectedAtOf(conn: object): number {
  const at = (conn as { connectedAt?: unknown }).connectedAt
  return typeof at === 'number' ? at : Number.MAX_SAFE_INTEGER
}

export async function openDeployerAiKey(
  supabase: SupabaseClient<Database>,
  deployerId: string,
  provider: string
): Promise<string> {
  const label = AI_CHAT_ENDPOINTS[provider as AiChatProvider]?.label ?? BUILDER_PROVIDERS[provider as BuilderProviderId]?.label ?? provider
  // Oldest first — the order useConnections.connectionsForVenue uses for "default".
  const conn = (await listConnections(supabase, deployerId))
    .filter((c) => c.venueId === provider)
    .sort((a, b) => connectedAtOf(a) - connectedAtOf(b))[0]
  if (!conn) {
    throw new WaRefusal(200, `the deployer has no ${label} key — add one in Connections → AI`, 'unavailable')
  }
  try {
    const opened = await openUserConnection(supabase, deployerId, conn)
    const apiKey = opened.credentials.apiKey?.trim()
    if (!apiKey) throw new Error(`the ${label} connection "${conn.label}" holds no API key`)
    return apiKey
  } catch (err) {
    throw new WaRefusal(200, err instanceof Error ? err.message : String(err), 'unavailable')
  }
}

/** The rounds an agent loop may run: the request's ask, capped by the manifest,
 *  capped by the platform. */
export function resolveWidgetAppRounds(manifest: AppManifest, requested: unknown): number {
  const ai = manifest.permissions?.ai
  const manifestCap = ai && typeof ai.maxRounds === 'number' ? ai.maxRounds : DEFAULT_AI_MAX_ROUNDS
  const cap = Math.min(MAX_AI_MAX_ROUNDS, Math.max(1, Math.floor(manifestCap)))
  const n = Number(requested)
  if (!Number.isFinite(n) || n <= 0) return cap
  return Math.min(cap, Math.max(1, Math.floor(n)))
}

/** Validate the chat transcript a backend hands over: role-tagged turns, text or
 *  content-block arrays, bounded in count and characters. Returns the total
 *  character count for the credit estimate. */
export function normalizeWidgetAppMessages(value: unknown): { messages: MessageParam[]; chars: number } {
  if (!Array.isArray(value) || value.length === 0) throw new WaRefusal(200, 'messages must be a non-empty array', 'badRequest')
  if (value.length > WA_MAX_MESSAGES) throw new WaRefusal(200, `at most ${WA_MAX_MESSAGES} messages per call`, 'badRequest')
  const messages: MessageParam[] = []
  let chars = 0
  for (const item of value) {
    const m = item && typeof item === 'object' ? (item as Record<string, unknown>) : null
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) throw new WaRefusal(200, 'each message needs role "user" or "assistant"', 'badRequest')
    const content = m.content
    if (typeof content === 'string') {
      chars += content.length
    } else if (Array.isArray(content)) {
      // Content blocks (text / tool_use / tool_result) pass through so a backend
      // can continue a tool conversation; only their size is checked here.
      try {
        chars += JSON.stringify(content).length
      } catch {
        throw new WaRefusal(200, 'message content is not JSON-serialisable', 'badRequest')
      }
    } else {
      throw new WaRefusal(200, 'message content must be a string or an array of content blocks', 'badRequest')
    }
    messages.push({ role: m.role, content })
  }
  if (chars > WA_MAX_INPUT_CHARS) throw new WaRefusal(200, `messages exceed ${WA_MAX_INPUT_CHARS} characters`, 'badRequest')
  return { messages, chars }
}

export function normalizeWidgetAppSystem(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new WaRefusal(200, 'system must be a string', 'badRequest')
  if (value.length > WA_SYSTEM_MAX_CHARS) throw new WaRefusal(200, `system exceeds ${WA_SYSTEM_MAX_CHARS} characters`, 'badRequest')
  return value
}

export function normalizeWidgetAppMaxTokens(value: unknown): number {
  if (value === undefined || value === null) return WA_CHAT_DEFAULT_TOKENS
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) throw new WaRefusal(200, 'maxTokens must be a positive number', 'badRequest')
  return Math.min(WA_CHAT_MAX_TOKENS, Math.floor(n))
}

/**
 * The deployer is out of credits: pause the deployment so its jobs stop failing
 * hourly, drop the read cache so the next `_wa` call sees the pause, and hand the
 * backend the one code it can act on. Best-effort on the write — the refusal
 * stands either way.
 */
export async function pauseDeploymentForCredits(supabase: SupabaseClient<Database>, deployment: DeploymentRow): Promise<WaRefusal> {
  const { error } = await appTable<DeploymentRow>(supabase, 'widget_app_deployments')
    .update({ status: 'paused', pause_reason: 'credits', enabled: false, updated_at: new Date().toISOString() })
    .eq('id', deployment.id)
    .eq('status', 'active')
  if (error) console.warn('[widget-apps] credit pause failed', deployment.id, error.message)
  else if (deployment.status === 'active') {
    logDeploymentLifecycle(deployment, 'pause', 'ok', 'out of credits', null, { reason: 'credits' })
    await announceAppPause(supabase, deployment, { reason: 'credits' })
  }
  forgetDeployment(deployment.id)
  return new WaRefusal(200, 'the deployer is out of credits — the deployment is paused until they top up', 'credits')
}

/** Meter the tokens an AI call spent against the deployment (best-effort). The
 *  invocation itself is counted by whoever ran it; only the AI tokens are new here. */
export async function bumpWidgetAppAiUsage(
  supabase: SupabaseClient<Database>,
  deployment: DeploymentRow,
  trigger: string,
  aiTokens: number
): Promise<void> {
  if (aiTokens <= 0) return
  const { error } = await appRpc(supabase, 'widget_app_usage_bump', {
    p_deployment: deployment.id,
    p_trigger: trigger,
    p_invocations: 0,
    p_errors: 0,
    p_wall_ms: 0,
    p_wa_calls: 0,
    p_ai_tokens: aiTokens
  })
  if (error) console.warn('[widget-apps] ai usage bump failed', deployment.id, error.message)
}

/**
 * The deployer's Account → Usage entry for one AI call a backend made.
 *
 * The credit ledger already charged it and `widget_app_usage` counts it per app; this
 * is the row the PERSON reads — the same replicated `usage` doc the legacy agent
 * runner wrote, kind `widget-app`, so the Usage tab's "Backends" area shows what each
 * app spent next to everything else. Best-effort: the call already happened, and a
 * failed display row must never fail the backend's handler.
 */
export async function recordWidgetAppUsageDoc(
  supabase: SupabaseClient<Database>,
  deployment: DeploymentRow,
  entry: { model: string; usage: TokenUsage; op: 'ai.chat' | 'ai.agent' | `agent.${string}`; own?: boolean }
): Promise<void> {
  if (totalTokens(entry.usage) <= 0) return
  const id = crypto.randomUUID()
  const { error } = await (supabase as unknown as {
    from: (t: string) => { upsert: (row: Record<string, unknown>, opts: { onConflict: string }) => PromiseLike<{ error: { message: string } | null }> }
  }).from('user_docs').upsert(
    {
      user_id: deployment.deployer_id,
      collection: 'usage',
      doc_id: id,
      data: {
        id,
        time: Date.now(),
        kind: 'widget-app',
        // The operator key + credits, unless the call ran on the deployer's own key.
        mode: entry.own ? 'private' : 'platform',
        ...(entry.own ? { credits: 0 } : {}),
        model: entry.model,
        label: `${deployment.manifest.name} · ${entry.op}`.slice(0, 200),
        ...(deployment.widget_id ? { widgetId: deployment.widget_id } : {}),
        usage: entry.usage
      },
      deleted: false,
      origin: 'server:widget-app'
    },
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) console.warn('[widget-apps] usage doc write failed', deployment.id, error.message)
}

const JSON_TYPE: Record<FieldType, Record<string, unknown>> = {
  string: { type: 'string' },
  number: { type: 'number' },
  boolean: { type: 'boolean' },
  json: { type: 'object' }
}

/** A backend tool's one-level manifest schema as the model-facing definition. */
export function backendToolDef(name: string, spec: ToolSpec): ToolDef {
  const properties: Record<string, unknown> = {}
  for (const [field, type] of Object.entries(spec.input ?? {})) properties[field] = JSON_TYPE[type] ?? { type: 'string' }
  return { name, description: spec.description, input_schema: { type: 'object', properties } }
}
